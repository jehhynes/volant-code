// The load meter's server module (docs/product.md § Load meter): while one or more pages have a stream open, every `LOAD_MS` the CPU in use
// since the last reading, the RAM in use and Volant Code's own memory, sent to every page as the plugin's event; a page that opens gets the last
// one at once. Nothing runs while no page is open, and nothing is kept.
import { cpus, totalmem } from 'node:os';
import type { PluginModule, PluginPorts } from '@volant/core';
import { memoryReader } from './memory.js';
import type { LoadSample } from './sample.js';

/** How often the machine is read while a page is open. */
export const LOAD_MS = 5_000;

/** Each core's times since boot, as `os.cpus()` gives them, in milliseconds. */
type CoreTimes = ReadonlyArray<{ times: { user: number; nice: number; sys: number; idle: number; irq: number } }>;

/** The machine; Node's readings and the server's own resident memory by default. */
export interface Machine {
  cpus(): CoreTimes;
  totalmem(): number;
  freemem(): number;
  rss(): number;
}

const NODE_MACHINE: Machine = { cpus, totalmem, freemem: memoryReader(), rss: () => process.memoryUsage.rss() };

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

export class LoadSampler {
  #timer: ReturnType<typeof setInterval> | null = null;
  #before: { busy: number; total: number } | null = null;
  #last: LoadSample | null = null;

  constructor(
    private readonly ports: Pick<PluginPorts, 'pages' | 'usage'>,
    private readonly machine: Machine = NODE_MACHINE,
  ) {
    ports.pages.opened((_key, send) => {
      if (this.#last !== null) send(this.#last);
      this.#start();
    });
    ports.pages.closed(() => {
      if (ports.pages.pages().length === 0) this.stop();
    });
    // Turned on while a page is open: that page hears from it without reconnecting.
    if (ports.pages.pages().length > 0) this.#start();
  }

  /** Stops reading, as the last page closes or the instance stops. */
  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);

    this.#timer = null;
    this.#before = null;
    this.#last = null;
  }

  #start(): void {
    if (this.#timer === null) {
      this.#before = totals(this.machine.cpus());
      this.#timer = setInterval(() => this.#sample(), LOAD_MS);
      this.#timer.unref?.();
    }
  }

  #sample(): void {
    const now = totals(this.machine.cpus());
    const before = this.#before ?? now;
    const total = now.total - before.total;
    const memTotal = this.machine.totalmem();
    const sessions = this.ports.usage.sessions();

    this.#before = now;
    this.#last = {
      cpu: total > 0 ? Math.min(100, Math.max(0, ((now.busy - before.busy) / total) * 100)) : 0,
      memUsed: memTotal - this.machine.freemem(),
      memTotal,
      server: this.machine.rss(),
      holder: this.ports.usage.holder(),
      sessions: sessions.bytes,
      sessionCount: sessions.count,
    };

    for (const key of this.ports.pages.pages()) this.ports.pages.send(key, this.#last);
  }
}

const loadMeter: PluginModule = {
  create: (_settings, ports) => {
    const sampler = new LoadSampler(ports);

    return { stop: () => sampler.stop() };
  },
};

export default loadMeter;
