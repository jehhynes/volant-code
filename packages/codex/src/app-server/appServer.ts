import { spawn } from 'node:child_process';
import type { Launch } from '@volant/domain/contract/harness';
import { randomUUID } from 'node:crypto';
import { Duplex } from 'node:stream';
import WebSocket from 'ws';
import { cliEnvironment, executableDirOnPath } from '@volant/core/exec';
import { auditShape } from '@volant/core/shapes';
import { CREDENTIAL_VARIABLE, redactCredentials } from '@volant/domain/reports/credential';
import { CODEX_IGNORED, CODEX_READ } from './shapes.js';

export type Json = Record<string, unknown>;
export const object = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};

/** A refused request is known not to have succeeded; a lost connection or timeout is not. Its message never holds a report credential. */
export class AppServerError extends Error {
  constructor(message: string, readonly refused = false, readonly notSent = false) { super(redactCredentials(message)); }
}

export const CODEX_RESTARTING = 'Codex is restarting and finishes its running turns first. Try again in a moment.';

/**
 * A refusal of a daemon that is shutting down: it joins and starts nothing, but runs its turns to their end and still answers reads of them
 * (codex.md M211).
 */
export class CodexRestarting extends AppServerError {
  /** `generation`: the connection that refused, which alone answers for the thread until it is joined on the next one. */
  constructor(readonly generation: number) { super(CODEX_RESTARTING, true); }
}

export interface RpcConnection {
  send(message: Json): void | Promise<void>;
  /** True once the peer answers, false when it does not answer in time; rejects when the connection closes first. */
  ping(): Promise<boolean>;
  close(): void;
}

/** How long a connection can go without a frame before a request checks it still reaches the daemon. */
export const QUIET_MS = 1_000;
/** How long a check waits for the daemon's pong; a busy daemon that answers later keeps its connection. */
export const PONG_TIMEOUT_MS = 5_000;

export interface AppServerDeps {
  /** How Codex runs, as detection last found it; read at each connection. */
  launch(): Launch;
  codexHome: string;
  env: Record<string, string>;
  log(line: string): void;
  timeoutMs?: number;
  /** Tests supply a recorded-protocol peer, never a developer daemon. */
  connect?(receive: (message: Json) => void, closed: (error: string) => void, launch: Launch): Promise<RpcConnection>;
}

/** One reconnectable client of Codex's built-in daemon. Closing it never stops the daemon or its threads. */
export class AppServer {
  #connection: RpcConnection | null = null;
  #connecting: Promise<RpcConnection> | null = null;
  #generation = 0;
  /** A random ID of the current connection, so a request ID of one connection is never taken for another's, after a restart too. */
  #connectionId = '';
  #restarting = false;
  #seq = 0;
  #pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  #listeners = new Set<(message: Json) => void>();
  #lostListeners = new Set<() => void>();
  #closed = false;
  /** When the current connection last received a frame, or a check of it went unanswered, by `performance.now()`. */
  #heard = 0;
  #pinging: { connection: RpcConnection; done: Promise<void> } | null = null;

  constructor(private readonly deps: AppServerDeps) {}

  listen(listener: (message: Json) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Hears each loss of the connection, after which no request of it can be answered. */
  listenLost(listener: () => void): () => void {
    this.#lostListeners.add(listener);
    return () => this.#lostListeners.delete(listener);
  }

  get generation(): number { return this.#generation; }

  /** Whether the daemon of this connection refused a request because it shuts down; it closes the connection as it exits. */
  get restarting(): boolean { return this.#restarting; }

  /** The current connection's random ID; empty before the first. */
  get connection(): string { return this.#connectionId; }

  /** `check` runs once the connection is ready, just before the write; a reason it returns refuses the request unsent. */
  async request(method: string, params: Json = {}, check?: () => string | null): Promise<Json> {
    // Nothing is written before the connection is ready, so its failure is unsent; a system error stays as it is, for the caller to read.
    const connection = await this.ready().catch((error: unknown) => {
      throw error instanceof AppServerError && !error.notSent ? new AppServerError(error.message, error.refused, true) : error;
    });
    const why = check?.() ?? null;
    if (why !== null) throw new AppServerError(why, false, true);
    return this.#request(connection, method, params);
  }

  async respond(id: string | number, result: unknown): Promise<void> {
    // A response belongs to this connection; reconnecting cannot answer a stale request.
    if (this.#connection === null) throw new AppServerError('Codex disconnected; reopen the pending request.', false, true);
    await this.#connection.send({ id, result });
  }

  /**
   * The connection, after checking that one quiet for over a second still reaches the daemon. Codex's proxy stays open after the daemon
   * restarts or updates itself and fails only at the next write (codex.md M203), so a request written to it would be lost with an unknown
   * outcome. A connection found lost is replaced at once; a new one has just answered `initialize`, so it is not checked again.
   */
  async ready(): Promise<RpcConnection> {
    const connection = await this.#find();
    if (performance.now() - this.#heard <= QUIET_MS) return connection;
    if (this.#pinging?.connection !== connection) {
      const done = connection.ping().then(
        // A connection that does not answer in time is kept, and not checked again for a second, so a busy daemon delays one request only.
        () => { if (this.#connection === connection) this.#heard = performance.now(); },
        // The close path usually retires the connection first; this covers a ping that hears of the close before it does.
        (error: unknown) => { if (this.#connection === connection) this.#lost(error instanceof Error ? error.message : String(error)); },
      ).then(() => {
        if (this.#pinging?.done === done) this.#pinging = null;
        if (this.#connection !== connection && !this.#closed) this.deps.log('Codex connection was lost while idle, as after a daemon restart or update; reconnecting.');
      });
      this.#pinging = { connection, done };
    }
    await this.#pinging.done;
    return this.#connection === connection ? connection : this.#find();
  }

  close(): void {
    this.#closed = true;
    this.#lost('Volant Code disconnected from Codex.');
  }

  async #find(): Promise<RpcConnection> {
    if (this.#closed) throw new AppServerError('The Codex client has closed.');
    if (this.#connecting !== null) return this.#connecting;
    if (this.#connection !== null) return this.#connection;
    this.#connecting ??= this.#connect().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  async #connect(): Promise<RpcConnection> {
    const generation = ++this.#generation;
    const receive = (message: Json): void => {
      if (generation !== this.#generation) return;
      this.#heard = performance.now();
      if (typeof message['id'] === 'number' && message['method'] === undefined) {
        const pending = this.#pending.get(message['id']);
        if (pending === undefined) return;
        this.#pending.delete(message['id']);
        clearTimeout(pending.timer);
        const error = message['error'] === undefined ? null : object(message['error']);
        if (error !== null && object(error['data'])['reason'] === 'serverShuttingDown') {
          this.#restarting = true;
          pending.reject(new CodexRestarting(generation));
        } else if (error !== null) pending.reject(new AppServerError(String(error['message'] ?? 'Codex refused the request.'), true));
        else pending.resolve(object(message['result']));
      } else {
        if (typeof message['method'] === 'string') auditShape(this.deps.log, 'codex', message['method'], CODEX_READ, CODEX_IGNORED);
        for (const listener of this.#listeners) listener(message);
      }
    };
    const closed = (error: string): void => { if (generation === this.#generation) this.#lost(error); };
    // Read at each connection, so one made after a path change runs the program detection found then. A connection is never dropped for it:
    // Codex's `daemon start` leaves a running daemon in place, and dropping the connection would end its open approvals.
    const launch = this.deps.launch();
    const connection = await (this.deps.connect?.(receive, closed, launch) ?? connectDaemon(this.deps, launch, receive, closed));
    if (this.#closed || generation !== this.#generation) { connection.close(); throw new AppServerError('Codex disconnected while connecting.'); }
    this.#connection = connection;
    this.#connectionId = randomUUID();
    try {
      await this.#request(connection, 'initialize', { clientInfo: { name: 'volant', version: '0.0.0' }, capabilities: { experimentalApi: true } });
      await connection.send({ method: 'initialized' });
      return connection;
    } catch (error) {
      this.#lost(String(error));
      throw error;
    }
  }

  #request(connection: RpcConnection, method: string, params: Json): Promise<Json> {
    return new Promise((resolve, reject) => {
      const id = ++this.#seq;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new AppServerError(`Codex did not answer ${method}; its outcome is unknown.`));
      }, this.deps.timeoutMs ?? 30_000);
      this.#pending.set(id, { resolve, reject, timer });
      try { Promise.resolve(connection.send({ id, method, params })).catch(error => { clearTimeout(timer); this.#pending.delete(id); reject(error instanceof AppServerError ? error : new AppServerError(String(error))); }); }
      catch (error) { clearTimeout(timer); this.#pending.delete(id); reject(error instanceof AppServerError ? error : new AppServerError(String(error))); }
    });
  }

  #lost(error: string): void {
    const connection = this.#connection;
    this.#connection = null;
    this.#connectionId = '';
    this.#restarting = false;
    ++this.#generation;
    connection?.close();
    if (connection !== null) for (const listener of this.#lostListeners) listener();
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new AppServerError(error));
    }
    this.#pending.clear();
  }
}

/**
 * The environment of the daemon Volant Code starts and its proxy. A thread's CLAUDE_ARTIFACTS_DIR and report credential are its own
 * (`artifactsConfig`, `credentialConfig`), never ones the server inherited from a session that started it: under `inherit = "all"` a thread
 * without its own would take the daemon's (codex.md P7).
 */
export function daemonEnvironment(base: NodeJS.ProcessEnv, deps: Pick<AppServerDeps, 'env' | 'codexHome'>, launch: Launch): NodeJS.ProcessEnv {
  const { CLAUDE_ARTIFACTS_DIR: _inherited, [CREDENTIAL_VARIABLE]: _credential, ...inherited } = cliEnvironment(base);

  return { ...inherited, ...deps.env, ...executableDirOnPath(launch.program), CODEX_HOME: deps.codexHome };
}

async function connectDaemon(deps: AppServerDeps, launch: Launch, receive: (message: Json) => void, closed: (error: string) => void): Promise<RpcConnection> {
  const env = daemonEnvironment(process.env, deps, launch);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(launch.file, [...launch.args, 'app-server', 'daemon', 'start'], { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (data: Buffer) => { stderr = (stderr + data.toString()).slice(-4096); });
    const timer = setTimeout(() => { child.kill(); reject(new AppServerError('Codex daemon did not start within 30 seconds.')); }, 30_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new AppServerError(`Codex daemon failed: ${stderr.trim() || `exit ${code}`}`)); });
  });
  const proxy = spawn(launch.file, [...launch.args, 'app-server', 'proxy'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const socket = new WebSocket('ws://localhost', {
    // proxy forwards the control socket, including the WebSocket handshake and framing. Node accepts a { readable, writable } pair, which
    // @types/node's Duplex.from omits.
    createConnection: () => Duplex.from({ readable: proxy.stdout, writable: proxy.stdin } as never) as never,
    handshakeTimeout: 10_000,
    maxPayload: 64 * 1024 * 1024,
  });
  // By line, so a report credential split across chunks is still redacted whole.
  const stderr = lines((line) => deps.log(`Codex proxy: ${line}`));
  proxy.stderr.on('data', stderr);
  proxy.stderr.on('end', () => stderr('\n'));
  proxy.on('error', (error) => { socket.terminate(); closed(error.message); });
  proxy.on('exit', () => { socket.terminate(); closed('The connection to Codex closed.'); });
  socket.on('message', (data) => {
    try { receive(object(JSON.parse(data.toString()))); }
    catch (error) { deps.log(`Codex event failed: ${String(error)}`); }
  });
  socket.on('close', () => closed('The connection to Codex closed.'));
  socket.on('error', (error) => closed(error.message));
  try { await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); }); }
  catch (error) { proxy.kill(); throw error; }
  return { send: message => writeSocket(socket, message), ping: () => pingSocket(socket), close: () => { socket.terminate(); proxy.kill(); } };
}

/** Calls `each` with each complete, non-empty line of the chunks it is given, with no report credential. */
export function lines(each: (line: string) => void): (data: Buffer | string) => void {
  let rest = '';

  return (data) => {
    const text = rest + data.toString();
    const parts = text.split('\n');

    rest = parts.pop()!;
    for (const part of parts) if (part.trim() !== '') each(redactCredentials(part.trim()));
  };
}

export function writeSocket(socket: Pick<WebSocket, 'readyState' | 'send'>, message: Json): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new AppServerError('The connection to Codex is not open.', false, true)); return; }
    socket.send(JSON.stringify(message), error => error == null ? resolve() : reject(error));
  });
}

/** Pings the socket: true on the pong, false without one within `timeoutMs`; rejects when the socket closes or fails first. */
export function pingSocket(socket: Pick<WebSocket, 'readyState' | 'ping' | 'once' | 'off'>, timeoutMs = PONG_TIMEOUT_MS): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new AppServerError('The connection to Codex closed.', false, true)); return; }
    const settle = (finish: () => void): void => {
      clearTimeout(timer);
      socket.off('pong', pong);
      socket.off('close', closed);
      socket.off('error', closed);
      finish();
    };
    const pong = (): void => settle(() => resolve(true));
    const closed = (): void => settle(() => reject(new AppServerError('The connection to Codex closed.', false, true)));
    const timer = setTimeout(() => settle(() => resolve(false)), timeoutMs);
    socket.once('pong', pong);
    socket.once('close', closed);
    socket.once('error', closed);
    try { socket.ping(); } catch { closed(); }
  });
}
