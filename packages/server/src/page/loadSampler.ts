import { cpus, freemem, hostname, totalmem } from 'node:os';
import { LOAD } from '@volant/shared/routes/pageEvents';
import type { Hello, LoadSample } from '@volant/shared/routes/pageEvents';
import type { HelloPart, PageEvents, Send } from './pageEvents.js';

/** How often the machine is read while a page is open. */
export const LOAD_MS = 5_000;

/** Each core's times since boot, as `os.cpus()` gives them, in milliseconds. */
type CoreTimes = ReadonlyArray<{ times: { user: number; nice: number; sys: number; idle: number; irq: number } }>;

export interface LoadSamplerDeps {
  events: Pick<PageEvents, 'pages' | 'notify'>;
  /** Volant Code's own memory: the terminal host's, as its last list said (null before one), and its live sessions' process trees with their count. */
  holder(): number | null;
  sessions(): { bytes: number; count: number };
  /** The machine; Node's `os` and the server's own resident memory by default. */
  machine?: { cpus(): CoreTimes; totalmem(): number; freemem(): number; hostname(): string; rss(): number };
}

const NODE_MACHINE = { cpus, totalmem, freemem, hostname, rss: () => process.memoryUsage.rss() };

/** The busy and total milliseconds of every core together. */
function totals(cores: CoreTimes): { busy: number; total: number } {
  let busy = 0;
  let total = 0;

  for (const { times } of cores) {
    const all = times.user + times.nice + times.sys + times.idle + times.irq;

    busy += all - times.idle;
    total += all;
  }

  return { busy, total };
}

/**
 * The load meter's readings of this machine (docs/product.md § Load meter): while one or more pages have a stream open, every `LOAD_MS` the CPU
 * in use since the last reading, the RAM in use and Volant Code's own memory, sent to every page as `load`; a page that opens gets the last one at
 * once. Nothing runs while no page is open, and nothing is kept.
 */
export class LoadSampler implements HelloPart {
  #timer: NodeJS.Timeout | null = null;
  #before: { busy: number; total: number } | null = null;
  #last: LoadSample | null = null;
  readonly #machine: NonNullable<LoadSamplerDeps['machine']>;

  constructor(private readonly deps: LoadSamplerDeps) {
    this.#machine = deps.machine ?? NODE_MACHINE;
  }

  hello(): Partial<Hello> {
    return { host: this.#machine.hostname() };
  }

  opened(_key: string, send: Send): void {
    if (this.#last !== null) {
      send(LOAD, { load: this.#last });
    }

    if (this.#timer === null) {
      this.#before = totals(this.#machine.cpus());
      this.#timer = setInterval(() => this.#sample(), LOAD_MS);
      this.#timer.unref();
    }
  }

  closed(): void {
    if (this.deps.events.pages().length === 0) {
      this.stop();
    }
  }

  /** Stops reading, as the last page closes or the server stops. */
  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
    }

    this.#timer = null;
    this.#before = null;
    this.#last = null;
  }

  #sample(): void {
    const now = totals(this.#machine.cpus());
    const before = this.#before ?? now;
    const total = now.total - before.total;
    const memTotal = this.#machine.totalmem();
    const sessions = this.deps.sessions();

    this.#before = now;
    this.#last = {
      cpu: total > 0 ? Math.min(100, Math.max(0, ((now.busy - before.busy) / total) * 100)) : 0,
      memUsed: memTotal - this.#machine.freemem(),
      memTotal,
      server: this.#machine.rss(),
      holder: this.deps.holder(),
      sessions: sessions.bytes,
      sessionCount: sessions.count,
    };

    for (const key of this.deps.events.pages()) {
      this.deps.events.notify(key, LOAD, { load: this.#last });
    }
  }
}
