import { signalTree } from './tree.js';
import type { ProcessRow, ProcessSystem, RunFile, Signal } from './tree.js';

/** `ps`'s columns for `psTable`: the start time last, since it holds spaces. */
const PS_COLUMNS = 'pid=,ppid=,rss=,stat=,lstart=';

/**
 * Processes on macOS, which has no `/proc`, from one `ps` in the C locale and UTC, so `lstart` reads as `Sat Dec 12 10:22:33 2026` with no
 * daylight saving hour read twice: memory from `rss` in KiB, and the start time in whole seconds as the creation key. `pid` asks for that
 * process alone; without it, every process.
 */
export async function psTable(run: RunFile, pid?: number): Promise<ProcessRow[] | { error: string }> {
  const result = await run('/usr/bin/env', ['LC_ALL=C', 'TZ=UTC', '/bin/ps', ...(pid === undefined ? ['-ax'] : ['-p', String(pid)]), '-o', PS_COLUMNS], 30_000);

  // ps -p exits 1 with no line when the process is gone.
  if (result.code !== 0 && !(pid !== undefined && result.code === 1 && result.stdout.trim() === '')) {
    return { error: result.stderr.trim() || `ps exited with code ${String(result.code)}.` };
  }

  return result.stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/.exec(line);
    const started = match === null ? Number.NaN : Date.parse(`${match[5]} UTC`);

    return match === null || match[4]!.startsWith('Z') || Number.isNaN(started)
      ? []
      : [{ pid: Number(match[1]), ppid: Number(match[2]), created: String(started / 1000), memoryBytes: Number(match[3]) * 1024 }];
  });
}

/**
 * macOS's processes, from `ps`: SIGKILL to each member of a tree, each read again with `ps -p` just before. Start times are kept to the second,
 * so a PID reused within the second of the scan still passes; macOS allots PIDs in turn, which makes that unlikely.
 */
export function macProcesses(run: RunFile, signal: Signal): ProcessSystem {
  return {
    table: () => psTable(run),
    async killTree(pid) {
      const rows = await psTable(run);

      if (!Array.isArray(rows)) {
        return rows;
      }

      return signalTree(rows, pid, async (member) => {
        const now = await psTable(run, member);

        return Array.isArray(now) ? (now[0]?.created ?? null) : now;
      }, signal);
    },
  };
}
