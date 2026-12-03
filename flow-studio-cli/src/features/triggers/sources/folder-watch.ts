import { watch } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** Where handled files go with `moveWhenDone`; these folders are never scanned. */
export const DONE_FOLDERS = ['processed', 'failed'] as const;
export type FlowDoneFolder = typeof DONE_FOLDERS[number];

export interface FlowFolderEntry {
    /** Relative to the watched folder, forward slashes. */
    relativePath: string;
    size: number;
    mtimeMs: number;
}

const isDoneFolder = (name: string): boolean => (DONE_FOLDERS as readonly string[]).includes(name.toLowerCase());

/** A pattern without a slash matches the file name; one with a slash matches the relative path. */
export function matchesPattern(relativePath: string, pattern: string): boolean {
    const subject = pattern.includes('/') ? relativePath : relativePath.slice(relativePath.lastIndexOf('/') + 1);
    return path.posix.matchesGlob(subject, pattern);
}

/** The files of the folder that match the pattern; `processed/` and `failed/` are skipped at every depth. */
export async function scanFolder(root: string, pattern: string, recursive: boolean): Promise<FlowFolderEntry[]> {
    const found: FlowFolderEntry[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (recursive && !isDoneFolder(entry.name)) await walk(full, relativePath);
                continue;
            }
            if (!entry.isFile() || !matchesPattern(relativePath, pattern)) continue;
            const stat = await fs.stat(full).catch(() => undefined);
            if (stat?.isFile()) found.push({ relativePath, size: stat.size, mtimeMs: stat.mtimeMs });
        }
    };
    await walk(root, '');
    return found;
}

/** Native watching disabled for tests (`FLOW_TEST_FOLDER_POLL_ONLY=1`, honoured only with `FLOW_TEST_HOOKS=1`). */
const pollOnly = (): boolean => process.env.FLOW_TEST_HOOKS === '1' && process.env.FLOW_TEST_FOLDER_POLL_ONLY === '1';

/** Watches the folder natively; undefined when that fails (the tick scan is then the only check). */
export function watchFolder(root: string, recursive: boolean, onChange: () => void): { close(): void } | undefined {
    if (pollOnly()) return undefined;
    try {
        const watcher = watch(root, { recursive, persistent: false }, () => onChange());
        watcher.on('error', () => watcher.close());
        return { close: () => watcher.close() };
    } catch {
        return undefined;
    }
}

const timeSuffix = (date: Date): string => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** Moves a handled file into `processed/` or `failed/` beside it; a name already there gets a time suffix. Returns the new path. */
export async function moveProcessed(file: string, folder: FlowDoneFolder): Promise<string> {
    const dir = path.join(path.dirname(file), folder);
    await fs.mkdir(dir, { recursive: true });
    const ext = path.extname(file);
    const stem = path.basename(file, ext);
    let destination = path.join(dir, path.basename(file));
    const suffix = timeSuffix(new Date());
    for (let attempt = 0; await fs.stat(destination).then(() => true, () => false); attempt++) {
        destination = path.join(dir, `${stem}-${suffix}${attempt ? `-${attempt}` : ''}${ext}`);
    }
    await fs.rename(file, destination);
    return destination;
}
