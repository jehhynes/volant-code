import { execFile } from 'node:child_process';

/** One process: its parent, its creation time as text (PIDs are reused) and its resident memory in bytes. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  created: string;
  memoryBytes: number;
}

/** What failed, or null. */
export type Failure = { error: string } | null;

/** This computer's process table and how a process tree is ended on it; one implementation per OS (processes.ts picks it). */
export interface ProcessSystem {
  /** Every live process. */
  table(): Promise<ProcessRow[] | { error: string }>;
  /** Ends the process and its descendants at once. A process that is already gone counts as ended. */
  killTree(pid: number): Promise<Failure>;
}

/** Sends a process the signal that ends it. */
export type Signal = (pid: number) => void;

export const sigkill: Signal = (pid) => process.kill(pid, 'SIGKILL');

export type RunFile = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export const runFile: RunFile = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : null;

      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (error?.message ?? '') });
    });
  });

/** The process and its descendants, root first. */
export function treeOf(rows: ProcessRow[], pid: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  const root = rows.find((row) => row.pid === pid);

  for (const row of rows) {
    // A process whose parent exited can be listed under a parent PID that a later process reused; it was created before that parent.
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  }

  if (root === undefined) {
    return [];
  }

  const tree = [root];

  for (let index = 0; index < tree.length; index++) {
    const parent = tree[index]!;

    for (const child of children.get(parent.pid) ?? []) {
      if (child.pid !== parent.pid && !tree.includes(child) && !(parent.created !== '' && child.created !== '' && BigInt(child.created) < BigInt(parent.created))) {
        tree.push(child);
      }
    }
  }

  return tree;
}

/**
 * Sends `signal` to each member of `pid`'s tree in `rows`, root first, skipping a member whose creation time `now` no longer finds: one that
 * exited since the scan may have passed its PID to another process, which must not be ended.
 */
export async function signalTree(rows: ProcessRow[], pid: number, now: (pid: number) => Promise<string | null | { error: string }>, signal: Signal): Promise<Failure> {
  for (const member of treeOf(rows, pid)) {
    const created = await now(member.pid);

    if (created !== null && typeof created === 'object') {
      return created;
    }

    if (created !== member.created) {
      continue;
    }

    try {
      signal(member.pid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        return { error: `Process ${member.pid} could not be ended: ${(error as Error).message}` };
      }
    }
  }

  return null;
}
