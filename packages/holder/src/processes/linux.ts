import { readFileSync, readdirSync } from 'node:fs';
import { signalTree } from './tree.js';
import type { ProcessRow, ProcessSystem, Signal } from './tree.js';

/** Every live process in a `/proc` folder: memory from `statm`'s resident pages. */
export function procTable(proc = '/proc', pageBytes = 4096): ProcessRow[] | { error: string } {
  let names: string[];

  try {
    names = readdirSync(proc).filter((name) => /^\d+$/.test(name));
  } catch (error) {
    return { error: `${proc} could not be read: ${(error as Error).message}` };
  }

  return names.flatMap((name) => {
    const row = procRow(proc, name, pageBytes);

    return row === null ? [] : [row];
  });
}

/** One process from a `/proc` folder, or null when it is gone, a zombie or unreadable. */
export function procRow(proc: string, name: string, pageBytes = 4096): ProcessRow | null {
  try {
    const stat = readFileSync(`${proc}/${name}/stat`, 'utf8');
    const statm = readFileSync(`${proc}/${name}/statm`, 'utf8');
    // The name may hold spaces and parentheses, so the fields are counted from the last ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const resident = Number.parseInt(statm.split(' ')[1] ?? '', 10);

    if (fields[0] === 'Z' || fields[19] === undefined || Number.isNaN(resident)) {
      return null;
    }

    return { pid: Number(name), ppid: Number.parseInt(fields[1]!, 10), created: fields[19], memoryBytes: resident * pageBytes };
  } catch {
    return null;
  }
}

/** Linux's processes, from a `/proc` folder: SIGKILL to each member of a tree, each read again from /proc just before. */
export function linuxProcesses(signal: Signal, proc = '/proc'): ProcessSystem {
  return {
    table: () => Promise.resolve(procTable(proc)),
    async killTree(pid) {
      const rows = procTable(proc);

      return Array.isArray(rows) ? signalTree(rows, pid, async (member) => procRow(proc, String(member))?.created ?? null, signal) : rows;
    },
  };
}
