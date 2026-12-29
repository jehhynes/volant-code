import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import type { EnvironmentChoice } from '../../../../packages/web/src/connection/dialogEnvironment.js';
import type { PluginSlice, PluginState } from '../../../../packages/web/src/plugins/pluginPages.js';
import { loadMeter } from '../loadMeter.js';
import type { Kept } from '../loadMeter.js';
import type { LoadSample } from '../sample.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const choice = (name: string, icon: EnvironmentChoice['icon'], more: Partial<EnvironmentChoice> = {}): EnvironmentChoice => ({ address: `https://${name}.example.ts.net`, name, icon, local: false, reached: true, ...more });
/** The page's own environment on a loopback address, which names itself "This computer". */
const ATLAS: EnvironmentChoice = { address: 'http://127.0.0.1:47700', name: 'This computer', icon: 'monitor', local: true, reached: true };
const CI = choice('ci-runner', 'linux');
const FORGE = choice('forge', 'server');
const HEARTH = choice('hearth', 'house', { reached: false });
const KESTREL = choice('kestrel', 'laptop');
const NIMBUS = choice('nimbus', 'cloud');
const ORBIT = choice('orbit', 'apple');

/** A reading at `cpu`% CPU and `ram`% of 16 GB, with Volant Code using 300 MB, 140 MB and 2 GB over 3 sessions. */
const reading = (cpu: number, ram: number): LoadSample => ({ cpu, memUsed: (ram / 100) * 16 * GB, memTotal: 16 * GB, server: 300 * MB, holder: 140 * MB, sessions: 2 * GB, sessionCount: 3 });

/** A plugin's kept value, as `host.slice` gives it. */
function sliceOf<T>(initial: T): PluginSlice<T> {
  let value = initial;
  const listeners = new Set<(next: T, before: T) => void>();

  return {
    get: () => value,
    set: (next) => {
      const before = value;

      value = next;
      for (const listener of listeners) listener(next, before);
    },
    subscribe: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
  };
}

/**
 * The meter over `choices`, each running the load meter unless `states` says otherwise and each past its first `hello`, drawn with Server's line
 * for `line`; with `strip`, in an icon strip's bottom group after a button.
 */
function setup(choices: readonly EnvironmentChoice[], states: Record<string, PluginState> = {}, line = choices[0]!.address, strip?: HTMLElement) {
  const opened: string[] = [];
  const offline = new Set(choices.filter((one) => !one.reached).map((one) => one.address));
  const meter = loadMeter(sliceOf<ReadonlyMap<string, Kept>>(new Map()), { choices: () => choices, state: (address) => states[address] ?? 'on', connected: (address) => !offline.has(address), openServer: (address) => void opened.push(address) });
  const host = document.createElement('div');

  if (strip === undefined) document.body.replaceChildren(host);
  else {
    const bottom = document.createElement('div');

    bottom.className = 'icon-strip-bottom';
    bottom.append(host);
    strip.replaceChildren(document.createElement('button'), bottom);
    document.body.replaceChildren(strip);
  }
  act(() =>
    render(
      <>
        <meter.Meter />
        <meter.Line address={line} />
      </>,
      host,
    ),
  );

  const feed = (environment: EnvironmentChoice, ...readings: Array<readonly [number, number]>) => act(() => readings.forEach(([cpu, ram]) => meter.reading(environment.address, reading(cpu, ram))));
  const dials = () => [...host.querySelectorAll<HTMLButtonElement>('[data-action="load-meter"]')];
  const button = () => dials()[0]!;
  /** Each dial's environment, level and icon's class and name; null for no icon. */
  const shown = () => dials().map((one) => [one.dataset['value'], one.dataset['level'], one.querySelector('.load-machine')?.className ?? null, one.querySelector('.machine-icon')?.getAttribute('data-icon') ?? null]);
  const open = (at = 0) => {
    act(() => dials()[at]!.click());
    return [...host.querySelectorAll<HTMLButtonElement>('.load-card .load-row')];
  };

  act(() => choices.forEach((one) => meter.hello(one.address, { key: 'k0', host: one === ATLAS ? 'atlas' : null })));
  return { meter, host, opened, feed, dials, button, shown, open, offline };
}

describe('the load meter', () => {
  it('shows one environment gray in one dial, its needle at CPU and its rim at RAM, never its icon, named by its host name', () => {
    const { feed, button, shown, host } = setup([ATLAS]);

    // Before a reading only the track shows.
    expect(host.querySelector('.load-dial-needle')).toBeNull();

    feed(ATLAS, [20, 50]);

    expect([host.querySelector<SVGElement>('.load-dial-needle')!.dataset['value'], host.querySelector<SVGElement>('.load-dial-rim')!.dataset['value']]).toEqual(['20', '50']);
    expect(shown()).toEqual([[ATLAS.address, 'normal', null, null]]);
    expect([button().dataset['tip'], button().getAttribute('aria-label')]).toEqual(['atlas: CPU 20% · RAM 50%', 'Load: atlas']);

    // Busy, the dial's rim says so; its icon would only repeat the one environment.
    feed(ATLAS, [20, 80]);
    expect(shown()).toEqual([[ATLAS.address, 'busy', null, null]]);
  });

  it('shows five of seven, the last standing for the rest as their busiest, each with its icon and its own tooltip, and the card naming each', () => {
    const { feed, dials, shown, open, opened } = setup([ATLAS, CI, FORGE, HEARTH, KESTREL, NIMBUS, ORBIT], { [ORBIT.address]: 'older' });

    feed(ATLAS, [18, 52]);
    feed(CI, [12, 92]);
    feed(FORGE, [78, 60], [80, 60], [79, 60]);
    feed(KESTREL, [95, 40], [96, 40], [94, 40]);
    feed(NIMBUS, [30, 40]);

    // The icons are muted while normal; hearth, not reached, shows its empty track; kestrel is the busiest of the last three.
    expect(shown()).toEqual([
      [ATLAS.address, 'normal', 'load-machine normal', 'monitor'],
      [CI.address, 'high', 'load-machine high', 'linux'],
      [FORGE.address, 'busy', 'load-machine busy', 'server'],
      [HEARTH.address, 'normal', 'load-machine normal', 'house'],
      [KESTREL.address, 'high', 'load-machine high', 'laptop'],
    ]);
    expect(dials()[3]!.querySelector('.load-dial-needle')).toBeNull();
    expect(dials().map((one) => one.dataset['tip']!.split('\n'))).toEqual([
      ['atlas: CPU 18% · RAM 52%'],
      ['ci-runner: High · CPU 12% · RAM 92%'],
      ['forge: Busy · CPU 79% · RAM 60%'],
      ['hearth: Not reached'],
      ['kestrel: High · CPU 95% · RAM 40%', 'nimbus: CPU 30% · RAM 40%', 'orbit: Load not reported (older Volant Code)'],
    ]);

    // Any dial opens the card, which only that dial shows as pressed.
    const rows = open(2);

    expect(dials().map((one) => one.classList.contains('active'))).toEqual([false, false, true, false, false]);
    expect(rows.map((row) => [row.querySelector('.load-row-name')?.textContent, row.disabled, row.querySelector('.load-row-why')?.textContent ?? null])).toEqual([
      ['atlas', false, null],
      ['ci-runner', false, null],
      ['forge', false, null],
      ['hearth', true, 'Not reached'],
      ['kestrel', false, null],
      ['nimbus', false, null],
      ['orbit', false, 'Load not reported: orbit runs an older Volant Code. Update Volant Code on orbit.'],
    ]);
    // This computer is marked; kestrel's measures say its values, its CPU in the error color, and Volant Code's own memory.
    expect(rows[0]!.querySelector('.load-row-this')?.textContent).toBe('This computer');
    expect([...rows[4]!.querySelectorAll('.load-value')].map((one) => [one.className, one.textContent])).toEqual([
      ['load-value high', '95%'],
      ['load-value normal load-ram-long', '6.4 of 16 GB'],
      // RAM's percentage alone, which only Server's narrow load line shows (load.css).
      ['load-value normal load-ram-short', '40%'],
    ]);
    expect(rows[4]!.querySelector('.load-own')?.textContent).toBe('Volant Code 2.4 GB, 3 sessions');

    act(() => rows[2]!.click());
    expect([opened, open(4).length > 0]).toEqual([[FORGE.address], true]);
  });

  it('shows as many dials as the strip has free height for, the same on each draw, the busiest alone once it has none, and closes the card as it changes', () => {
    const strip = document.createElement('div');
    let height = 1000;
    const drawn = () => strip.querySelectorAll('.load-meter').length;
    const DIAL = 44.4;
    const GAP = 4.4;
    const dialsHeight = () => drawn() * (DIAL + GAP) - GAP;

    strip.className = 'icon-strip';
    // The strip's layout, in fractional pixels: the button above is 100 px, each dial 44.4 px after a 4.4 px gap, and the bottom group's other
    // buttons 150 px.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const size = this === strip ? height : this.classList.contains('icon-strip-bottom') ? dialsHeight() + 150 : this.classList.contains('load-dials') ? dialsHeight() : this.classList.contains('load-meter') ? DIAL : 100;

      return { top: 0, bottom: size, height: size } as DOMRect;
    });

    const { feed, shown, dials, open, host } = setup([ATLAS, CI, FORGE, KESTREL, NIMBUS, ORBIT], {}, ATLAS.address, strip);

    host.querySelector<HTMLElement>('.load-dials')!.style.rowGap = `${GAP}px`;
    feed(KESTREL, [95, 40], [95, 40], [95, 40]);
    expect(shown().map(([address]) => address)).toEqual([ATLAS.address, CI.address, FORGE.address, KESTREL.address, NIMBUS.address]);

    // Exactly room for three: the third stands for the rest, kestrel the busiest of them, on every draw. The card open on the fifth closes.
    expect(open(4).length).toBe(6);
    height = 250 + 3 * (DIAL + GAP) - GAP;
    feed(NIMBUS, [20, 30]);
    feed(NIMBUS, [20, 30]);
    expect([shown().map(([address]) => address), host.querySelector('.load-card'), dials().map((one) => one.getAttribute('aria-expanded'))]).toEqual([[ATLAS.address, CI.address, KESTREL.address], null, ['false', 'false', 'false']]);

    // No room: the busiest of all, as the only dial.
    height = 200;
    feed(NIMBUS, [20, 30]);
    expect(shown()).toEqual([[KESTREL.address, 'high', 'load-machine high', 'laptop']]);

    vi.restoreAllMocks();
  });

  it('shows a Busy one in amber, and goes back to gray once it clears 5 points below its threshold', () => {
    const { feed, shown } = setup([ATLAS, FORGE]);

    feed(ATLAS, [10, 20]);
    feed(FORGE, [10, 78]);
    expect(shown()[1]).toEqual([FORGE.address, 'busy', 'load-machine busy', 'server']);

    feed(FORGE, [10, 72]);
    expect(shown()[1]![1]).toBe('busy');

    feed(FORGE, [10, 69]);
    expect(shown()[1]).toEqual([FORGE.address, 'normal', 'load-machine normal', 'server']);
  });

  it('shows an empty track for one not reached, on an older build or not yet read, and why in its tooltip and the card', () => {
    const waiting = choice('nimbus', 'cloud');
    const { dials, host, open } = setup([ATLAS, HEARTH, ORBIT, waiting], { [ORBIT.address]: 'older' });

    expect([dials().map((one) => one.dataset['level']), host.querySelector('.load-dial-needle')]).toEqual([['normal', 'normal', 'normal', 'normal'], null]);
    expect(dials().map((one) => one.dataset['tip'])).toEqual(['atlas: No reading yet', 'hearth: Not reached', 'orbit: Load not reported (older Volant Code)', 'nimbus: No reading yet']);
    expect(open().map((row) => row.dataset['state'])).toEqual(['waiting', 'off', 'older', 'waiting']);
  });

  it('drops the readings of an environment the page no longer reaches, its own included, and those from before a new stream', () => {
    const { meter, feed, button, offline, open } = setup([ATLAS, NIMBUS]);

    act(() => meter.hello(ATLAS.address, { key: 'k1', host: null }));
    feed(ATLAS, [95, 40], [95, 40], [95, 40]);
    feed(NIMBUS, [20, 30]);
    expect(button().dataset['level']).toBe('high');

    // Its stream lost: Not reached, with an empty track.
    act(() => void offline.add(ATLAS.address));
    act(() => meter.reading(NIMBUS.address, reading(20, 30)));
    expect([button().dataset['level'], button().querySelector('.load-dial-needle'), button().dataset['tip']]).toEqual(['normal', null, 'atlas: Not reached']);

    // Back on a new stream: no reading until one comes, which alone sets the level.
    act(() => void offline.delete(ATLAS.address));
    act(() => meter.hello(ATLAS.address, { key: 'k2', host: null }));
    expect(open()[0]!.dataset['state']).toBe('waiting');
    feed(ATLAS, [10, 40]);
    expect([button().dataset['level'], button().dataset['tip']]).toEqual(['normal', 'atlas: CPU 10% · RAM 40%']);

    // A `hello` on the same stream, as a change of the work item shown sends, keeps the readings.
    act(() => meter.hello(ATLAS.address, { key: 'k2', host: null }));
    expect(button().dataset['tip']).toBe('atlas: CPU 10% · RAM 40%');
  });

  it('says where the load meter is off, has a problem or is not run, in the tooltip, the card and the picker note', () => {
    const { meter, dials, open } = setup([ATLAS, FORGE, KESTREL, NIMBUS], { [FORGE.address]: 'off', [KESTREL.address]: 'problem', [NIMBUS.address]: 'absent' });

    expect(dials().map((one) => one.dataset['tip'])).toEqual(['atlas: No reading yet', 'forge: Load meter is off', 'kestrel: Load meter has a problem', 'nimbus: Load not reported']);
    expect(open().map((row) => [row.dataset['state'], row.querySelector('.load-row-why')?.textContent])).toEqual([
      ['waiting', 'No reading yet.'],
      ['unavailable', 'Load meter is off on forge.'],
      ['unavailable', 'Load meter has a problem on kestrel. See Settings › Plugins on kestrel.'],
      ['unavailable', 'Load not reported: nimbus does not run the load meter.'],
    ]);

    const drawn = document.createElement('div');

    render(meter.note(FORGE.address) ?? null, drawn);
    expect(drawn.innerHTML).toBe('<span class="load-note normal">Load meter is off</span>');
  });

  it("gives Server's line Volant Code's parts, and its picker a note in the level's color", () => {
    const { meter, feed, host } = setup([ATLAS, KESTREL, ORBIT], { [ORBIT.address]: 'older' });

    feed(ATLAS, [20, 50]);
    feed(KESTREL, [95, 40], [95, 40], [95, 40]);

    expect(host.querySelector('.load-line .load-own')?.textContent).toBe('Volant Code 2.4 GB: server 300 MB, terminal host 140 MB, 3 sessions 2.0 GB');

    const note = (address: string) => {
      const drawn = document.createElement('div');

      render(meter.note(address) ?? null, drawn);
      return drawn.innerHTML;
    };

    expect([note(ATLAS.address), note(KESTREL.address), note(ORBIT.address)]).toEqual([
      '<span class="load-note normal">CPU 20% · RAM 50%</span>',
      '<span class="load-note high">High · CPU 95% · RAM 40%</span>',
      '<span class="load-note normal">Load not reported</span>',
    ]);
  });
});
