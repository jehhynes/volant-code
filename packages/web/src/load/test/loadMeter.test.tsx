import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it } from 'vitest';
import { decodePageEvent } from '@volant/shared/routes/pageEvents';
import type { LoadSample, PageEvent } from '@volant/shared/routes/pageEvents';
import type { EnvironmentChoice } from '../../connection/dialogEnvironment.js';
import { Store } from '../../shell/store.js';
import { loadMeter } from '../loadMeter.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const choice = (name: string, icon: EnvironmentChoice['icon'], more: Partial<EnvironmentChoice> = {}): EnvironmentChoice => ({ address: `https://${name}.example.ts.net`, name, icon, local: false, reached: true, ...more });
/** The page's own environment on a loopback address, which names itself "This computer". */
const ATLAS: EnvironmentChoice = { address: 'http://127.0.0.1:47700', name: 'This computer', icon: 'monitor', local: true, reached: true };
const CI = choice('ci-runner', 'vm');
const FORGE = choice('forge', 'server');
const HEARTH = choice('hearth', 'house', { reached: false });
const KESTREL = choice('kestrel', 'laptop');
const NIMBUS = choice('nimbus', 'cloud');
const ORBIT = choice('orbit', 'vm');

/** A reading at `cpu`% CPU and `ram`% of 16 GB, with Volant Code using 300 MB, 140 MB and 2 GB over 3 sessions. */
const reading = (cpu: number, ram: number): LoadSample => ({ cpu, memUsed: (ram / 100) * 16 * GB, memTotal: 16 * GB, server: 300 * MB, holder: 140 * MB, sessions: 2 * GB, sessionCount: 3 });

/** An event of an environment's stream, decoded as the page decodes it. */
function event(type: 'hello' | 'load', payload: object): PageEvent {
  const decoded = decodePageEvent(type, JSON.stringify({ v: 1, seq: 1, type, at: 0, ...payload }));

  if (decoded === null || 'error' in decoded) throw new Error(`Undecodable ${type}`);
  return decoded.value;
}

/** The meter over `choices`, each with the `load` capability unless `capabilities` names its own, drawn with Server's line for `line`. */
function setup(choices: readonly EnvironmentChoice[], capabilities: Record<string, string[]> = {}, line = choices[0]!.address) {
  const store = new Store();
  const opened: string[] = [];
  const offline = new Set(choices.filter((one) => !one.reached).map((one) => one.address));
  const meter = loadMeter(store, { choices: () => choices, capabilities: (address) => capabilities[address] ?? ['notice', 'load'], connected: (address) => !offline.has(address), openServer: (address) => void opened.push(address) });
  const host = document.createElement('div');

  document.body.replaceChildren(host);
  act(() =>
    render(
      <>
        <meter.Meter />
        <meter.Line address={line} />
      </>,
      host,
    ),
  );

  const feed = (environment: EnvironmentChoice, ...readings: Array<readonly [number, number]>) => act(() => readings.forEach(([cpu, ram]) => meter.apply(environment, event('load', { load: reading(cpu, ram) }))));
  const button = () => host.querySelector<HTMLButtonElement>('[data-action="load-meter"]')!;
  const badge = () => host.querySelector<HTMLElement>('.load-badge');
  const open = () => {
    act(() => button().click());
    return [...host.querySelectorAll<HTMLButtonElement>('.load-card .load-row')];
  };

  act(() => meter.apply(ATLAS, event('hello', { host: 'atlas' })));
  return { meter, host, opened, feed, button, badge, open, offline };
}

describe('the load meter', () => {
  it('shows one environment grey, its needle at CPU and its rim at RAM, with no badge, named by its host name', () => {
    const { feed, button, badge, host } = setup([ATLAS]);

    // Before a reading only the track shows.
    expect(host.querySelector('.load-dial-needle')).toBeNull();

    feed(ATLAS, [20, 50]);

    expect([button().dataset['level'], host.querySelector<SVGElement>('.load-dial-needle')!.dataset['value'], host.querySelector<SVGElement>('.load-dial-rim')!.dataset['value'], badge()]).toEqual(['normal', '20', '50', null]);
    expect(button().dataset['tip']).toBe('Load\natlas: CPU 20% · RAM 50%');
  });

  it('shows the busiest of seven: a High one in a filled red badge with its icon, the tooltip listing every level, and the card naming each', () => {
    const { feed, button, badge, open, opened } = setup([ATLAS, CI, FORGE, HEARTH, KESTREL, NIMBUS, ORBIT], { [ORBIT.address]: ['notice'] });

    feed(ATLAS, [18, 52]);
    feed(CI, [12, 92]);
    feed(FORGE, [78, 60], [80, 60], [79, 60]);
    feed(KESTREL, [95, 40], [96, 40], [94, 40]);
    feed(NIMBUS, [30, 40]);

    // kestrel's CPU (95%) is High, as ci-runner's RAM (92%) is; kestrel's peak is the higher.
    expect([button().dataset['level'], badge()?.className, badge()?.dataset['value'], badge()?.querySelector('.machine-icon')?.getAttribute('data-icon')]).toEqual(['high', 'load-badge high', KESTREL.address, 'laptop']);
    expect(button().dataset['tip']!.split('\n')).toEqual([
      'Load',
      'atlas: CPU 18% · RAM 52%',
      'ci-runner: High · CPU 12% · RAM 92%',
      'forge: Busy · CPU 79% · RAM 60%',
      'hearth: Not reached',
      'kestrel: High · CPU 95% · RAM 40%',
      'nimbus: CPU 30% · RAM 40%',
      'orbit: Load not reported (older Volant Code)',
    ]);

    const rows = open();

    expect(button().classList.contains('active')).toBe(true);
    expect(rows.map((row) => [row.querySelector('.load-row-name')?.textContent, row.querySelector('.load-level')?.textContent ?? null, row.classList.contains('busiest'), row.disabled, row.querySelector('.load-row-why')?.textContent ?? null])).toEqual([
      ['atlas', null, false, false, null],
      ['ci-runner', 'High', false, false, null],
      ['forge', 'Busy', false, false, null],
      ['hearth', null, false, true, 'Not reached'],
      ['kestrel', 'High', true, false, null],
      ['nimbus', null, false, false, null],
      ['orbit', null, false, false, 'Load not reported: orbit runs an older Volant Code. Update Volant Code on orbit.'],
    ]);
    // This computer is marked; kestrel's measures say its values, its CPU in the error colour, and Volant Code's own memory.
    expect(rows[0]!.querySelector('.load-row-this')?.textContent).toBe('This computer');
    expect([...rows[4]!.querySelectorAll('.load-value')].map((one) => [one.className, one.textContent])).toEqual([
      ['load-value high', '95%'],
      ['load-value normal', '6.4 of 16 GB'],
    ]);
    expect(rows[4]!.querySelector('.load-own')?.textContent).toBe('Volant Code 2.4 GB, 3 sessions');

    act(() => rows[2]!.click());
    expect([opened, open().length > 0]).toEqual([[FORGE.address], true]);
  });

  it('shows a Busy one in an outlined amber badge, and goes back to grey once every one clears 5 points below its threshold', () => {
    const { feed, button, badge } = setup([ATLAS, FORGE]);

    feed(ATLAS, [10, 20]);
    feed(FORGE, [10, 78]);
    expect([button().dataset['level'], badge()?.className, badge()?.dataset['value']]).toEqual(['busy', 'load-badge busy', FORGE.address]);

    feed(FORGE, [10, 72]);
    expect(badge()?.className).toBe('load-badge busy');

    feed(FORGE, [10, 69]);
    expect([button().dataset['level'], badge()]).toEqual(['normal', null]);
  });

  it('leaves the dial to the environments with readings: one not reached, on an older build or not yet read shows only in the tooltip and the card', () => {
    const waiting = choice('nimbus', 'cloud');
    const { button, badge, host, open } = setup([ATLAS, HEARTH, ORBIT, waiting], { [ATLAS.address]: [], [ORBIT.address]: ['notice'] });

    expect([button().dataset['level'], badge(), host.querySelector('.load-dial-needle')]).toEqual(['normal', null, null]);
    expect(button().dataset['tip']!.split('\n')).toEqual(['Load', 'atlas: No reading yet', 'hearth: Not reached', 'orbit: Load not reported (older Volant Code)', 'nimbus: No reading yet']);
    expect(open().map((row) => row.dataset['state'])).toEqual(['waiting', 'off', 'older', 'waiting']);
  });

  it('drops an environment the page no longer reaches, its own included, from the dial, and its readings from before a new stream', () => {
    const { meter, feed, button, badge, offline, open } = setup([ATLAS, NIMBUS]);

    act(() => meter.apply(ATLAS, event('hello', { key: 'k1' })));
    feed(ATLAS, [95, 40], [95, 40], [95, 40]);
    feed(NIMBUS, [20, 30]);
    expect(badge()?.dataset['value']).toBe(ATLAS.address);

    // Its stream lost: Not reached, and nimbus takes the dial.
    act(() => void offline.add(ATLAS.address));
    act(() => meter.apply(NIMBUS, event('load', { load: reading(20, 30) })));
    expect([button().dataset['level'], badge(), button().dataset['tip']!.split('\n')[1]]).toEqual(['normal', null, 'atlas: Not reached']);

    // Back on a new stream: no reading until one comes, which alone sets the level.
    act(() => void offline.delete(ATLAS.address));
    act(() => meter.apply(ATLAS, event('hello', { key: 'k2' })));
    expect(open()[0]!.dataset['state']).toBe('waiting');
    feed(ATLAS, [10, 40]);
    expect([button().dataset['level'], button().dataset['tip']!.split('\n')[1]]).toEqual(['normal', 'atlas: CPU 10% · RAM 40%']);

    // A `hello` on the same stream, as a change of the work item shown sends, keeps the readings.
    act(() => meter.apply(ATLAS, event('hello', { key: 'k2' })));
    expect(button().dataset['tip']!.split('\n')[1]).toBe('atlas: CPU 10% · RAM 40%');
  });

  it("gives Server's line Volant Code's parts, and its picker a note in the level's colour", () => {
    const { meter, feed, host } = setup([ATLAS, KESTREL, ORBIT], { [ORBIT.address]: ['notice'] });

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
