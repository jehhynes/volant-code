import { executableDirOnPath } from '@volant/core/exec';
import type { Exec, Launch } from '@volant/domain/contract/harness';
import type { LimitReading } from '@volant/domain/model';
import type { UsageWindow } from '@volant/shared/routes/sessionRoutes';

/** How long `agy usage` may take: it asks Google. */
const USAGE_MS = 30_000;
/** How long a read of `agy usage` serves before it is read again. */
export const USAGE_FRESH_MS = 60_000;

/** One limit of a model group as `agy usage --json` gives it (AG31): its window, the share left, and when it refreshes. */
export interface UsageBucket {
  /** The group's name, such as "Gemini Models". */
  group: string;
  /** The group's description, which names its models. */
  models: string;
  /** `5h` or `weekly`. */
  window: string;
  remaining: number;
  resetsAt: number | null;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The buckets of `agy usage --json`'s output, `command.data.groups[].buckets[]`; null for output of another shape. */
export function parseUsage(stdout: string): UsageBucket[] | null {
  let json: unknown;

  try {
    json = JSON.parse(stdout);
  } catch {
    return null;
  }

  const groups = (json as { command?: { data?: { groups?: unknown } } } | null)?.command?.data?.groups;

  if (!Array.isArray(groups)) return null;

  return groups.flatMap((group: { name?: unknown; description?: unknown; buckets?: unknown }) =>
    (Array.isArray(group?.buckets) ? group.buckets : []).flatMap((bucket: { window?: unknown; remaining_fraction?: unknown; reset_time?: unknown }) => {
      const reset = Date.parse(text(bucket?.reset_time));

      return typeof bucket?.remaining_fraction !== 'number' ? [] : [{ group: text(group.name), models: text(group.description), window: text(bucket.window), remaining: bucket.remaining_fraction, resetsAt: Number.isNaN(reset) ? null : reset }];
    }),
  );
}

/** A window's length in minutes: `5h` is 300, `weekly` 10,080; null for another name. */
function minutesOf(window: string): number | null {
  if (window === 'weekly') return 10_080;

  const match = /^(\d+)([hd])$/.exec(window);

  return match === null ? null : Number(match[1]) * (match[2] === 'h' ? 60 : 1_440);
}

/** The plan usage windows: the model's group's first and unnamed, then each other group's named by it, each group's shortest first. */
export function usageWindows(buckets: readonly UsageBucket[], label: string | null): UsageWindow[] {
  const mine = (one: UsageBucket) => label !== null && one.models.includes(label);

  return [...buckets]
    .sort((a, b) => Number(mine(b)) - Number(mine(a)) || (minutesOf(a.window) ?? Infinity) - (minutesOf(b.window) ?? Infinity))
    .map((one) => ({ minutes: minutesOf(one.window), limit: mine(one) ? null : one.group, usedPercent: Math.round((1 - one.remaining) * 1000) / 10, resetsAt: one.resetsAt }));
}

/**
 * The usage limit a turn ended at: a used-up limit of the model's group, the one that refreshes last, since the turn waits for every used-up
 * one. Null when none is used up, or for a model the latest list does not name, whose group is not known.
 */
export function usageLimit(buckets: readonly UsageBucket[], label: string | null): LimitReading | null {
  const spent = label === null ? undefined : buckets.filter((one) => one.models.includes(label) && one.remaining <= 0).sort((a, b) => (b.resetsAt ?? Infinity) - (a.resetsAt ?? Infinity))[0];

  return spent === undefined ? null : { kind: 'usage', window: spent.window, resetsAt: spent.resetsAt, exact: spent.resetsAt !== null, cli: false, message: `${spent.group}: ${spent.window} limit used up` };
}

/** How a turn's error names a throttle rather than a used-up limit: Gemini's 429 `RESOURCE_EXHAUSTED`, or a rate limit or quota. */
const THROTTLE = /RESOURCE_EXHAUSTED|\b429\b|rate.?limit|quota/i;

/** The limit a turn ended at: a used-up limit `agy usage` shows, else a throttle its error names; null for neither. */
export function turnLimit(buckets: readonly UsageBucket[], label: string | null, ended: { state: string; detail: string | null }): LimitReading | null {
  const usage = usageLimit(buckets, label);

  if (usage !== null) return usage;

  return ended.state === 'failed' && ended.detail !== null && THROTTLE.test(ended.detail) ? { kind: 'throttle', window: null, resetsAt: null, exact: false, cli: false, message: ended.detail } : null;
}

/**
 * Reads `agy usage --json`, at most once per `USAGE_FRESH_MS`; the last read stays while a new one fails. `notBefore` asks for a read made at
 * or after that time, as a turn end's limit needs, and gets the failure rather than an older read.
 */
export class AgyUsage {
  #last: { at: number; buckets: UsageBucket[] } | null = null;
  #reading: Promise<UsageBucket[] | { error: string }> | null = null;

  constructor(private readonly deps: { exec: Exec; launch(): Launch; now(): number }) {}

  async read(notBefore = 0): Promise<UsageBucket[] | { error: string }> {
    if (this.#last !== null && this.deps.now() - this.#last.at < USAGE_FRESH_MS && this.#last.at >= notBefore) return this.#last.buckets;

    this.#reading ??= this.#read().finally(() => {
      this.#reading = null;
    });

    const read = await this.#reading;

    return 'error' in read || this.#last === null || this.#last.at >= notBefore ? read : { error: 'agy usage did not answer since the turn ended.' };
  }

  async #read(): Promise<UsageBucket[] | { error: string }> {
    // When it was asked, so a read asked before a turn ended never counts as one made since.
    const asked = this.deps.now();
    const launch = this.deps.launch();
    const result = await this.deps.exec(launch.file, [...launch.args, 'usage', '--json'], { timeoutMs: USAGE_MS, env: executableDirOnPath(launch.program) }).catch((error: Error) => ({ code: null, stdout: '', stderr: error.message }));
    const buckets = result.code === 0 ? parseUsage(result.stdout) : null;

    if (buckets === null) return this.#last?.buckets ?? { error: `agy usage did not answer${result.code === 0 ? ' in a known form' : ` (exit code ${String(result.code)})`}.` };

    this.#last = { at: asked, buckets };

    return buckets;
  }
}
