import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { START_TIMEOUT_MS } from './nodePty.js';
import { KILL_DEADLINE_MS, LineReader, MAX_HOST_LINE_BYTES, PIPE_PROTOCOL, SUPPORTED_PROTOCOLS, encode, parseHostMessage } from './protocol.js';
import type { ClientMessage, HostMessage, SessionEntry, SpawnRequest } from './protocol.js';

export class HolderError extends Error {
  constructor(
    message: string,
    /** The holder answered the request with an error, so it did nothing; false when the connection failed or the answer did not come in time, and the request may have run. */
    readonly refused = false,
    /** The client never sent the request, as on a closed connection or to a holder that does not serve it, so the holder did nothing. */
    readonly notSent = false,
  ) {
    super(message);
  }
}

function otherProtocol(protocol: number): string {
  return `The terminal host speaks protocol ${protocol}, not ${SUPPORTED_PROTOCOLS.join(' or ')}.`;
}

/** Why a holder of a supported protocol without pipe programs refuses one. */
export const NO_PIPES = 'Structured sessions start once the terminal host restarts.';

export interface Welcome {
  protocol: number;
  build: string;
  pid: number;
}

export interface ConnectOptions {
  port: number;
  token: string;
  /** How long to wait for the connection and the welcome; 5 seconds by default. */
  timeoutMs?: number;
  /**
   * How long to wait for a request's answer; 5 seconds by default. A spawn or kill also gets the time the holder itself may wait on the program:
   * its start, and for a kill its end too.
   */
  requestTimeoutMs?: number;
}

/** A watched event: a session exited, or a client attached or detached. */
export type HolderEvent = Extract<HostMessage, { type: 'exited' | 'attached' | 'detached' }>;

type Request = ClientMessage extends infer M ? (M extends { id: number } ? Omit<M, 'id'> : never) : never;

/** Opens a connection and completes the hello; rejects with the holder's refusal. */
function open(options: ConnectOptions, onMessage: (message: HostMessage) => void, onClose: (error: HolderError) => void): Promise<{ socket: Socket; welcome: Welcome }> {
  return new Promise((resolve, reject) => {
    const socket = connect(options.port, '127.0.0.1');
    const reader = new LineReader(MAX_HOST_LINE_BYTES);
    let welcome: Welcome | null = null;
    let closed = false;
    const timer = setTimeout(() => fail(new HolderError('The terminal host did not answer.')), options.timeoutMs ?? 5_000);

    function fail(error: HolderError): void {
      if (closed) {
        return;
      }

      closed = true;
      clearTimeout(timer);
      socket.destroy();

      if (welcome === null) {
        reject(error);
      } else {
        onClose(error);
      }
    }

    socket.on('connect', () => socket.write(encode({ type: 'hello', token: options.token })));
    socket.on('error', (error) => fail(new HolderError(`The terminal host could not be reached: ${error.message}`)));
    socket.on('close', () => fail(new HolderError('The terminal host closed the connection.')));
    socket.on('data', (chunk: Buffer) => {
      const lines = reader.push(chunk);

      if (!Array.isArray(lines)) {
        fail(new HolderError(lines.error));
        return;
      }

      for (const line of lines) {
        const message = parseHostMessage(line);

        if (message === null) {
          fail(new HolderError('The terminal host sent a malformed message.'));
          return;
        }

        if (welcome === null) {
          if (message.type !== 'welcome') {
            fail(new HolderError(message.type === 'error' ? message.message : 'The terminal host did not welcome the connection.'));
            return;
          }

          clearTimeout(timer);
          welcome = { protocol: message.protocol, build: message.build, pid: message.pid };
          resolve({ socket, welcome });
        } else if (message.type === 'error' && message.re === undefined) {
          fail(new HolderError(message.message));
          return;
        } else {
          onMessage(message);
        }
      }
    });
  });
}

/** The holder calls a harness makes; `HolderClient` provides them, each failing at its request deadline, so an unanswered call is a failed read, never a hang. */
export interface HolderAccess {
  spawn(request: SpawnRequest): Promise<{ session: string; pid: number }>;
  list(): Promise<SessionEntry[]>;
  /** Ends the session's program; with `launch`, only while its owner names that launch. */
  kill(session: string, launch?: string): Promise<number | null>;
  screen(session: string): Promise<{ head: string; text: string }>;
  /** Whether the holder holds pipe programs (`PIPE_PROTOCOL`), so a structured session can start in it. */
  pipes(): boolean;
  /** Writes to a pipe program's stdin under its launch. */
  writePipe(session: string, launch: string, data: string): Promise<void>;
  /** Raises a pipe program's ack floor. */
  ack(session: string, launch: string, seq: number): Promise<void>;
  /** Follows a pipe program's stdout on a connection of its own. */
  tail(options: TailOptions): Promise<PipeTail>;
}

/** The running holder, as the server finds it; `gone`: no holder holds the lock, so every session it held has ended. */
export type HolderLookup = { holder: HolderAccess } | { gone: true } | { error: string };

/** A control connection to the terminal holder. */
export class HolderClient {
  #socket!: Socket;
  #nextId = 1;
  #closed: HolderError | null = null;
  readonly #pending = new Map<number, { resolve: (message: HostMessage) => void; reject: (error: HolderError) => void }>();
  #onEvent: ((event: HolderEvent) => void) | null = null;
  #onClose: ((error: HolderError) => void) | null = null;
  #requestTimeoutMs = 5_000;
  #options!: ConnectOptions;
  welcome!: Welcome;
  /** The holder's own resident memory as its last `list` reply said; null before one, or from an older holder. */
  memoryBytes: number | null = null;

  private constructor() {}

  static async connect(options: ConnectOptions): Promise<HolderClient> {
    const client = new HolderClient();
    const { socket, welcome } = await open(options, (message) => client.#receive(message), (error) => client.#close(error));

    client.#socket = socket;
    client.#options = options;
    client.welcome = welcome;
    client.#requestTimeoutMs = options.requestTimeoutMs ?? client.#requestTimeoutMs;

    return client;
  }

  /** Called once when the connection ends, with why. */
  onClose(listener: (error: HolderError) => void): void {
    this.#onClose = listener;
  }

  /** Starts a program; a pipe program needs a holder of `PIPE_PROTOCOL`. */
  async spawn(request: SpawnRequest): Promise<{ session: string; pid: number }> {
    const reply = await this.#request({ type: 'spawn', ...request }, 'spawned', START_TIMEOUT_MS, request.io === 'pipe' ? PIPE_PROTOCOL : undefined);

    return { session: reply.session, pid: reply.pid };
  }

  async list(): Promise<SessionEntry[]> {
    const { sessions, memoryBytes } = await this.#request({ type: 'list' }, 'sessions');

    this.memoryBytes = memoryBytes ?? null;

    // List remains available for stopping sessions on an older holder.
    return this.compatible ? sessions : sessions.map((entry) => ({ ...entry, owner: entry.owner ?? null, starting: entry.starting ?? false }));
  }

  /**
   * Ends the session's process tree, once it has started when it is starting; resolves its exit code once it has exited. With `launch`, the holder
   * ends it only while its owner names that launch, and refuses as for a session it does not hold.
   */
  async kill(session: string, launch?: string): Promise<number | null> {
    return (await this.#request({ type: 'kill', session, ...(launch === undefined ? {} : { launch }) }, 'killed', START_TIMEOUT_MS + KILL_DEADLINE_MS)).exitCode;
  }

  /** The start of the session's output and its visible screen, as text. */
  async screen(session: string): Promise<{ head: string; text: string }> {
    const reply = await this.#request({ type: 'screen', session }, 'screen');

    return { head: reply.head, text: reply.text };
  }

  /** The screen and scrollback serialized with their attributes, size and revision. */
  async snapshot(session: string, scrollback: number): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }> {
    const reply = await this.#request({ type: 'snapshot', session, scrollback }, 'snapshot');

    return { data: reply.data, cols: reply.cols, rows: reply.rows, rev: reply.rev, keyAt: reply.keyAt };
  }

  /** Types without attaching. When ifRev is given, the holder refuses input if the screen revision changed. */
  async write(session: string, data: string, key = false, ifRev?: number): Promise<{ rev: number }> {
    return { rev: (await this.#request({ type: 'write', session, data, ...(key ? { key: true } : {}), ...(ifRev === undefined ? {} : { ifRev }) }, 'written')).rev };
  }

  /** Whether the holder holds pipe programs: it speaks a supported protocol of `PIPE_PROTOCOL` or later. */
  pipes(): boolean {
    return this.compatible && this.welcome.protocol >= PIPE_PROTOCOL;
  }

  /** Writes to a pipe program's stdin under its launch; resolves once the holder has written it. */
  async writePipe(session: string, launch: string, data: string): Promise<void> {
    await this.#request({ type: 'write', session, data, launch }, 'written', 0, PIPE_PROTOCOL);
  }

  /** Raises a pipe program's ack floor to `seq`, so the holder may drop the lines at or below it. */
  async ack(session: string, launch: string, seq: number): Promise<void> {
    await this.#request({ type: 'ack', session, launch, seq }, 'acked', 0, PIPE_PROTOCOL);
  }

  /** Follows a pipe program's stdout on a connection of its own, as `Viewer` follows a screen. */
  tail(options: TailOptions): Promise<PipeTail> {
    if (this.#closed !== null) {
      return Promise.reject(new HolderError(this.#closed.message, false, true));
    }

    if (this.welcome.protocol < PIPE_PROTOCOL || !this.compatible) {
      return Promise.reject(new HolderError(this.compatible ? NO_PIPES : otherProtocol(this.welcome.protocol), false, true));
    }

    return PipeTail.open({ port: this.#options.port, token: this.#options.token, ...(this.#options.timeoutMs === undefined ? {} : { timeoutMs: this.#options.timeoutMs }), ...options });
  }

  /** Resizes the pseudo-terminal without attaching and returns its revision. */
  async size(session: string, cols: number, rows: number): Promise<{ rev: number }> {
    return { rev: (await this.#request({ type: 'size', session, cols, rows }, 'sized')).rev };
  }

  /** Delivers exits, attaches and detaches on this connection from now on. */
  async watch(listener: (event: HolderEvent) => void): Promise<void> {
    this.#onEvent = listener;
    await this.#request({ type: 'watch' }, 'watching');
  }

  /** Asks the holder to exit; rejects while it holds a live session. */
  async shutdown(): Promise<void> {
    await this.#request({ type: 'shutdown' }, 'bye');
  }

  close(): void {
    this.#socket.destroy();
  }

  /**
   * Whether the holder speaks a protocol whose terminal operations this client uses (`SUPPORTED_PROTOCOLS`); with another, only `list`, `kill`
   * and `shutdown` may be sent. Pipe programs also need `PIPE_PROTOCOL`.
   */
  get compatible(): boolean {
    return SUPPORTED_PROTOCOLS.includes(this.welcome.protocol);
  }

  /**
   * Sends a request and waits for its answer for the request deadline plus `programMs`. An answer that does not come in time rejects, not
   * refused, since the holder may have acted on the request, and a late answer is dropped. A request that needs protocol `minimum` is not
   * sent to an older holder, which would ignore the fields it does not know.
   */
  #request<T extends HostMessage['type']>(request: Request, expected: T, programMs = 0, minimum?: number): Promise<Extract<HostMessage, { type: T }>> {
    if (this.#closed !== null) {
      return Promise.reject(new HolderError(this.#closed.message, false, true));
    }

    if (!this.compatible && request.type !== 'list' && request.type !== 'kill' && request.type !== 'shutdown') {
      return Promise.reject(new HolderError(otherProtocol(this.welcome.protocol), false, true));
    }

    if (minimum !== undefined && this.welcome.protocol < minimum) {
      return Promise.reject(new HolderError(NO_PIPES, false, true));
    }

    const id = this.#nextId++;
    const ms = this.#requestTimeoutMs + programMs;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new HolderError(`The terminal host did not answer ${request.type} within ${ms / 1000} seconds; it may have acted on it.`));
      }, ms);

      this.#pending.set(id, {
        resolve: (message) => {
          clearTimeout(timer);

          if (message.type === expected) {
            resolve(message as Extract<HostMessage, { type: T }>);
          } else {
            reject(new HolderError(`The terminal host answered ${message.type} to ${request.type}.`));
          }
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#socket.write(encode({ ...request, id } as ClientMessage));
    });
  }

  #receive(message: HostMessage): void {
    if ('re' in message && message.re !== undefined) {
      const pending = this.#pending.get(message.re);

      this.#pending.delete(message.re);

      if (message.type === 'error') {
        pending?.reject(new HolderError(message.message, true));
      } else {
        pending?.resolve(message);
      }

      return;
    }

    if (message.type === 'exited' || message.type === 'attached' || message.type === 'detached') {
      this.#onEvent?.(message);
    }
  }

  #close(error: HolderError): void {
    this.#closed = error;

    for (const pending of this.#pending.values()) {
      pending.reject(error);
    }

    this.#pending.clear();
    this.#onClose?.(error);
  }
}

export interface AttachOptions extends ConnectOptions {
  session: string;
  cols: number;
  rows: number;
  /** Replay, then output, to write to the terminal in order. */
  onData: (data: string) => void;
  /** The replay has been delivered. */
  onReplayed?: () => void;
  /** The program exited. */
  onExit?: (exitCode: number | null) => void;
  /** The connection ended, with the holder's refusal when there was one. */
  onClose?: (error: HolderError | null) => void;
}

/** A client attached to one session: it receives the session's screen and output and sends input and size. */
export class Attachment {
  readonly #socket: Socket;
  readonly welcome: Welcome;

  private constructor(socket: Socket, welcome: Welcome) {
    this.#socket = socket;
    this.welcome = welcome;
  }

  static async open(options: AttachOptions): Promise<Attachment> {
    let exited = false;
    const { socket, welcome } = await open(
      options,
      (message) => {
        if (message.type === 'replay' || message.type === 'output') {
          options.onData(message.data);
        } else if (message.type === 'replayed') {
          options.onReplayed?.();
        } else if (message.type === 'exited') {
          exited = true;
          options.onExit?.(message.exitCode);
        }
      },
      (error) => options.onClose?.(exited ? null : error),
    );

    if (!SUPPORTED_PROTOCOLS.includes(welcome.protocol)) {
      socket.destroy();
      throw new HolderError(otherProtocol(welcome.protocol));
    }

    socket.write(encode({ type: 'attach', session: options.session, cols: options.cols, rows: options.rows }));

    return new Attachment(socket, welcome);
  }

  input(data: string): void {
    this.#socket.write(encode({ type: 'input', data }));
  }

  resize(cols: number, rows: number): void {
    this.#socket.write(encode({ type: 'resize', cols, rows }));
  }

  /** Detaches; the session keeps running. */
  close(): void {
    this.#socket.destroy();
  }
}

export interface ViewOptions extends ConnectOptions {
  session: string;
  /** The size the screen is drawn at from here on: before the replay, and at each resize, in order with the data. */
  onSize: (cols: number, rows: number) => void;
  /** Replay, then output, to write to the terminal in order. */
  onData: (data: string) => void;
  onReplayed?: () => void;
  onExit?: (exitCode: number | null) => void;
  /** The connection ended, with the holder's refusal when there was one. */
  onClose?: (error: HolderError | null) => void;
}

/** A client that watches one session's screen without attaching: it never changes the session's size and cannot type (`view`). */
export class Viewer {
  readonly #socket: Socket;

  private constructor(socket: Socket) {
    this.#socket = socket;
  }

  /** Rejects, refused, for a holder of another protocol. */
  static async open(options: ViewOptions): Promise<Viewer> {
    let exited = false;
    const { socket, welcome } = await open(
      options,
      (message) => {
        if (message.type === 'replay' || message.type === 'output') {
          options.onData(message.data);
        } else if (message.type === 'resized') {
          options.onSize(message.cols, message.rows);
        } else if (message.type === 'replayed') {
          options.onReplayed?.();
        } else if (message.type === 'exited') {
          exited = true;
          options.onExit?.(message.exitCode);
        }
      },
      (error) => options.onClose?.(exited ? null : error),
    );

    if (!SUPPORTED_PROTOCOLS.includes(welcome.protocol)) {
      socket.destroy();
      throw new HolderError(otherProtocol(welcome.protocol), true);
    }

    socket.write(encode({ type: 'view', session: options.session }));

    return new Viewer(socket);
  }

  close(): void {
    this.#socket.destroy();
  }
}

export interface TailOptions {
  session: string;
  launch: string;
  /** Replays the kept lines after this seq; null replays those after the ack floor. */
  after: number | null;
  /** Each line, whole, in order. */
  onLine(seq: number, line: string): void;
  /** Lines before `first` that the holder no longer has, or a line longer than its cap, were dropped. */
  onGap?(first: number): void;
  /** The kept lines are delivered; new lines follow. */
  onReplayed?(): void;
  /** The program exited, with the end of its stderr. */
  onExit?(exitCode: number | null, stderr: string): void;
  /** The connection ended, with the holder's refusal when there was one. */
  onClose?(error: HolderError | null): void;
}

/** A client that follows one pipe program's stdout lines (`tail`). */
export class PipeTail {
  readonly #socket: Socket;

  private constructor(socket: Socket) {
    this.#socket = socket;
  }

  /** Rejects, not sent, for a holder without pipe programs. */
  static async open(options: ConnectOptions & TailOptions): Promise<PipeTail> {
    let exited = false;
    /** The parts of a line whose last part has not come. */
    let parts: string[] = [];
    const { socket, welcome } = await open(
      options,
      (message) => {
        if (message.type === 'line') {
          parts.push(message.data);

          if (message.more !== true) {
            const line = parts.join('');

            parts = [];
            options.onLine(message.seq, line);
          }
        } else if (message.type === 'gap') {
          options.onGap?.(message.first);
        } else if (message.type === 'tailed') {
          options.onReplayed?.();
        } else if (message.type === 'exited') {
          exited = true;
          options.onExit?.(message.exitCode, message.stderr ?? '');
        }
      },
      (error) => options.onClose?.(exited ? null : error),
    );

    if (!SUPPORTED_PROTOCOLS.includes(welcome.protocol) || welcome.protocol < PIPE_PROTOCOL) {
      socket.destroy();
      throw new HolderError(SUPPORTED_PROTOCOLS.includes(welcome.protocol) ? NO_PIPES : otherProtocol(welcome.protocol), false, true);
    }

    socket.write(encode({ type: 'tail', session: options.session, launch: options.launch, after: options.after }));

    return new PipeTail(socket);
  }

  /** Stops following; the program keeps running and its lines stay kept above the floor. */
  close(): void {
    this.#socket.destroy();
  }
}
