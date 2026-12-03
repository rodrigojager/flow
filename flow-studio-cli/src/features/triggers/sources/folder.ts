import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord, registerMessages, t, type FlowStudioFolderTrigger } from 'flow-studio-shared';
import type { FlowStudioRunRecord } from '../../../run-store';
import { triggerKey } from '../../schedule/registry';
import type { FlowFolderEventPayload, FlowTriggerEvent, FlowTriggerHost, FlowTriggerSource, FlowTriggerTarget } from '../types';
import { moveProcessed, scanFolder, watchFolder, type FlowDoneFolder, type FlowFolderEntry } from './folder-watch';

registerMessages('triggers', {
    en: {
        'folder.summary': '{relativePath}, {size} bytes',
        'folder.moved': '{file} moved to {destination}',
        'folder.missing': 'folder not found: {folder}'
    },
    'pt-BR': {
        'folder.summary': '{relativePath}, {size} bytes',
        'folder.moved': '{file} movido para {destination}',
        'folder.missing': 'pasta não encontrada: {folder}'
    }
});

/** A file counts when two checks at least this far apart by the host clock see the same size and mtime. */
const STABLE_MS = 2000;
/** Pending files are checked again this often (a real timer), besides every tick. */
const PENDING_CHECK_MS = 1000;
/** Native events arrive in bursts; one check follows the last of them. */
const WATCH_DEBOUNCE_MS = 100;

type FolderTarget = FlowTriggerTarget<FlowStudioFolderTrigger>;
interface FileMark { size: number; mtimeMs: number }
interface PendingMark extends FileMark { checkedAt: string }
/** `target.state.cursor` of a folder trigger. */
interface FolderCursor {
    /** The resolved folder the cursor belongs to; another folder starts over. */
    root: string;
    /** False while the trigger is disabled; enabling it again takes the files present as seen. */
    active: boolean;
    /** Files already handled, or present when the trigger was enabled. */
    seen: Record<string, FileMark>;
    /** Files waiting for their size and mtime to settle, with the host-clock time of the first check. */
    pending: Record<string, PendingMark>;
}
interface FolderWatcher { root: string; recursive: boolean; handle: { close(): void } | undefined }

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const keyOf = (target: FolderTarget): string => triggerKey(target.workspaceRoot, target.graphPath, target.trigger.id);
const rootOf = (target: FolderTarget): string => path.resolve(target.workspaceRoot, target.trigger.folder.path);
const sameMark = (a: FileMark | undefined, b: FileMark): boolean => Boolean(a) && a!.size === b.size && a!.mtimeMs === b.mtimeMs;

let host: FlowTriggerHost | undefined;
let pendingTimer: NodeJS.Timeout | undefined;
const watchers = new Map<string, FolderWatcher>();
const debounces = new Map<string, NodeJS.Timeout>();
/** Files being fired right now (trigger key, path, size and mtime): a check running beside it does not fire them again. */
const firing = new Set<string>();
const missing = new Set<string>();

function readCursor(target: FolderTarget, root: string): FolderCursor | undefined {
    const cursor = target.state.cursor;
    if (!isRecord(cursor) || cursor.root !== root || !isRecord(cursor.seen) || !isRecord(cursor.pending)) return undefined;
    return cursor as unknown as FolderCursor;
}

function folderEvent(root: string, entry: FlowFolderEntry): FlowTriggerEvent {
    const payload: FlowFolderEventPayload = {
        path: path.join(root, ...entry.relativePath.split('/')),
        relativePath: entry.relativePath,
        name: path.posix.basename(entry.relativePath),
        size: entry.size,
        modifiedAt: new Date(entry.mtimeMs).toISOString()
    };
    return { payload: { ...payload }, summary: t('triggers.folder.summary', { relativePath: entry.relativePath, size: entry.size }) };
}

/** Scans the folder of one enabled trigger, moves settled files from pending to a run, and keeps the cursor. */
async function checkTarget(current: FlowTriggerHost, target: FolderTarget): Promise<void> {
    const { trigger, subject } = target;
    const root = rootOf(target);
    const stat = await fs.stat(root).catch(() => undefined);
    if (!stat?.isDirectory()) {
        if (!missing.has(subject)) {
            missing.add(subject);
            await current.log('missing', subject, t('triggers.folder.missing', { folder: root }));
        }
        return;
    }
    missing.delete(subject);
    const entries = await scanFolder(root, trigger.folder.pattern || '*', trigger.folder.recursive === true);
    let cursor = readCursor(target, root);
    if (!cursor || !cursor.active) {
        // First sight, or enabled again: the files present are not new unless `includeExisting`.
        const seen = { ...cursor?.seen };
        if (!trigger.folder.includeExisting) for (const entry of entries) seen[entry.relativePath] = { size: entry.size, mtimeMs: entry.mtimeMs };
        cursor = { root, active: true, seen, pending: {} };
        target.state.cursor = cursor as unknown as Record<string, unknown>;
    }
    const now = current.clock.now();
    const present = new Set(entries.map(entry => entry.relativePath));
    for (const name of Object.keys(cursor.seen)) if (!present.has(name)) delete cursor.seen[name];
    for (const name of Object.keys(cursor.pending)) if (!present.has(name)) delete cursor.pending[name];
    const settled: FlowFolderEntry[] = [];
    for (const entry of entries) {
        if (sameMark(cursor.seen[entry.relativePath], entry)) continue;
        const pending = cursor.pending[entry.relativePath];
        if (!pending || !sameMark(pending, entry)) {
            cursor.pending[entry.relativePath] = { size: entry.size, mtimeMs: entry.mtimeMs, checkedAt: now.toISOString() };
            continue;
        }
        if (now.getTime() - new Date(pending.checkedAt).getTime() >= STABLE_MS) settled.push(entry);
    }
    for (const entry of settled) {
        // While paused, pending files wait: the cursor does not advance.
        if (current.paused()) break;
        const mark = `${keyOf(target)}|${entry.relativePath}|${entry.size}|${entry.mtimeMs}`;
        if (firing.has(mark)) continue;
        firing.add(mark);
        try {
            const result = await current.fire(target, folderEvent(root, entry));
            if (result.decision === 'skipped' && result.reason === 'paused') break;
            cursor.seen[entry.relativePath] = { size: entry.size, mtimeMs: entry.mtimeMs };
            delete cursor.pending[entry.relativePath];
        } finally {
            firing.delete(mark);
        }
    }
    ensurePendingTimer();
}

/** Marks a disabled trigger's cursor inactive, so enabling it again takes the files present as seen. */
function deactivate(target: FolderTarget): void {
    const cursor = readCursor(target, rootOf(target));
    if (cursor) {
        cursor.active = false;
        cursor.pending = {};
    }
}

function enabledTargets(current: FlowTriggerHost): FolderTarget[] {
    return current.targets('folder').filter(target => target.trigger.enabled !== false);
}

/** Checks one trigger by key, with the target as the last tick saw it. */
async function checkByKey(key: string): Promise<void> {
    const current = host;
    if (!current) return;
    const target = enabledTargets(current).find(item => keyOf(item) === key);
    if (target) await checkTarget(current, target).catch(error => current.log('failed', target.subject, errorText(error)));
}

function onChange(key: string): void {
    clearTimeout(debounces.get(key));
    const timer = setTimeout(() => {
        debounces.delete(key);
        void checkByKey(key);
    }, WATCH_DEBOUNCE_MS);
    timer.unref();
    debounces.set(key, timer);
}

/** One watcher per enabled folder trigger; watchers of removed, disabled or changed triggers close. */
function syncWatchers(current: FlowTriggerHost): void {
    const wanted = new Map<string, { root: string; recursive: boolean }>();
    for (const target of enabledTargets(current)) wanted.set(keyOf(target), { root: rootOf(target), recursive: target.trigger.folder.recursive === true });
    for (const [key, watcher] of watchers) {
        const want = wanted.get(key);
        // A folder that did not exist yet gets another try.
        if (want && want.root === watcher.root && want.recursive === watcher.recursive && watcher.handle) continue;
        watcher.handle?.close();
        watchers.delete(key);
    }
    for (const [key, want] of wanted) {
        if (watchers.has(key)) continue;
        watchers.set(key, { ...want, handle: watchFolder(want.root, want.recursive, () => onChange(key)) });
    }
}

function hasPending(target: FolderTarget): boolean {
    const cursor = target.state.cursor;
    return isRecord(cursor) && isRecord(cursor.pending) && Object.keys(cursor.pending).length > 0;
}

function ensurePendingTimer(): void {
    if (pendingTimer || !host) return;
    pendingTimer = setInterval(() => {
        const current = host;
        if (!current) return;
        for (const target of enabledTargets(current).filter(hasPending)) void checkByKey(keyOf(target));
    }, PENDING_CHECK_MS);
    pendingTimer.unref();
}

/** The handled file of a run the daemon started, when it still lies inside the trigger's folder. */
function eventFile(target: FolderTarget, record: FlowStudioRunRecord): string | undefined {
    const event = isRecord(record.input) ? record.input.event : undefined;
    if (!isRecord(event) || typeof event.path !== 'string' || record.trigger?.kind !== 'folder' || record.trigger.test) return undefined;
    const root = rootOf(target);
    const file = path.resolve(event.path);
    const relative = path.relative(root, file);
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? file : undefined;
}

const DONE_FOLDER_OF: Partial<Record<FlowStudioRunRecord['status'], FlowDoneFolder>> = { completed: 'processed', failed: 'failed', cancelled: 'failed' };

/**
 * Folders: native watching plus a scan on every tick (the polling fallback). A file starts one run once its size and
 * mtime are stable for two seconds; with `moveWhenDone` it goes to `processed/` or `failed/` after the run.
 */
export const folderSource: FlowTriggerSource<'folder'> = {
    name: 'folder',
    kind: 'folder',
    async start(current: FlowTriggerHost) {
        host = current;
        syncWatchers(current);
    },
    async tick(current: FlowTriggerHost) {
        host = current;
        syncWatchers(current);
        for (const target of current.targets('folder')) {
            if (target.trigger.enabled === false) {
                deactivate(target);
                continue;
            }
            await checkTarget(current, target).catch(error => current.log('failed', target.subject, errorText(error)));
        }
    },
    async runEnded(target, record, current) {
        if (!target.trigger.folder.moveWhenDone) return;
        const folder = DONE_FOLDER_OF[record.status];
        const file = eventFile(target, record);
        if (!folder || !file || !await fs.stat(file).then(stat => stat.isFile(), () => false)) return;
        const destination = await moveProcessed(file, folder);
        await current.log('moved', target.subject, t('triggers.folder.moved', { file, destination }));
    },
    async stop() {
        for (const watcher of watchers.values()) watcher.handle?.close();
        watchers.clear();
        for (const timer of debounces.values()) clearTimeout(timer);
        debounces.clear();
        if (pendingTimer) clearInterval(pendingTimer);
        pendingTimer = undefined;
        host = undefined;
    },
    status() {
        const pending = host ? host.targets('folder').flatMap(target => {
            const cursor = target.state.cursor;
            if (!isRecord(cursor) || !isRecord(cursor.pending)) return [];
            return Object.entries(cursor.pending as Record<string, PendingMark>).map(([relativePath, mark]) => ({ trigger: target.subject, relativePath, size: mark.size }));
        }) : [];
        const watching = [...watchers.values()].filter(watcher => watcher.handle).length;
        return { state: 'on', watching, polling: watchers.size - watching, pending, ...(missing.size ? { detail: [...missing].join(', ') } : {}) };
    }
};
