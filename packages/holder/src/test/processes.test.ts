import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemorySampler, processSystem, treeOf } from '../processes.js';
import type { ProcessRow, RunFile } from '../processes.js';
import { linuxProcesses, procTable } from '../processes/linux.js';
import { macProcesses, psTable } from '../processes/macos.js';
import { windowsProcesses, windowsTable } from '../processes/windows.js';
import { until } from './hostFixtures.js';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const row = (pid: number, ppid: number, created: string, memoryBytes: number): ProcessRow => ({ pid, ppid, created, memoryBytes });

/** Answers only the expected command, and fails the test on any other. */
function fakeRun(answer: { code: number | null; stdout?: string; stderr?: string }, expected: string, calls: Array<[string, string[]]> = []): RunFile {
  return (file, args) => {
    calls.push([file, args]);

    if (file !== expected) {
      throw new Error(`Unexpected command ${file}`);
    }

    return Promise.resolve({ code: answer.code, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' });
  };
}

describe('treeOf', () => {
  it('returns the root and its descendants, and skips a child listed under a reused parent pid', () => {
    const rows = [row(10, 1, '100', 5), row(11, 10, '110', 7), row(12, 11, '120', 11), row(13, 10, '50', 1000), row(20, 1, '130', 3)];

    expect(treeOf(rows, 10).map((one) => one.pid)).toEqual([10, 11, 12]);
    expect(treeOf(rows, 99)).toEqual([]);
  });
});

describe('windowsTable', () => {
  it('reads the CIM rows from Windows PowerShell', async () => {
    const calls: Array<[string, string[]]> = [];
    const rows = await windowsTable(fakeRun({ code: 0, stdout: '[[4,0,"",100],[500,4,"133700000000000000",2048],"junk"]' }, 'powershell', calls));

    expect(rows).toEqual([row(4, 0, '', 100), row(500, 4, '133700000000000000', 2048)]);
    expect(calls[0]![0]).toBe('powershell');
    expect(calls[0]![1].slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
  });

  it.each([
    [{ code: 1, stderr: 'Access denied' }, 'Access denied'],
    [{ code: 2 }, 'The process query exited with code 2.'],
    [{ code: 0, stdout: '{"a":1}' }, 'The process query returned an unexpected answer.'],
    [{ code: 0, stdout: 'not json' }, 'The process query returned output that is not JSON.'],
  ])('returns the error of a failed query', async (answer, error) => {
    expect(await windowsTable(fakeRun(answer, 'powershell'))).toEqual({ error });
  });
});

describe('procTable', () => {
  it('reads parent, start time and resident memory, skipping zombies and unreadable entries', () => {
    const proc = mkdtempSync(join(tmpdir(), 'proc-'));

    temps.push(proc);

    const add = (pid: number, stat: string, statm: string) => {
      mkdirSync(join(proc, String(pid)));
      writeFileSync(join(proc, String(pid), 'stat'), stat);
      writeFileSync(join(proc, String(pid), 'statm'), statm);
    };
    const fields = (state: string, ppid: number, start: number) => [state, ppid, ...Array<number>(17).fill(0), start, 0].join(' ');

    add(100, `100 (claude (main)) ${fields('S', 1, 5000)}`, '1000 250 10 1 0 100 0');
    add(101, `101 (sh) ${fields('Z', 100, 5001)}`, '0 0 0 0 0 0 0');
    mkdirSync(join(proc, '102'));
    mkdirSync(join(proc, 'self'));

    expect(procTable(proc)).toEqual([row(100, 1, '5000', 250 * 4096)]);
    expect(procTable(join(proc, 'missing'))).toMatchObject({ error: expect.stringContaining('could not be read') as unknown });
  });
});

/** `ps -ax -o pid=,ppid=,rss=,stat=,lstart=` as macOS prints it in the C locale and UTC. */
const PS = [
  '    1     0  13616 Ss   Thu Dec  3 08:00:01 2026',
  '  610     1   4512 S    Sat Dec 12 09:15:42 2026',
  '  611   610  88004 S+   Sat Dec 12 09:15:43 2026',
  '  612   611      0 Z+   Sat Dec 12 09:15:44 2026',
  '  613   611   1200 R+   Sat Dec 12 23:59:59 2026',
  'ps: junk',
  '',
].join('\n');


describe('psTable', () => {
  it('reads parent, start time and resident memory from one ps in the C locale, skipping zombies and other lines', async () => {
    const calls: Array<[string, string[]]> = [];
    const at = (y: number, mo: number, d: number, h: number, mi: number, se: number) => String(Date.UTC(y, mo - 1, d, h, mi, se) / 1000);

    expect(await psTable(fakeRun({ code: 0, stdout: PS }, '/usr/bin/env', calls))).toEqual([
      row(1, 0, at(2026, 12, 3, 8, 0, 1), 13616 * 1024),
      row(610, 1, at(2026, 12, 12, 9, 15, 42), 4512 * 1024),
      row(611, 610, at(2026, 12, 12, 9, 15, 43), 88004 * 1024),
      row(613, 611, at(2026, 12, 12, 23, 59, 59), 1200 * 1024),
    ]);
    expect(calls).toEqual([['/usr/bin/env', ['LC_ALL=C', 'TZ=UTC', '/bin/ps', '-ax', '-o', 'pid=,ppid=,rss=,stat=,lstart=']]]);
    expect(await psTable(fakeRun({ code: 1, stderr: 'ps: illegal option\n' }, '/usr/bin/env'))).toEqual({ error: 'ps: illegal option' });
    expect(await psTable(fakeRun({ code: null }, '/usr/bin/env'))).toEqual({ error: 'ps exited with code null.' });
  });

  it.runIf(process.platform === 'darwin')('lists this process under its parent on macOS', async () => {
    const rows = await processSystem('darwin').table();

    expect(Array.isArray(rows) && rows.find((one) => one.pid === process.pid)).toMatchObject({ ppid: process.ppid, memoryBytes: expect.any(Number) as unknown });
  });
});

describe('processSystem', () => {
  it("picks each platform's table: Windows' CIM query, macOS's ps and elsewhere /proc", async () => {
    const calls: Array<[string, string[]]> = [];

    expect(await processSystem('win32', fakeRun({ code: 0 }, 'taskkill', calls)).killTree(42)).toBeNull();
    expect(await processSystem('darwin', fakeRun({ code: 0, stdout: '' }, '/usr/bin/env', calls)).table()).toEqual([]);
    expect(calls.map(([file]) => file)).toEqual(['taskkill', '/usr/bin/env']);
    expect(await processSystem('linux', fakeRun({ code: 0 }, 'none', calls)).killTree(2 ** 30)).toEqual(process.platform === 'linux' ? null : { error: expect.stringContaining('could not be read') as unknown });
    expect(calls).toHaveLength(2);
  });
});

describe('killTree', () => {
  it('runs taskkill on the tree on Windows and counts a process that is gone as ended', async () => {
    const calls: Array<[string, string[]]> = [];

    expect(await windowsProcesses(fakeRun({ code: 0 }, 'taskkill', calls)).killTree(42)).toBeNull();
    expect(calls).toEqual([['taskkill', ['/pid', '42', '/T', '/F']]]);
    expect(await windowsProcesses(fakeRun({ code: 128 }, 'taskkill')).killTree(42)).toBeNull();
    expect(await windowsProcesses(fakeRun({ code: 1, stderr: 'Access is denied.' }, 'taskkill')).killTree(42)).toEqual({ error: 'Access is denied.' });
  });

  it('signals each member of the tree elsewhere, skipping a member whose pid another process took since the scan', async () => {
    const proc = mkdtempSync(join(tmpdir(), 'proc-'));

    temps.push(proc);

    const fields = (ppid: number, start: number) => ['S', ppid, ...Array<number>(17).fill(0), start, 0].join(' ');
    const add = (pid: number, ppid: number, start: number) => {
      mkdirSync(join(proc, String(pid)), { recursive: true });
      writeFileSync(join(proc, String(pid), 'stat'), `${pid} (p) ${fields(ppid, start)}`);
      writeFileSync(join(proc, String(pid), 'statm'), '1 1 0 0 0 0 0');
    };

    add(10, 1, 100);
    add(11, 10, 110);
    add(12, 11, 120);
    add(20, 1, 130);

    const signalled: number[] = [];
    const signal = (pid: number) => {
      signalled.push(pid);

      // Ending 10 lets 11 exit, and a new process takes PID 11 before it is signalled.
      if (pid === 10) {
        add(11, 1, 999);
      }
    };

    expect(await linuxProcesses(signal, proc).killTree(10)).toBeNull();
    expect(signalled).toEqual([10, 12]);
  });

  it('reads the tree from ps on macOS, and each member again before signalling it, skipping one whose pid another process took or that is gone', async () => {
    const calls: string[][] = [];
    const lines = PS.split('\n');
    // 611 is asked about after 610 is signalled; by then its PID belongs to a process started later, and 613 has exited.
    const one = (pid: string) => (pid === '611' ? '  611     1    900 S    Sun Dec 13 00:00:05 2026\n' : pid === '613' ? '' : `${lines.find((line) => line.trim().startsWith(`${pid} `))}\n`);
    const run: RunFile = (file, args) => {
      calls.push([file, ...args]);
      const pid = args[args.indexOf('-p') + 1];

      return Promise.resolve(args.includes('-ax') ? { code: 0, stdout: PS, stderr: '' } : one(pid!) === '' ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: one(pid!), stderr: '' });
    };
    const signalled: number[] = [];

    expect(await macProcesses(run, (pid) => void signalled.push(pid)).killTree(610)).toBeNull();
    expect(signalled).toEqual([610]);
    expect(calls).toEqual([
      ['/usr/bin/env', 'LC_ALL=C', 'TZ=UTC', '/bin/ps', '-ax', '-o', 'pid=,ppid=,rss=,stat=,lstart='],
      ...['610', '611', '613'].map((pid) => ['/usr/bin/env', 'LC_ALL=C', 'TZ=UTC', '/bin/ps', '-p', pid, '-o', 'pid=,ppid=,rss=,stat=,lstart=']),
    ]);
    expect(await macProcesses(fakeRun({ code: 1, stderr: 'ps: denied' }, '/usr/bin/env'), () => signalled.push(-1)).killTree(610)).toEqual({ error: 'ps: denied' });
    expect(signalled).toEqual([610]);
  });

  it('reports a signal it may not send, and ignores a process already gone', async () => {
    const proc = mkdtempSync(join(tmpdir(), 'proc-'));

    temps.push(proc);
    mkdirSync(join(proc, '10'));
    writeFileSync(join(proc, '10', 'stat'), `10 (p) ${['S', 1, ...Array<number>(17).fill(0), 100, 0].join(' ')}`);
    writeFileSync(join(proc, '10', 'statm'), '1 1 0 0 0 0 0');

    const failing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };

    expect(await linuxProcesses(failing('ESRCH'), proc).killTree(10)).toBeNull();
    expect(await linuxProcesses(failing('EPERM'), proc).killTree(10)).toEqual({ error: 'Process 10 could not be ended: EPERM' });
    expect(await linuxProcesses(failing('EPERM'), join(proc, 'missing')).killTree(10)).toMatchObject({ error: expect.stringContaining('could not be read') as unknown });
  });
});

describe('MemorySampler', () => {
  it('sums each tree from the last read and keeps it for list', async () => {
    let reads = 0;
    const sampler = new MemorySampler(() => [10, 30], () => {
      reads++;

      return Promise.resolve([row(10, 1, '100', 5), row(11, 10, '110', 7), row(20, 1, '130', 3)]);
    });

    expect(sampler.memory([10])).toEqual(new Map());
    await sampler.sample();
    expect(reads).toBe(1);
    expect(sampler.memory([10, 30])).toEqual(new Map([[10, 12]]));
    expect(sampler.tree(10)).toEqual([{ pid: 10, created: '100' }, { pid: 11, created: '110' }]);
  });

  it('reads nothing with no live session, and keeps the last values when a read fails', async () => {
    const errors: string[] = [];
    let answer: ProcessRow[] | { error: string } = [row(10, 1, '100', 5)];
    let pids: number[] = [];
    const sampler = new MemorySampler(() => pids, () => Promise.resolve(answer), 30_000, (error) => errors.push(error));

    await sampler.sample();
    expect(errors).toEqual([]);
    pids = [10];
    await sampler.sample();
    answer = { error: 'no table' };
    await sampler.sample();
    expect(errors).toEqual(['no table']);
    expect(sampler.memory([10])).toEqual(new Map([[10, 5]]));
  });

  it('reads again once a read ends when a sample was asked for during it, with the pids of then, and only once', async () => {
    const reads: Array<{ pids: number[]; done: (rows: ProcessRow[]) => void }> = [];
    let pids = [10];
    const sampler = new MemorySampler(() => pids, () => new Promise<ProcessRow[]>((done) => reads.push({ pids: [...pids], done })));
    const first = sampler.sample();

    // A session held while the first read runs, and two asks for it.
    pids = [10, 20];
    void sampler.sample();
    void sampler.sample();
    expect(reads).toHaveLength(1);
    reads[0]!.done([row(10, 1, '100', 5)]);
    await first;
    await until(() => expect(reads).toHaveLength(2));
    expect(reads[1]!.pids).toEqual([10, 20]);
    reads[1]!.done([row(10, 1, '100', 5), row(20, 1, '120', 4)]);
    await until(() => expect(sampler.tree(20)).toEqual([{ pid: 20, created: '120' }]));
    expect(reads).toHaveLength(2);
  });
});
