import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endTestProcesses } from '../../../../tools/test-processes.mjs';
import { withinTest } from '../../../../tools/vitest-wait.js';
import { HolderClient } from '../client.js';
import type { PipeTail } from '../client.js';
import { Host } from '../host.js';
import type { HostOptions } from '../host.js';
import { spawnPipe } from '../pipeChild.js';
import { processSystem } from '../processes.js';
import type { SpawnRequest } from '../protocol.js';

const killTree = (pid: number) => processSystem(process.platform).killTree(pid);

const TOKEN = 'b'.repeat(64);
const hosts: Host[] = [];
const closers: Array<{ close(): void }> = [];
const folders: string[] = [];
/** Processes the programs started, which the teardown checks are gone; a test ends what it leaves itself. */
const pids: number[] = [];

afterEach(async () => {
  closers.splice(0).forEach((one) => one.close());

  for (const host of hosts.splice(0)) {
    await host.endAll();
    await host.close();
  }

  await endTestProcesses({ pids: pids.splice(0) });

  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));

/** A held Node.js program running `code`, in a scratch folder, under launch `launch`. */
function program(session: string, launch: string, code: string, cwd: string): SpawnRequest {
  return {
    session,
    label: session,
    owner: { session, workItemId: 1, key: null, nativeSessionId: null, role: 'agent', launch },
    file: process.execPath,
    args: ['-e', code],
    cwd,
    env: environment,
    io: 'pipe',
  };
}

async function started(options: Partial<HostOptions> = {}, exitWaitMs?: number): Promise<{ client: HolderClient; logs: string[] }> {
  const logs: string[] = [];
  const host = new Host({
    token: TOKEN,
    build: 'test',
    spawnPty: () => {
      throw new Error('No pseudo-terminals here.');
    },
    spawnPipe: (file, args, pipeOptions) => spawnPipe(file, args, pipeOptions, exitWaitMs),
    killTree: (pid) => killTree(pid),
    log: (line) => logs.push(line),
    ...options,
  });

  hosts.push(host);

  const client = await HolderClient.connect({ port: await host.listen(), token: TOKEN, requestTimeoutMs: 20_000 });

  closers.push(client);

  return { client, logs };
}

function scratch(): string {
  const folder = mkdtempSync(join(tmpdir(), 'pipe-'));

  folders.push(folder);

  return folder;
}

interface Followed {
  tail: PipeTail;
  lines: Array<[number, string]>;
  exits: Array<[number | null, string]>;
}

async function follow(client: HolderClient, session: string, launch: string, after: number | null = null): Promise<Followed> {
  const followed: Followed = { tail: null as unknown as PipeTail, lines: [], exits: [] };

  followed.tail = await client.tail({ session, launch, after, onLine: (seq, line) => followed.lines.push([seq, line]), onExit: (code, stderr) => followed.exits.push([code, stderr]) });
  closers.push(followed.tail);

  return followed;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('a pipe program in a real process', () => {
  it('reads what is written to its stdin, numbers its stdout lines, and exits 0 when its input ends', async () => {
    const { client } = await started();
    const cwd = scratch();

    await client.spawn(program('s1', 'L1', "process.stdin.on('data', (d) => process.stdout.write(String(d).toUpperCase())); process.stdin.on('end', () => process.exit(0));", cwd));

    const followed = await follow(client, 's1', 'L1');

    await client.writePipe('s1', 'L1', 'hello\nwörld\n');
    await vi.waitFor(() => expect(followed.lines).toEqual([[1, 'HELLO'], [2, 'WÖRLD']]), withinTest());
    expect(await client.kill('s1', 'L1')).toBe(0);
    await vi.waitFor(() => expect(followed.exits).toEqual([[0, '']]), withinTest());
  });

  it('keeps its lines while no client follows it, for a later tail', async () => {
    const { client } = await started();
    const cwd = scratch();

    await client.spawn(program('s1', 'L1', "for (let i = 1; i <= 50; i++) console.log(JSON.stringify({ i })); process.stdin.resume();", cwd));
    await vi.waitFor(async () => expect((await client.list())[0]!.lastOutputAt).not.toBeNull(), withinTest());
    // An ack of a line not yet written is refused, so this waits for all 50; the lines at or below the floor stay within the keep budget.
    await vi.waitFor(() => client.ack('s1', 'L1', 50), withinTest());

    const restarted = await follow(client, 's1', 'L1', 40);

    await vi.waitFor(() => expect(restarted.lines.map(([seq]) => seq)).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50]), withinTest());
    expect(restarted.lines.at(-1)).toEqual([50, '{"i":50}']);
    await client.kill('s1', 'L1');
  });

  it('serves the end of stderr and the exit code of a program that fails at its start', async () => {
    const { client } = await started();
    const cwd = scratch();

    await client.spawn(program('s1', 'L1', "console.error('Not logged in.'); process.exit(3);", cwd));
    await vi.waitFor(async () => expect((await client.list())[0]).toMatchObject({ exitCode: 3, stderr: expect.stringContaining('Not logged in.') }), withinTest());

    const followed = await follow(client, 's1', 'L1');

    await vi.waitFor(() => expect(followed.exits).toEqual([[3, expect.stringContaining('Not logged in.')]]), withinTest());
  });

  it('refuses a program that cannot start', async () => {
    const { client } = await started();

    await expect(client.spawn({ ...program('s1', 'L1', '', scratch()), file: join(scratch(), 'missing.exe') })).rejects.toThrow(/missing\.exe could not be started: spawn .*ENOENT/);
    expect(await client.list()).toEqual([]);
  });

  it('kills the process tree of a program that keeps running after its input ends, so its child never writes', async () => {
    const { client, logs } = await started({ closeGraceMs: 500 });
    const cwd = scratch();
    const marker = join(cwd, 'written.txt');
    // The child stands for a background shell: it writes a file after 4 s unless it is ended first.
    const child = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'late')`;
    const code = [
      "const { spawn } = require('node:child_process');",
      `const c = spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => { ${child}; }, 4000)`)}], { stdio: 'ignore' });`,
      'console.log(JSON.stringify({ child: c.pid }));',
      'process.stdin.resume();',
      'setInterval(() => {}, 1000);',
    ].join('\n');

    await client.spawn(program('s1', 'L1', code, cwd));

    const followed = await follow(client, 's1', 'L1');

    await vi.waitFor(() => expect(followed.lines).toHaveLength(1), withinTest());

    const grandchild = (JSON.parse(followed.lines[0]![1]) as { child: number }).child;
    const root = (await client.list())[0]!.pid;

    pids.push(root, grandchild);
    expect(alive(grandchild)).toBe(true);
    expect(await client.kill('s1', 'L1')).not.toBe(0);
    expect(logs).toEqual([expect.stringMatching(/^Session s1 did not exit within 0.5 s of its terminal closing; ending its process tree\.$/)]);
    await vi.waitFor(() => expect([alive(root), alive(grandchild)]).toEqual([false, false]), withinTest());
    expect(existsSync(marker)).toBe(false);
  });

  it('reports the exit once, after the last line, when a descendant keeps its output open after it exited', async () => {
    const { client, logs } = await started({}, 300);
    const cwd = scratch();
    const code = [
      "const { spawn } = require('node:child_process');",
      // The descendant inherits stdout and stderr and outlives the program.
      "const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });",
      'console.log(JSON.stringify({ child: c.pid }));',
      "console.log('last');",
      'c.unref();',
    ].join('\n');

    await client.spawn(program('s1', 'L1', code, cwd));

    const followed = await follow(client, 's1', 'L1');

    await vi.waitFor(() => expect(followed.exits).toEqual([[0, '']]), withinTest());

    const descendant = (JSON.parse(followed.lines[0]![1]) as { child: number }).child;

    pids.push(descendant);
    // Ended before the teardown's check, whatever the assertions below find.
    closers.push({ close: () => void killTree(descendant) });
    expect(followed.lines.map(([seq, line]) => (seq === 1 ? 'child' : line))).toEqual(['child', 'last']);
    expect(alive(descendant)).toBe(true);
    expect(logs).toEqual(['Session s1 exited while a process it started kept its output open; that process may still run.']);
    // The leftovers check finds such a descendant; here the test ends it.
    expect(await killTree(descendant)).toBeNull();
  });
});
