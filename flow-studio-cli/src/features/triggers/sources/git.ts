import { execFile } from 'node:child_process';
import path from 'node:path';
import { isRecord, registerMessages, t, type FlowStudioGitTrigger } from 'flow-studio-shared';
import type { FlowGitEventPayload, FlowTriggerEvent, FlowTriggerHost, FlowTriggerSource, FlowTriggerTarget } from '../types';

registerMessages('triggers', {
    en: {
        'git.summary': '{branch}: {count} new commits',
        'git.missing': 'branch {branch} not found in {repository}: {detail}'
    },
    'pt-BR': {
        'git.summary': '{branch}: {count} commits novos',
        'git.missing': 'branch {branch} não encontrado em {repository}: {detail}'
    }
});

type GitTarget = FlowTriggerTarget<FlowStudioGitTrigger>;
type GitCommit = FlowGitEventPayload['commits'][number];

/** Commits carried by one event when the old head is an ancestor of the new one. */
const RANGE_LIMIT = 100;
/** Commits carried when the branch was rewritten (the old head is not an ancestor). */
const REWRITE_LIMIT = 20;
const GIT_TIMEOUT_MS = 30_000;
const FIELD = '\x1f';

/** `target.state.cursor` of a git trigger. */
interface GitCursor {
    /** The branch head last seen. */
    head?: string;
    /** The last problem recorded, so that a lasting one is recorded once. */
    error?: string;
}

class GitError extends Error {
    constructor(message: string, readonly code: number | undefined) {
        super(message);
    }
}

function git(repository: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile('git', ['-C', repository, ...args], {
            windowsHide: true, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
        }, (error, stdout, stderr) => {
            if (!error) return resolve(String(stdout));
            const code = typeof (error as { code?: unknown }).code === 'number' ? (error as unknown as { code: number }).code : undefined;
            reject(new GitError(String(stderr).trim() || error.message, code));
        });
    });
}

const repositoryOf = (target: GitTarget): string => path.resolve(target.workspaceRoot, target.trigger.git.repository);

function readCursor(target: GitTarget): GitCursor {
    const cursor = target.state.cursor;
    if (!isRecord(cursor)) return {};
    return {
        ...(typeof cursor.head === 'string' ? { head: cursor.head } : {}),
        ...(typeof cursor.error === 'string' ? { error: cursor.error } : {})
    };
}

async function isAncestor(repository: string, oldHead: string, newHead: string): Promise<boolean> {
    try {
        await git(repository, ['merge-base', '--is-ancestor', oldHead, newHead]);
        return true;
    } catch {
        return false;
    }
}

async function commitsBetween(repository: string, oldHead: string, newHead: string): Promise<GitCommit[]> {
    const ancestor = await isAncestor(repository, oldHead, newHead);
    const range = ancestor ? [`--max-count=${RANGE_LIMIT}`, `${oldHead}..${newHead}`] : [`--max-count=${REWRITE_LIMIT}`, newHead];
    const output = await git(repository, ['log', `--format=%H${FIELD}%an${FIELD}%aI${FIELD}%s`, ...range, '--']);
    return output.split(/\r?\n/).filter(Boolean).map(line => {
        const [hash, author, date, ...subject] = line.split(FIELD);
        return { hash, author, date, subject: subject.join(FIELD) };
    });
}

function gitEvent(target: GitTarget, oldHead: string, newHead: string, commits: GitCommit[]): FlowTriggerEvent {
    const payload: FlowGitEventPayload = { repository: repositoryOf(target), branch: target.trigger.git.branch, oldHead, newHead, commits };
    return { payload: { ...payload }, summary: t('triggers.git.summary', { branch: target.trigger.git.branch, count: String(commits.length) }) };
}

async function check(host: FlowTriggerHost, target: GitTarget): Promise<void> {
    const cursor = readCursor(target);
    const repository = repositoryOf(target);
    const branch = target.trigger.git.branch;
    let head: string;
    try {
        head = (await git(repository, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).trim();
        if (!head) throw new GitError('', 1);
    } catch (error) {
        const reason = t('triggers.git.missing', { branch, repository, detail: error instanceof Error && error.message ? error.message : '-' });
        if (cursor.error !== reason) {
            target.state.cursor = { ...cursor, error: reason };
            await host.record(target, { decision: 'error', reason });
        }
        return;
    }
    if (!cursor.head) {
        // First sight: the current head is the start; nothing runs.
        target.state.cursor = { head };
        return;
    }
    if (cursor.head === head) {
        if (cursor.error) target.state.cursor = { head };
        return;
    }
    const commits = await commitsBetween(repository, cursor.head, head);
    target.state.cursor = { head };
    await host.fire(target, gitEvent(target, cursor.head, head, commits));
}

/** Git: a new head of a branch of a local repository starts one run with the new commits, asked from the machine's `git` on each tick. */
export const gitSource: FlowTriggerSource<'git'> = {
    name: 'git',
    kind: 'git',
    async tick(host) {
        // While paused, the head waits: no cursor moves.
        if (host.paused()) return;
        for (const target of host.targets('git')) {
            if (target.trigger.enabled === false) {
                // Enabling it again starts from the head of that moment.
                delete target.state.cursor;
                continue;
            }
            await check(host, target).catch(error => host.log('failed', target.subject, error instanceof Error ? error.message : String(error)));
        }
    }
};
