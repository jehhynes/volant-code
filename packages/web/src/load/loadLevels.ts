// The load meter's rules (docs/product.md § Load meter): what each environment's readings say, Busy or High, and which environment is the busiest.
import type { LoadSample } from '@volant/shared/routes/pageEvents';

/** A machine's CPU or RAM as the meter judges it. */
export type Level = 'normal' | 'busy' | 'high';

/** Busy from 75%, High from 90%; a level clears only 5 points below its threshold, so a machine near one does not flash. */
export const BUSY = 75;
export const HIGH = 90;
const CLEAR = 5;

/** The readings kept per environment, every 5 s: 5 minutes, for the card's sparkline. */
export const KEPT = 60;
/** The readings CPU is judged on: 15 s. */
const CPU_WINDOW = 3;

const RANK: Readonly<Record<Level, number>> = { normal: 0, busy: 1, high: 2 };

/** The worse of two levels. */
export const worse = (a: Level, b: Level): Level => (RANK[a] >= RANK[b] ? a : b);

/** The level of `value`, a percentage, after `before`: a level held stays until `value` drops 5 points below its threshold. */
export function levelOf(before: Level, value: number): Level {
  if (value >= HIGH || (before === 'high' && value >= HIGH - CLEAR)) return 'high';
  if (value >= BUSY || (before !== 'normal' && value >= BUSY - CLEAR)) return 'busy';
  return 'normal';
}

/** One environment's readings, the last `KEPT`, and the levels they set. */
export interface EnvironmentLoad {
  readonly samples: ReadonlyArray<Readonly<LoadSample>>;
  readonly cpu: Level;
  readonly ram: Level;
}

/** CPU in use as the meter shows and judges it: the average of the last 15 s. */
export function cpuOf({ samples }: Pick<EnvironmentLoad, 'samples'>): number {
  const recent = samples.slice(-CPU_WINDOW);

  return recent.reduce((sum, one) => sum + one.cpu, 0) / Math.max(1, recent.length);
}

/** RAM in use at the latest reading, as a percentage. */
export function ramOf({ samples }: Pick<EnvironmentLoad, 'samples'>): number {
  const last = samples.at(-1);

  return last === undefined || last.memTotal <= 0 ? 0 : (last.memUsed / last.memTotal) * 100;
}

/** `before` with `sample` added: the last `KEPT` readings and the levels they set. */
export function withSample(before: EnvironmentLoad | null, sample: Readonly<LoadSample>): EnvironmentLoad {
  const samples = [...(before?.samples ?? []), sample].slice(-KEPT);

  return { samples, cpu: levelOf(before?.cpu ?? 'normal', cpuOf({ samples })), ram: levelOf(before?.ram ?? 'normal', ramOf({ samples })) };
}

/** An environment's level: the worse of its CPU's and its RAM's. */
export const loadLevel = (load: EnvironmentLoad): Level => worse(load.cpu, load.ram);

/**
 * The busiest of `rows` with readings: the worst level, then the highest of its CPU and RAM, then the first in order; null while none has a
 * reading.
 */
export function busiest<T extends { readonly load: EnvironmentLoad | null }>(rows: readonly T[]): (T & { readonly load: EnvironmentLoad }) | null {
  let best: (T & { readonly load: EnvironmentLoad }) | null = null;
  const peak = (load: EnvironmentLoad): number => Math.max(cpuOf(load), ramOf(load));

  for (const row of rows) {
    if (row.load === null || row.load.samples.length === 0) continue;

    const rank = RANK[loadLevel(row.load)];
    const bestRank = best === null ? -1 : RANK[loadLevel(best.load)];

    if (best === null || rank > bestRank || (rank === bestRank && peak(row.load) > peak(best.load))) {
      best = row as T & { readonly load: EnvironmentLoad };
    }
  }

  return best;
}
