import { describe, expect, it } from 'vitest';
import type { LoadSample } from '@volant/shared/routes/pageEvents';
import { busiest, cpuOf, KEPT, levelOf, ramOf, withSample } from '../loadLevels.js';
import type { EnvironmentLoad } from '../loadLevels.js';

/** A reading at `cpu`% CPU and `ram`% of 100 bytes of RAM. */
const sample = (cpu: number, ram: number): LoadSample => ({ cpu, memUsed: ram, memTotal: 100, server: 1, holder: 1, sessions: 1, sessionCount: 1 });
/** The load after `readings`, each `[cpu, ram]`, in turn. */
const after = (readings: ReadonlyArray<readonly [number, number]>): EnvironmentLoad => readings.reduce<EnvironmentLoad | null>((load, [cpu, ram]) => withSample(load, sample(cpu, ram)), null)!;

describe('levelOf', () => {
  it('is Busy from 75% and High from 90%', () => {
    expect([74.9, 75, 89.9, 90, 100].map((value) => levelOf('normal', value))).toEqual(['normal', 'busy', 'busy', 'high', 'high']);
  });

  it('keeps a level until the value is 5 points below its threshold', () => {
    expect([86, 85, 84.9].map((value) => levelOf('high', value))).toEqual(['high', 'high', 'busy']);
    expect([71, 70, 69.9].map((value) => levelOf('busy', value))).toEqual(['busy', 'busy', 'normal']);
    // High clears to Busy, or straight to normal below Busy's own clearing point.
    expect([72, 60].map((value) => levelOf('high', value))).toEqual(['busy', 'normal']);
    // A level not held is not kept: 86 from normal is only Busy.
    expect(levelOf('normal', 86)).toBe('busy');
  });
});

describe('an environment\'s readings', () => {
  it('judges CPU on the average of the last three readings (15 s), so one spike does not set a level', () => {
    const spike = after([[10, 0], [10, 0], [100, 0]]);

    expect([cpuOf(spike), spike.cpu]).toEqual([40, 'normal']);

    const held = after([[95, 0], [95, 0], [92, 0], [80, 0]]);

    expect([Math.round(cpuOf(held)), held.cpu]).toEqual([89, 'high']);
  });

  it('judges RAM on the latest reading alone, with the same clearing point', () => {
    const rising = after([[0, 10], [0, 92]]);

    expect([ramOf(rising), rising.ram]).toEqual([92, 'high']);
    expect(withSample(rising, sample(0, 86)).ram).toBe('high');
    expect(withSample(withSample(rising, sample(0, 86)), sample(0, 84)).ram).toBe('busy');
  });

  it(`keeps the last ${KEPT} readings`, () => {
    const load = after(Array.from({ length: KEPT + 5 }, (_, index) => [index, 0] as const));

    expect([load.samples.length, load.samples[0]!.cpu, load.samples.at(-1)!.cpu]).toEqual([KEPT, 5, KEPT + 4]);
  });
});

describe('busiest', () => {
  const row = (name: string, load: EnvironmentLoad | null) => ({ name, load });

  it('takes the worst level first, then the highest of CPU and RAM, then the first in order, and skips those with no readings', () => {
    const quiet = row('atlas', after([[20, 50]]));
    const ramBusy = row('forge', after([[10, 80]]));
    const cpuHigh = row('kestrel', after([[95, 20], [95, 20], [95, 20]]));
    const none = row('orbit', null);

    expect(busiest([quiet, none, ramBusy, cpuHigh])?.name).toBe('kestrel');
    expect(busiest([quiet, ramBusy])?.name).toBe('forge');
    // Both normal: the higher peak, 60% RAM over 40% CPU.
    expect(busiest([row('a', after([[40, 30]])), row('b', after([[5, 60]]))])?.name).toBe('b');
    // A tie goes to the first.
    expect(busiest([row('a', after([[50, 0]])), row('b', after([[50, 0]]))])?.name).toBe('a');
    expect(busiest([none])).toBeNull();
  });

  it('keeps a held High over a higher reading that is only Busy, so the badge does not move while values wobble', () => {
    // kestrel's RAM came down from 95% to 87%: still High until 85%; forge reads 89%, which is only Busy.
    const kestrel = row('kestrel', after([[0, 95], [0, 87]]));
    const forge = row('forge', after([[0, 89]]));

    expect(busiest([forge, kestrel])?.name).toBe('kestrel');
  });
});
