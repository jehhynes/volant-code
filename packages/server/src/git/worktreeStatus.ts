import { createHash } from 'node:crypto';
import { nodeGit } from './command.js';
import type { Git } from './command.js';
import { pathKeyOn } from '../db/work.js';

/** What `git status` last showed of a worktree: a stamp of HEAD and its changes, the uncommitted files, the branch and HEAD, and when. */
export interface WorktreeState {
  /** A hash of HEAD's commit and the change records; null before git answered. */
  readonly stamp: string | null;
  /** The uncommitted files; null when git did not answer, or not in time. */
  readonly changed: number | null;
  /** The branch checked out; null for a detached HEAD or before git answered. */
  readonly branch: string | null;
  readonly head: string | null;
  /** The branch's upstream (`origin/x`) and how far HEAD is ahead of and behind it as of the last fetch or push; null without one. */
  readonly upstream: string | null;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly at: number;
}

export interface WorktreeStatusDeps {
  git?: Git;
  now(): number;
  /** How many `git status` runs go at once; 2 without it. */
  running?: number;
  /** How long one run may take; 15 s without it. */
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

const RUNNING = 2;
const STATUS_TIMEOUT_MS = 15_000;

/**
 * HEAD, the branch, its upstream with the ahead and behind counts, and the change records of `git status --porcelain=v2 --branch -z`, and their
 * stamp: a hash of HEAD's commit and the change records alone, so the upstream's counts, which a fetch moves, never change it. A rename's record
 * is followed by its original path.
 */
export function parseStatus(output: Buffer): Omit<WorktreeState, 'at'> & { stamp: string; changed: number } {
  const fields = output.toString('utf8').split('\0');
  const records: string[] = [];
  let head: string | null = null;
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;

  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;

    if (field.startsWith('# branch.oid ')) {
      const oid = field.slice('# branch.oid '.length);
      head = oid === '(initial)' ? null : oid;
    } else if (field.startsWith('# branch.head ')) {
      const name = field.slice('# branch.head '.length);
      branch = name === '(detached)' ? null : name;
    } else if (field.startsWith('# branch.upstream ')) {
      upstream = field.slice('# branch.upstream '.length);
    } else if (field.startsWith('# branch.ab ')) {
      const counts = /^\+(\d+) -(\d+)$/.exec(field.slice('# branch.ab '.length));

      ahead = counts === null ? null : Number(counts[1]);
      behind = counts === null ? null : Number(counts[2]);
    } else if (field.startsWith('1 ') || field.startsWith('u ') || field.startsWith('? ')) {
      records.push(field);
    } else if (field.startsWith('2 ')) {
      records.push(`${field}\0${fields[index + 1] ?? ''}`);
      index++;
    }
  }

  const stamp = createHash('sha1').update(`${head ?? ''}\0${records.join('\0')}`).digest('hex');

  return { stamp, changed: records.length, branch, head, upstream, ahead, behind };
}

/**
 * Each worktree's `git status`, read for the server as a whole: kept by path, so pages and the browser asking about the same worktree share one
 * read, which answers from what was kept while it is newer than the asker allows. At most `running` reads go at once, each with a deadline; a
 * read that fails or times out answers no count and keeps the stamp it had, so a dot does not come or go on a failure.
 */
export class WorktreeStatus {
  readonly #kept = new Map<string, WorktreeState>();
  readonly #reading = new Map<string, Promise<WorktreeState>>();
  readonly #waiting: Array<() => void> = [];
  #active = 0;

  constructor(private readonly deps: WorktreeStatusDeps) {}

  #key(path: string): string {
    return pathKeyOn(this.deps.platform ?? process.platform)(path);
  }

  /** What was last read of the worktree, however old; null when it was never read. */
  cached(path: string): WorktreeState | null {
    return this.#kept.get(this.#key(path)) ?? null;
  }

  /** The worktree's state, read again unless the kept one is under `maxAgeMs` old; a read already running for it is shared. */
  read(path: string, maxAgeMs: number): Promise<WorktreeState> {
    const key = this.#key(path);
    const kept = this.#kept.get(key);

    if (kept !== undefined && kept.changed !== null && this.deps.now() - kept.at < maxAgeMs) {
      return Promise.resolve(kept);
    }

    const running = this.#reading.get(key);

    if (running !== undefined) {
      return running;
    }

    const reading = this.#run(path, key).finally(() => this.#reading.delete(key));

    this.#reading.set(key, reading);
    return reading;
  }

  async #run(path: string, key: string): Promise<WorktreeState> {
    await this.#slot();

    try {
      const result = await (this.deps.git ?? nodeGit)(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'], path, { timeoutMs: this.deps.timeoutMs ?? STATUS_TIMEOUT_MS });
      const before = this.#kept.get(key);
      const state: WorktreeState =
        result.code === 0
          ? { ...parseStatus(result.stdout), at: this.deps.now() }
          : { stamp: before?.stamp ?? null, changed: null, branch: before?.branch ?? null, head: before?.head ?? null, upstream: before?.upstream ?? null, ahead: before?.ahead ?? null, behind: before?.behind ?? null, at: this.deps.now() };

      this.#kept.set(key, state);
      return state;
    } finally {
      this.#release();
    }
  }

  /** Waits for one of the `running` places. */
  async #slot(): Promise<void> {
    if (this.#active < (this.deps.running ?? RUNNING)) {
      this.#active++;
      return;
    }

    await new Promise<void>((resolve) => this.#waiting.push(resolve));
  }

  /** Hands the place to the next read waiting, or frees it. */
  #release(): void {
    const next = this.#waiting.shift();

    if (next === undefined) {
      this.#active--;
    } else {
      next();
    }
  }
}

/** Each of `reads`' answers that came within `waitMs`, in order, and null for one still running then, which goes on and is kept for the next ask. */
export async function within<T>(reads: readonly Promise<T>[], waitMs: number): Promise<Array<T | null>> {
  const answers: Array<T | null> = reads.map(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  reads.forEach((read, index) => void read.then((value) => (answers[index] = value), () => undefined));
  await Promise.race([Promise.allSettled(reads), new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
  clearTimeout(timer);
  return answers;
}
