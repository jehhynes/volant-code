import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { randomBytes } from 'node:crypto';
import { constants, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { answers } from '@volant/core/folders/answers';
import { Host } from './host.js';
import { onLogout } from './logout.js';
import { loadNodePty } from './nodePty.js';
import { spawnPipe } from './pipeChild.js';
import { MemorySampler, processSystem } from './processes.js';
import { pseudoTerminals } from './terminals.js';
import { PROTOCOL } from './protocol.js';
import { holderLockAddress, parseHolderRecord, recordPath } from './record.js';
import { removeRecord, writeRecord } from './writeRecord.js';

/** The macOS flock this holder holds, once taken. */
let flock: number | null = null;

/** How long the holder stays up while it holds no live session. */
const IDLE_EXIT_MS = 10 * 60_000;

function option(name: string): string | undefined {
  const prefix = `--${name}=`;

  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

/** One holder.log line in the server log's format (as logLine in @volant/core writes it): time, level, text. */
function log(message: string, level: 'error' | 'warn' | 'info' = 'info'): void {
  process.stdout.write(`${new Date().toISOString()} ${level.padEnd(5)} ${message}\n`);
}

function listen(address: string): Promise<Server | null> {
  return new Promise((resolve, reject) => {
    const socketServer = createServer((socket) => socket.destroy());

    socketServer.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? resolve(null) : reject(error)));
    socketServer.listen(address, () => resolve(socketServer));
  });
}

/** macOS's open(2) flag for an exclusive flock(2) lock, which Node's fs.constants lacks. */
const O_EXLOCK = 0x20;

/**
 * On macOS, whose busy socket can refuse a connection as if nothing listened, the flock `holder.lock` beside the socket, which the system
 * releases with this process: null while another holder has it.
 */
function holdFlock(volantFolder: string): number | null {
  try {
    return openSync(join(volantFolder, 'holder.lock'), constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EAGAIN' || (error as NodeJS.ErrnoException).code === 'EWOULDBLOCK') {
      return null;
    }

    throw error;
  }
}

/** Holds the single-instance lock, or null when another live holder holds it. */
async function holdLock(volantFolder: string): Promise<Server | null> {
  const address = holderLockAddress(volantFolder);

  if (process.platform !== 'win32' && process.platform !== 'linux') {
    // The flock stays held until this process ends; only its holder replaces the socket file.
    if (flock === null && (flock = holdFlock(volantFolder)) === null) {
      return null;
    }

    rmSync(address, { force: true });

    return listen(address);
  }

  const held = await listen(address);

  if (held !== null || process.platform === 'win32') {
    return held;
  }

  // A socket file outlives a crashed process; remove it only when nothing answers on it.
  if (await answers(address)) {
    return null;
  }

  rmSync(address, { force: true });

  return listen(address);
}

/** Whether the holder named by the record accepts connections. */
async function recordAnswers(volantFolder: string): Promise<boolean> {
  try {
    const record = parseHolderRecord(readFileSync(recordPath(volantFolder), 'utf8'));

    return (
      record !== null &&
      (await new Promise<boolean>((resolve) => {
        const socket = createConnection({ port: record.port, host: '127.0.0.1' }, () => {
          socket.destroy();
          resolve(true);
        });

        socket.on('error', () => resolve(false));
      }))
    );
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const volantFolder = option('volant-folder');

  if (volantFolder === undefined || volantFolder === '') {
    console.error('Usage: holder.js --volant-folder=<Volant Code folder> [--build=<build>]');
    process.exit(2);
  }

  mkdirSync(volantFolder, { recursive: true });

  // A holder ended by force can hold its pipe for a moment after its exit.
  let lock = await holdLock(volantFolder);

  for (let attempt = 0; lock === null && attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 200));

    if (!(await recordAnswers(volantFolder))) {
      lock = await holdLock(volantFolder);
    }
  }

  if (lock === null) {
    log('Another terminal host holds the lock of this Volant Code folder; exiting.');
    process.exit(0);
  }

  const idleExitMs = Number(option('idle-exit-ms') ?? IDLE_EXIT_MS);
  let idleTimer: NodeJS.Timeout | null = null;
  let host: Host | null = null;
  const processes = processSystem(process.platform);
  const terminals = pseudoTerminals(process.platform);
  const sampler = new MemorySampler(() => host?.list().filter((entry) => entry.exitedAt === null).map((entry) => entry.pid) ?? [], () => processes.table(), 30_000, (error) => log(`Process memory could not be read: ${error}`));

  let exiting = false;
  const exit = async (reason: string): Promise<void> => {
    if (exiting) {
      return;
    }

    exiting = true;
    log(`Exiting: ${reason}`);
    sampler.stop();
    await host?.endAll();
    await removeRecord(volantFolder, process.pid).catch((error: unknown) => log(`The terminal host record could not be removed: ${error instanceof Error ? error.message : String(error)}`, 'warn'));
    await host?.close();
    lock.close();
    process.exit(0);
  };

  const idle = (live: number): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }

    if (live === 0) {
      idleTimer = setTimeout(() => void exit('it held no session for the idle time'), idleExitMs);
    } else {
      void sampler.sample();
    }
  };

  const token = randomBytes(32).toString('hex');
  const build = option('build') ?? 'dev';

  host = new Host({
    token,
    build,
    spawnPty: await loadNodePty(),
    spawnPipe: (file, args, options) => spawnPipe(file, args, options),
    killTree: (pid) => processes.killTree(pid),
    closePty: (pty) => terminals.close(pty),
    closeAfterOutput: terminals.closeAfterOutput,
    releasePty: (pty) => void terminals.release(pty),
    log,
    memory: (pids) => sampler.memory(pids),
    tree: (pid) => sampler.tree(pid),
    onShutdown: () => void exit('shutdown was requested'),
    onLiveChange: idle,
  });

  const port = await host.listen();

  await writeRecord(volantFolder, { protocol: PROTOCOL, build, port, token, pid: process.pid, startedAt: new Date().toISOString() });
  sampler.start();
  idle(0);

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => void exit(`it received ${signal}`));
  }

  void onLogout(process.platform, () => void exit('the user logged out of macOS'), log);

  log(`Listening on 127.0.0.1:${port} for ${volantFolder} (protocol ${PROTOCOL}, Node.js ${process.version}).`);
}

// A crash would end every held session, so an unexpected error is logged and the holder keeps running.
process.on('uncaughtException', (error) => log(`Unexpected error: ${error.stack ?? error.message}`, 'error'));
process.on('unhandledRejection', (error) => log(`Unexpected rejection: ${String(error)}`, 'error'));

main().catch((error: unknown) => {
  log(`The terminal host could not start: ${(error as Error).stack ?? String(error)}`, 'error');
  process.exit(1);
});
