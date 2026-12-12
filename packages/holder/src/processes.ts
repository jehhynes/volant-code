import { linuxProcesses } from './processes/linux.js';
import { macProcesses } from './processes/macos.js';
import { runFile, sigkill, treeOf } from './processes/tree.js';
import type { ProcessRow, ProcessSystem, RunFile, Signal } from './processes/tree.js';
import { windowsProcesses } from './processes/windows.js';

export { runFile, signalTree, treeOf } from './processes/tree.js';
export type { Failure, ProcessRow, ProcessSystem, RunFile, Signal } from './processes/tree.js';

/** The process table and tree kill of `platform`: Windows', macOS's, and elsewhere /proc's. */
export function processSystem(platform: NodeJS.Platform = process.platform, run: RunFile = runFile, signal: Signal = sigkill): ProcessSystem {
  return platform === 'win32' ? windowsProcesses(run) : platform === 'darwin' ? macProcesses(run, signal) : linuxProcesses(signal);
}

/**
 * Reads each held process tree's memory in the background, because one read of the process table takes over a second on Windows,
 * and `list` answers from the last read.
 */
export class MemorySampler {
  #memory = new Map<number, number>();
  #trees = new Map<number, ProcessRow[]>();
  #timer: NodeJS.Timeout | null = null;
  #reading = false;
  /** A sample was asked for while a read ran, so another follows it, with the pids of then. */
  #again = false;

  constructor(
    private readonly pids: () => number[],
    private readonly read: () => Promise<ProcessRow[] | { error: string }>,
    private readonly intervalMs = 30_000,
    private readonly onError: (error: string) => void = () => undefined,
  ) {}

  start(): void {
    this.#timer ??= setInterval(() => void this.sample(), this.intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async sample(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return;
    }

    const pids = this.pids();

    if (pids.length === 0) {
      return;
    }

    this.#reading = true;

    try {
      const rows = await this.read();

      if (!Array.isArray(rows)) {
        this.onError(rows.error);
        return;
      }

      this.#memory = new Map();
      this.#trees = new Map();

      for (const pid of pids) {
        const tree = treeOf(rows, pid);

        if (tree.length > 0) {
          this.#memory.set(pid, tree.reduce((sum, row) => sum + row.memoryBytes, 0));
          this.#trees.set(pid, tree);
        }
      }
    } finally {
      this.#reading = false;

      // A session held during the read, such as one whose program started then, gets its tree from the next.
      if (this.#again) {
        this.#again = false;
        void this.sample();
      }
    }
  }

  memory(pids: number[]): Map<number, number> {
    return new Map(pids.flatMap((pid) => (this.#memory.has(pid) ? [[pid, this.#memory.get(pid)!] as const] : [])));
  }

  /** The members of the process tree last read, with their creation times. */
  tree(pid: number): Array<{ pid: number; created: string }> {
    return (this.#trees.get(pid) ?? []).map((row) => ({ pid: row.pid, created: row.created }));
  }
}
