import type { HolderAccess, PipeTail, SessionEntry, TailOptions } from '@volant/holder';
import { recorded } from './fixtures.js';
import type { Recorded } from './fixtures.js';

type Json = Record<string, unknown>;

/** What a written line is, without its IDs: its type with its control subtype, or an answer's decision. */
function kind(line: Json): string {
  const request = line['request'] as Json | undefined;
  const response = (line['response'] as Json | undefined)?.['response'] as Json | undefined;

  return [line['type'], request?.['subtype'], request?.['cancel_queued'], response?.['behavior']].filter((part) => part !== undefined).join(' ');
}

/**
 * A terminal host holding one structured leg that replays a recorded `claude -p` run: each line Volant Code writes stands for the run's next
 * written line, whose IDs (a message's `uuid`, a control request's `request_id`) it maps to Volant Code's, and the run's lines up to its next
 * written one follow on stdout with those IDs. Lines are numbered from 1 and kept above the acked floor for a later tail, as the holder does.
 */
export class ReplayHolder {
  readonly #script: Recorded[];
  #cursor = 0;
  readonly #ids = new Map<string, string>();
  /** Every stdout line, by seq from 1. */
  readonly lines: string[] = [];
  /** What Volant Code wrote, parsed. */
  readonly writes: Json[] = [];
  floor = 0;
  readonly #tails = new Set<TailOptions>();
  exited: { code: number | null; stderr: string } | null = null;
  /** Writes fail like this while set. */
  writeError: Error | null = null;
  /** Holds back the run's lines after a write until `flush`. */
  hold = false;
  #held: Recorded[] = [];

  constructor(
    name: string,
    readonly session = 's1',
    readonly launch = 'L1',
  ) {
    this.#script = recorded(name);
  }

  /** The holder's `HolderAccess` view of this leg. */
  access(): HolderAccess {
    return {
      pipes: () => true,
      list: async () => [this.entry()],
      kill: async (session: string, launch?: string) => {
        if (launch !== undefined && launch !== this.launch) throw new Error(`No session ${session} is held under launch ${launch}.`);
        this.exit(0, '');
        return 0;
      },
      writePipe: async (_session: string, launch: string, data: string) => this.write(launch, data),
      ack: async (_session: string, _launch: string, seq: number) => {
        this.floor = Math.max(this.floor, seq);
      },
      tail: async (options: TailOptions) => this.tail(options),
    } as unknown as HolderAccess;
  }

  entry(): SessionEntry {
    return { session: this.session, exitedAt: this.exited === null ? null : 1, starting: false, pid: 4242, tree: [{ pid: 4242, created: '1' }], clients: 0, startedAt: 0, lastInputAt: null, lastOutputAt: null, owner: { session: this.session, workItemId: 1, key: null, nativeSessionId: 'native-1', role: 'agent', launch: this.launch } } as unknown as SessionEntry;
  }

  tail(options: TailOptions): PipeTail {
    const after = options.after ?? this.floor;

    const kept = this.lines.slice(after);

    // Following from here on, so a line written while the replay is read reaches it too.
    this.#tails.add(options);
    kept.forEach((line, index) => options.onLine(after + index + 1, line));
    options.onReplayed?.();

    return { close: () => void this.#tails.delete(options) } as unknown as PipeTail;
  }

  /** A server restart: every tail closes without an exit. */
  disconnect(): void {
    for (const tail of [...this.#tails]) tail.onClose?.(null);
    this.#tails.clear();
  }

  write(launch: string, data: string): void {
    if (this.writeError !== null) throw this.writeError;
    if (launch !== this.launch || this.exited !== null) throw new Error(`No session ${this.session} is held under launch ${launch}.`);

    const written = JSON.parse(data) as Json;
    const next = this.#script.slice(this.#cursor).findIndex((one) => one.dir === 'out');

    this.writes.push(written);

    if (next === -1) {
      return;
    }

    const expected = this.#script[this.#cursor + next]!.e;

    // The run plays on only for the write it recorded here: the same line type, control subtype and decision.
    if (kind(expected) !== kind(written)) {
      throw new Error(`The recorded run wrote ${kind(expected)} here, not ${kind(written)}.`);
    }

    this.#map(expected, written);
    this.#cursor += next + 1;
    this.#play();
  }

  /** Emits the run's lines up to its next written line. */
  #play(): void {
    while (this.#cursor < this.#script.length && this.#script[this.#cursor]!.dir === 'in') {
      const one = this.#script[this.#cursor++]!;

      if (this.hold) this.#held.push(one);
      else this.emit(this.#mapped(one.e));
    }
  }

  /** Emits the lines `hold` kept back. */
  flush(): void {
    const held = this.#held;

    this.#held = [];
    for (const one of held) this.emit(this.#mapped(one.e));
  }

  /** Emits the run's lines before its first written one, as a leg's start writes nothing until asked. */
  start(): void {
    this.#play();
  }

  /** Writes a line to stdout, numbered next. */
  emit(line: Json | string): void {
    const text = typeof line === 'string' ? line : JSON.stringify(line);

    this.lines.push(text);
    for (const tail of [...this.#tails]) tail.onLine(this.lines.length, text);
  }

  exit(code: number | null, stderr: string): void {
    if (this.exited !== null) return;
    this.exited = { code, stderr };
    for (const tail of [...this.#tails]) tail.onExit?.(code, stderr);
  }

  /** Recorded IDs of a written line and Volant Code's for it. */
  #map(expected: Json, written: Json): void {
    const pairs: Array<[unknown, unknown]> = [
      [expected['uuid'], written['uuid']],
      [expected['request_id'], written['request_id']],
      [(expected['response'] as Json | undefined)?.['request_id'], (written['response'] as Json | undefined)?.['request_id']],
    ];

    for (const [from, to] of pairs) {
      if (typeof from === 'string' && typeof to === 'string') this.#ids.set(from, to);
    }
  }

  #mapped(line: Json): string {
    let text = JSON.stringify(line);

    for (const [from, to] of this.#ids) text = text.split(from).join(to);
    return text;
  }
}
