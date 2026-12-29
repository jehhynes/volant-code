import { t } from '@volant/shared/language/serverTexts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HolderClient, HolderError, LineReader, MAX_HOST_LINE_BYTES, recordPath } from '@volant/holder';
import type { SessionEntry } from '@volant/holder';
import { Host } from '@volant/holder/host';
import type { Disposable, Pty } from '@volant/holder/host';
import type { Session } from '@volant/domain/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withinTest } from '../../../../../tools/vitest-wait.js';
import { HeldSessions } from '../heldSessions.js';
import type { HeldSessionsDeps } from '../heldSessions.js';
import { HolderLink } from '../holder.js';
import { SessionLanes } from '../lanes.js';

const TOKEN = 'c'.repeat(64);
const HOLDER_PID = 4343;
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A pseudo-terminal that echoes what is typed and exits when the holder ends it. */
class EchoPty implements Pty {
  readonly writes: string[] = [];
  readonly sizes: Array<[number, number]> = [];
  #data: Array<(data: string) => void> = [];
  #exit: Array<(exit: { exitCode: number | null }) => void> = [];

  constructor(readonly pid: number, readonly args: string[]) {}

  onData(listener: (data: string) => void): Disposable {
    this.#data.push(listener);
    return { dispose: () => (this.#data = this.#data.filter((one) => one !== listener)) };
  }

  onExit(listener: (exit: { exitCode: number | null }) => void): Disposable {
    this.#exit.push(listener);
    return { dispose: () => (this.#exit = this.#exit.filter((one) => one !== listener)) };
  }

  write(data: string): void {
    this.writes.push(data);
    this.#data.forEach((listener) => listener(data));
  }

  resize(cols: number, rows: number): void {
    this.sizes.push([cols, rows]);
  }

  exit(exitCode: number): void {
    this.#exit.forEach((listener) => listener({ exitCode }));
  }
}

type Message = Record<string, unknown>;

/**
 * A protocol-3 holder: a real `Host` behind a loopback peer that applies protocol 3's rules as `main` before protocol 4 had them. It announces
 * protocol 3; `tail` and `ack` are unknown message types, which close the connection; a spawn's `io` and a write's `launch` are fields it does
 * not know and leaves out, so a spawn without a size is invalid; and its `list` entries and exits carry no `io` or `stderr`. It records every
 * message a client sent it.
 */
async function protocol3Holder(): Promise<{ port: number; received: Message[]; ptys: EchoPty[] }> {
  const ptys: EchoPty[] = [];
  const host = new Host({
    token: TOKEN,
    build: 'build-3',
    pid: HOLDER_PID,
    spawnPty: (_file, args) => {
      const pty = new EchoPty(7000 + ptys.length, args);

      ptys.push(pty);
      return pty;
    },
    killTree: (pid) => {
      ptys.find((pty) => pty.pid === pid)?.exit(1);
      return Promise.resolve(null);
    },
    closePty: (pty) => {
      (pty as EchoPty).exit(0);
      return true;
    },
  });
  const hostPort = await host.listen();
  const received: Message[] = [];
  const sockets = new Set<Socket>();
  const peer: Server = createServer((client) => {
    const upstream = connect(hostPort, '127.0.0.1');
    const fromClient = new LineReader(MAX_HOST_LINE_BYTES);
    const fromHost = new LineReader(MAX_HOST_LINE_BYTES);
    const refuse = (message: string) => {
      client.end(JSON.stringify({ type: 'error', message }) + '\n');
      upstream.destroy();
    };

    sockets.add(client);
    sockets.add(upstream);
    client.on('error', () => undefined);
    upstream.on('error', () => undefined);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.on('data', (chunk: Buffer) => {
      for (const line of fromClient.push(chunk) as string[]) {
        const message = JSON.parse(line) as Message;

        received.push(message);

        if (message.type === 'tail' || message.type === 'ack') {
          refuse(`Unknown message type ${JSON.stringify(message.type)}.`);
          return;
        }

        const { io: _io, ...known } = message;
        const forwarded = message.type === 'spawn' ? known : message.type === 'write' ? (({ launch: _launch, ...rest }) => rest)(message) : message;

        if (message.type === 'spawn' && (typeof message.cols !== 'number' || typeof message.rows !== 'number')) {
          refuse('Invalid spawn message.');
          return;
        }

        upstream.write(JSON.stringify(forwarded) + '\n');
      }
    });
    upstream.on('data', (chunk: Buffer) => {
      for (const line of fromHost.push(chunk) as string[]) {
        const message = JSON.parse(line) as Message;
        const strip = ({ io: _io, stderr: _stderr, ...entry }: Message) => entry;
        const sent =
          message.type === 'welcome'
            ? { ...message, protocol: 3 }
            : message.type === 'sessions'
              ? { ...message, sessions: (message.sessions as Message[]).map(strip) }
              : message.type === 'exited'
                ? strip(message)
                : message;

        client.write(JSON.stringify(sent) + '\n');
      }
    });
  });

  await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => peer.close(resolve));
    await host.close();
  });

  return { port: (peer.address() as { port: number }).port, received, ptys };
}

describe('a server with protocol-4 holder code and a protocol-3 holder still running', () => {
  it('keeps the protocol-3 holder, starts, resumes and attaches a console through it, and refuses pipe programs without sending them', async () => {
    const holder = await protocol3Holder();
    const volantFolder = join(mkdtempSync(join(tmpdir(), 'server-holder-versions-')), '.volant');
    const logs: string[] = [];
    const launched: string[][] = [];

    mkdirSync(volantFolder, { recursive: true });
    closers.push(() => rmSync(join(volantFolder, '..'), { recursive: true, force: true }));
    writeFileSync(recordPath(volantFolder), JSON.stringify({ protocol: 3, build: 'build-3', port: holder.port, token: TOKEN, pid: HOLDER_PID, startedAt: '2026-12-11T00:00:00.000Z' }));

    const link = new HolderLink({
      volantFolder,
      nodePath: () => process.execPath,
      log: (line) => logs.push(line),
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      lockHeld: async () => true,
      launch: (_node, args) => void launched.push(args),
    });

    closers.push(() => link.close());

    // What a harness's `holder(true)` port returns (harnessPorts.ts): the running holder, neither replaced nor asked to exit.
    const found = await link.find(true);

    expect('holder' in found && found.holder.welcome).toEqual({ protocol: 3, build: 'build-3', pid: HOLDER_PID });
    expect('holder' in found && found.holder.compatible).toBe(true);

    const access = (found as { holder: HolderClient }).holder;
    const owner = (launch: string) => ({ session: 's1', workItemId: 1, key: 'adhoc 1', nativeSessionId: null, role: 'agent', launch });
    const terminal = { session: 's1', label: 'item 1', file: 'claude', args: ['--session-id', 'n1'], cwd: 'D:/work', env: {}, cols: 120, rows: 40 };

    // Start, as Claude's terminal start spawns: a pseudo-terminal under its launch.
    expect(await access.spawn({ ...terminal, owner: owner('L1') })).toEqual({ session: 's1', pid: 7000 });

    const listed: SessionEntry[] = await access.list();

    expect(listed).toEqual([expect.objectContaining({ session: 's1', pid: 7000, exitedAt: null, owner: owner('L1') })]);
    expect(listed[0]).not.toHaveProperty('io');

    // Resume: the launch ends and the next one starts under the same ID.
    expect(await access.kill('s1', 'L1')).toBe(0);
    expect(await access.spawn({ ...terminal, args: ['--resume', 'n1'], owner: owner('L2') })).toEqual({ session: 's1', pid: 7001 });

    // The console: the page's view, typing and resize go through the server's held sessions.
    const lanes = new SessionLanes();
    const stored: Session = { id: 's1', workItemId: 1, state: 'running', released: false, retiredIds: [], nativeSessionId: 'n1', shortId: null, launchId: 'L2' } as unknown as Session;
    const held = new HeldSessions({
      holder: link,
      volantFolder,
      nodePath: () => process.execPath,
      store: { sessions: { session: (id) => (id === 's1' ? stored : null) }, work: { workItem: () => null, ticket: () => null } },
      lanes,
      ops: () => ({ terminal: () => ({ kind: 'session', id: 's1' }) }),
      checkFolder: () => null,
      holds: () => true,
      stop: () => null,
      readRoster: async () => {},
      kill: async () => null,
      track: () => undefined,
      changed: () => {},
      now: () => Date.now(),
      log: (line) => logs.push(line),
    } as HeldSessionsDeps);
    const shown: string[] = [];
    const view = await held.view('s1', { onSize: (cols, rows) => shown.push(`size ${cols}x${rows}`), onData: (data) => shown.push(data), onReplayed: () => shown.push('replayed'), onExit: () => shown.push('exit'), onClose: () => shown.push('closed') });

    closers.push(() => view.close());
    await vi.waitFor(() => expect(shown).toContain('replayed'), withinTest());
    expect(held.cannotType()).toBeNull();
    await held.size('s1', 100, 30);
    expect(await held.write('s1', 'hello', true)).toEqual({ rev: expect.any(Number) });
    await vi.waitFor(() => expect(shown.join('')).toContain('hello'), withinTest());
    expect(holder.ptys[1]!.writes).toEqual(['hello']);
    expect(holder.ptys[1]!.sizes).toEqual([[100, 30]]);
    expect((await held.screen('s1', 0))?.data).toContain('hello');

    // Pipe programs wait for a holder of protocol 4, and nothing of them reaches this one.
    const notSent = (error: unknown) => (error instanceof HolderError && error.notSent ? error.message : String(error));
    const pipe = { session: 's2', label: 'item 2', file: 'claude', args: ['-p'], cwd: 'D:/work', env: {}, io: 'pipe' as const, owner: { ...owner('L1'), session: 's2' } };

    expect(await access.spawn(pipe).catch(notSent)).toBe(t('session.host.noPipes.error'));
    expect(await access.writePipe('s1', 'L2', 'x').catch(notSent)).toBe(t('session.host.noPipes.error'));
    expect(await access.ack('s1', 'L2', 0).catch(notSent)).toBe(t('session.host.noPipes.error'));
    expect(await access.tail({ session: 's1', launch: 'L2', after: null, onLine: () => undefined }).catch(notSent)).toBe(t('session.host.noPipes.error'));
    expect(holder.received.filter((message) => message.type !== 'hello').map((message) => message.type)).toEqual(['spawn', 'list', 'kill', 'spawn', 'view', 'size', 'write', 'snapshot']);
    expect(holder.received.some((message) => 'io' in message || (message.type === 'write' && 'launch' in message))).toBe(false);

    // Lookups keep using it: it is never shut down or replaced, and no holder is started.
    expect('holder' in (await link.find(true))).toBe(true);
    expect(launched).toEqual([]);
    expect(logs).toEqual([]);
  });
});
