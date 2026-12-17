// The load meter's gauge (docs/product.md § Load meter): each environment's last readings from its stream, kept in the plugin's slice in memory
// only, and what shows them: the icon strip's dials, the card it opens, Server's load line and the notes in Server's environment picker.
import type { VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { MachineIcon, Menu, useSlice } from '@volant/page';
import type { EnvironmentChoice } from '../../../packages/web/src/connection/dialogEnvironment.js';
import type { PluginSlice, PluginState } from '../../../packages/web/src/plugins/pluginPages.js';
import { busiest, cpuOf, KEPT, loadLevel, ramOf, withSample } from './loadLevels.js';
import type { EnvironmentLoad, Level } from './loadLevels.js';
import type { LoadSample } from './sample.js';

/** What the page holds of an environment: the host name and page key its last `hello` gave, and its readings since; null before any. */
export interface Kept {
  readonly host: string | null;
  readonly key: string | null;
  readonly load: EnvironmentLoad | null;
}

/**
 * An environment as the meter shows it: reached with readings, waiting for its first, on a build that sends none, not reached, or one where the
 * load meter does not run (`why` says how).
 */
export interface LoadRow {
  readonly address: string;
  readonly name: string;
  readonly icon: EnvironmentChoice['icon'];
  /** The page is on its computer. */
  readonly local: boolean;
  readonly state: 'read' | 'waiting' | 'older' | 'off' | 'unavailable';
  /** For `unavailable`: whether the load meter is off there, has a problem there, or is not there at all. */
  readonly plugin?: PluginState;
  readonly load: EnvironmentLoad | null;
}

export interface LoadMeterDeps {
  /** The environments shown, in the environment picker's order: Server's picker's choices. */
  choices(): readonly EnvironmentChoice[];
  /** Whether the environment at `address` runs the load meter, as its last `hello` said. */
  state(address: string): PluginState;
  /** Whether the page reaches the environment at `address` now, its own included. */
  connected(address: string): boolean;
  /** Opens Server on the environment at `address`. */
  openServer(address: string): void;
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const percent = (value: number): string => `${Math.round(value)}%`;
/** Bytes as `310 MB` or `2.1 GB`. */
const bytes = (value: number): string => (value < GB ? `${Math.round(value / MB)} MB` : `${(value / GB).toFixed(1)} GB`);
/** RAM in use of the total: `14.4 of 16 GB`. */
const ramText = (used: number, total: number): string => `${(used / GB).toFixed(1)} of ${Math.round(total / GB)} GB`;
const LEVEL_WORD: Readonly<Record<Level, string>> = { normal: '', busy: 'Busy', high: 'High' };
const LEVEL_ICON: Readonly<Record<Level, string>> = { normal: '', busy: 'warning', high: 'error' };

/** Volant Code's own memory at a reading: the server, the terminal host and its sessions. */
const ownBytes = (sample: EnvironmentLoad['samples'][number]): number => sample.server + (sample.holder ?? 0) + sample.sessions;

/** A row's line in the meter's tooltip, and in Server's picker its note. */
export function rowText(row: LoadRow): string {
  if (row.state === 'off') return 'Not reached';
  if (row.state === 'unavailable') return row.plugin === 'off' ? 'Load meter is off' : row.plugin === 'problem' ? 'Load meter has a problem' : 'Load not reported';
  if (row.state === 'older') return 'Load not reported (older Volant Code)';
  if (row.state === 'waiting') return 'No reading yet';

  const level = loadLevel(row.load!);

  return `${level === 'normal' ? '' : `${LEVEL_WORD[level]} · `}CPU ${percent(cpuOf(row.load!))} · RAM ${percent(ramOf(row.load!))}`;
}

/** The dial's arc point at `value` percent on radius `radius`: 244° from the lower left, clockwise. */
function at(value: number, radius: number): [number, number] {
  const angle = ((148 + (244 * Math.min(100, Math.max(0, value))) / 100) * Math.PI) / 180;

  return [18 + radius * Math.cos(angle), 19 + radius * Math.sin(angle)];
}

function arc(value: number): string {
  const [x0, y0] = at(0, 14.8);
  const [x1, y1] = at(value, 14.8);

  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A14.8 14.8 0 ${(244 * value) / 100 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** The gauge: its track; with a reading, the rim to RAM in use and the needle at CPU, each in its level's colour. */
export function Dial({ load }: { load: EnvironmentLoad | null }): VNode {
  const [nx, ny] = load === null ? [18, 19] : at(cpuOf(load), 10.6);

  return (
    <svg class="load-dial" viewBox="0 0 36 36" aria-hidden="true">
      <path class="load-dial-track" d={arc(100)} />
      {load === null ? null : (
        <>
          <path class={`load-dial-rim ${load.ram}`} data-value={String(Math.round(ramOf(load)))} d={arc(ramOf(load))} />
          <g class={`load-dial-needle ${load.cpu}`} data-value={String(Math.round(cpuOf(load)))}>
            <path d={`M18 19L${nx.toFixed(2)} ${ny.toFixed(2)}`} />
            <circle cx="18" cy="19" r="2.2" />
          </g>
        </>
      )}
    </svg>
  );
}

/** CPU's readings over the last 5 minutes, the newest at the right end. */
function Sparkline({ load }: { load: EnvironmentLoad }): VNode {
  const step = 160 / (KEPT - 1);
  const offset = (KEPT - load.samples.length) * step;
  const points = load.samples.map((one, index) => `${(offset + index * step).toFixed(1)},${(17 - (Math.min(100, one.cpu) / 100) * 16).toFixed(1)}`).join(' ');

  return (
    <svg class={`load-spark ${load.cpu}`} viewBox="0 0 160 18" preserveAspectRatio="none" aria-hidden="true">
      <line class="load-spark-base" x1="0" x2="160" y1="17.5" y2="17.5" />
      <polyline points={points} />
    </svg>
  );
}

/** A value in its level's colour, after its level's icon. */
function Value({ level, text }: { level: Level; text: string }): VNode {
  return (
    <span class={`load-value ${level}`}>
      {level === 'normal' ? null : <span class={`codicon codicon-${LEVEL_ICON[level]}`} aria-hidden="true"></span>}
      {text}
    </span>
  );
}

/** CPU with its sparkline, RAM as a bar whose darker part is Volant Code's own, and Volant Code's memory in words; `detail` names its parts. */
function Measures({ load, detail = false }: { load: EnvironmentLoad; detail?: boolean }): VNode {
  const last = load.samples.at(-1)!;
  const own = ownBytes(last);
  const sessions = `${last.sessionCount} ${last.sessionCount === 1 ? 'session' : 'sessions'}`;
  const parts = [`server ${bytes(last.server)}`, ...(last.holder === null ? [] : [`terminal host ${bytes(last.holder)}`]), `${sessions} ${bytes(last.sessions)}`];

  return (
    <span class="load-measures">
      <span class="load-key">CPU</span>
      <Sparkline load={load} />
      <Value level={load.cpu} text={percent(cpuOf(load))} />
      <span class="load-key">RAM</span>
      <span class={`load-bar ${load.ram}`}>
        <span class="load-bar-used" style={{ width: `${Math.min(100, ramOf(load))}%` }}></span>
        <span class="load-bar-own" style={{ width: `${Math.min(100, (own / last.memTotal) * 100)}%` }}></span>
      </span>
      <Value level={load.ram} text={ramText(last.memUsed, last.memTotal)} />
      <span class="load-own">
        <span class="load-own-swatch" aria-hidden="true"></span>
        {detail ? `Volant Code ${bytes(own)}: ${parts.join(', ')}` : `Volant Code ${bytes(own)}, ${sessions}`}
      </span>
    </span>
  );
}

/** Why a row shows no readings; null for one with them. */
function why(row: LoadRow): string | null {
  if (row.state === 'unavailable') {
    return row.plugin === 'off' ? `Load meter is off on ${row.name}.` : row.plugin === 'problem' ? `Load meter has a problem on ${row.name}; see Settings › Plugins there.` : `Load not reported: ${row.name} does not run the load meter.`;
  }

  return row.state === 'off' ? 'Not reached' : row.state === 'older' ? `Load not reported: ${row.name} runs an older Volant Code. Update Volant Code on ${row.name}.` : row.state === 'waiting' ? 'No reading yet.' : null;
}

/**
 * Places the card to the strip's right, its bottom at the meter's, as tall as the room above allows: fixed in the viewport, since the strip
 * scrolls and would clip it.
 */
function placeCard(anchor: HTMLElement): void {
  const card = anchor.querySelector<HTMLElement>('.load-card');
  const box = anchor.getBoundingClientRect();

  if (card !== null) {
    card.style.left = `${Math.round(box.right + 6)}px`;
    card.style.bottom = `${Math.round(document.documentElement.clientHeight - box.bottom)}px`;
    card.style.maxHeight = `${Math.max(0, Math.floor(box.bottom - 8))}px`;
  }
}

/** The most dials the icon strip shows (operator decision 2026-12-15). */
const SLOTS = 5;

/**
 * How many dials the icon strip has room for: its inner height less what the rest of it takes (the buttons above its bottom group, and the
 * bottom group without the dials), by the dial and its gap; `SLOTS` outside a strip. It does not depend on the dials drawn, so successive draws
 * agree.
 */
function fit(dials: HTMLElement): number {
  const strip = dials.closest('.icon-strip');
  const bottom = dials.closest('.icon-strip-bottom');
  const above = bottom?.previousElementSibling;
  const first = dials.firstElementChild;

  if (strip === null || bottom === null || above == null || first === null) return SLOTS;

  const px = (element: Element, property: 'rowGap' | 'paddingTop' | 'paddingBottom'): number => parseFloat(getComputedStyle(element)[property]) || 0;
  const box = (element: Element): DOMRect => element.getBoundingClientRect();
  const gap = px(dials, 'rowGap');
  const slot = box(first).height + gap;
  const inner = box(strip).height - px(strip, 'paddingTop') - px(strip, 'paddingBottom');
  const rest = box(above).bottom - box(strip.firstElementChild!).top + px(strip, 'rowGap') + box(bottom).height - box(dials).height;

  // A hidden strip, as on the phone, keeps the count it has.
  return slot <= gap ? dials.children.length : Math.floor((inner - rest + gap + 0.01) / slot);
}

export function loadMeter(slice: PluginSlice<ReadonlyMap<string, Kept>>, deps: LoadMeterDeps) {
  const kept = (address: string): Kept => slice.get().get(address) ?? { host: null, key: null, load: null };
  const keep = (address: string, change: Partial<Kept>): void => slice.set(new Map(slice.get()).set(address, { ...kept(address), ...change }));

  /** Every environment shown, in the picker's order; the page's own on a loopback address is named by its host name. */
  const rows = (): LoadRow[] =>
    deps.choices().map((one) => {
      const { host, key, load } = kept(one.address);
      const plugin = deps.state(one.address);
      // Before its first `hello` an environment has said nothing of its plugins.
      const state = !deps.connected(one.address) ? 'off' : plugin === 'older' ? 'older' : key === null || (plugin === 'on' && load === null) ? 'waiting' : plugin === 'on' ? 'read' : 'unavailable';

      return { address: one.address, name: one.name === 'This computer' && host !== null ? host : one.name, icon: one.icon, local: one.local, state, ...(state === 'unavailable' ? { plugin } : {}), load: state === 'read' ? load : null };
    });

  /** A dial's tooltip: the level and values of each environment it stands for, or why it has none. */
  const tip = (shown: readonly LoadRow[]): string => shown.map((row) => `${row.name}: ${rowText(row)}`).join('\n');

  /** The card: a row per environment, each opening Server on it; a Busy or High one says so in its level and values, no row shaded (operator decision 2026-12-15). */
  const Card = ({ shown, close }: { shown: readonly LoadRow[]; close(refocus?: boolean): void }): VNode => {
    return (
      <div class="menu glass load-card placed-in-box" role="menu" aria-label="Load">
        <div class="load-card-head">
          Load
        </div>
        {shown.map((row) => {
          const reason = why(row);

          return (
            <button
              type="button"
              key={row.address}
              role="menuitem"
              class="load-row"
              data-action="load-open-server"
              data-value={row.address}
              data-state={row.state}
              disabled={row.state === 'off'}
              aria-label={`${row.name}: ${rowText(row)}${row.state === 'off' ? '' : '. Open Server'}`}
              onClick={() => {
                close();
                deps.openServer(row.address);
              }}
            >
              <span class="load-row-head">
                <MachineIcon icon={row.icon} />
                <span class="load-row-name">{row.name}</span>
                {row.local ? <span class="load-row-this">This computer</span> : null}
                {row.state === 'off' ? null : (
                  <span class="load-row-go">
                    Server<span class="codicon codicon-chevron-right" aria-hidden="true"></span>
                  </span>
                )}
              </span>
              {reason === null ? <Measures load={row.load!} /> : <span class="load-row-why">{reason}</span>}
            </button>
          );
        })}
      </div>
    );
  };

  /**
   * The icon strip's meter: a dial per environment, in the picker's order, as many as the strip's free height takes up to `SLOTS` (`fit`); when not
   * all fit, the last dial stands for the rest, as their busiest. With more than one environment each shows its environment's icon at its lower
   * right, muted while normal; one environment's dial shows none, which would only repeat it (operator decision 2026-12-15). A press on any opens
   * the card.
   */
  const Meter = (): VNode => {
    useSlice(slice);
    const shown = rows();
    const [room, setRoom] = useState(SLOTS);
    const dials = useRef<HTMLSpanElement>(null);
    // The dial last pressed, which shows as active while the card is open.
    const pressed = useRef(0);
    const count = Math.max(1, Math.min(room, SLOTS));
    const groups = shown.length <= count ? shown.map((row) => [row]) : [...shown.slice(0, count - 1).map((row) => [row]), shown.slice(count - 1)];

    // Measured after each draw, which a reading brings every 5 s, and on each resize of the strip.
    useLayoutEffect(() => {
      if (dials.current !== null) setRoom(fit(dials.current));
    });
    useLayoutEffect(() => {
      const strip = dials.current?.closest('.icon-strip');

      if (strip == null || typeof ResizeObserver !== 'function') return undefined;

      const observer = new ResizeObserver(() => dials.current !== null && setRoom(fit(dials.current)));

      observer.observe(strip);
      return () => observer.disconnect();
    }, []);

    return (
      <Menu
        class="load-anchor"
        place={placeCard}
        // A change in the dials drawn can take away the one pressed.
        closeOn={String(groups.length)}
        button={(open, toggle) => (
          <span class="load-dials" ref={dials}>
            {groups.map((group, index) => {
              const top = busiest(group) ?? group[0]!;
              const level = top.load === null ? 'normal' : loadLevel(top.load);
              const expanded = open && pressed.current === index;

              return (
                <button
                  type="button"
                  key={index}
                  class={`icon-strip-button load-meter${expanded ? ' active' : ''}`}
                  data-action="load-meter"
                  data-level={level}
                  data-value={top.address}
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={`Load: ${top.name}`}
                  data-tip={tip(group)}
                  onClick={(event) => {
                    pressed.current = index;
                    toggle(event);
                  }}
                >
                  <Dial load={top.load} />
                  {shown.length === 1 ? null : (
                    <span class={`load-machine ${level}`} aria-hidden="true">
                      <MachineIcon icon={top.icon} />
                    </span>
                  )}
                </button>
              );
            })}
          </span>
        )}
      >
        {(close) => <Card shown={shown} close={close} />}
      </Menu>
    );
  };

  /** Server's load line for the environment at `address`: its measures with Volant Code's parts, or why it has none. */
  const Line = ({ address }: { address: string }): VNode | null => {
    useSlice(slice);
    const row = rows().find((one) => one.address === address);

    if (row === undefined) return null;

    const reason = why(row);

    return <div class="load-line" data-state={row.state}>{reason === null ? <Measures load={row.load!} detail /> : <span class="load-row-why">{reason}</span>}</div>;
  };

  return {
    /** Takes an environment's `hello`, for its host name and page key: a new stream's key drops readings from before it, perhaps long ago. */
    hello: (address: string, hello: { key: string | null; host: string | null }): void => {
      const before = kept(address);

      keep(address, { host: hello.host ?? before.host, key: hello.key ?? before.key, load: hello.key !== null && hello.key !== before.key ? null : before.load });
    },
    /** Takes an environment's reading. */
    reading: (address: string, sample: LoadSample): void => keep(address, { load: withSample(kept(address).load, sample) }),
    rows,
    /** Server's environment picker's note for the environment at `address`: its level and values, in the warning colour while Busy or High. */
    note: (address: string): VNode | undefined => {
      const row = rows().find((one) => one.address === address);

      if (row === undefined || row.state === 'off' || row.state === 'waiting') return undefined;
      if (row.state === 'unavailable') return <span class="load-note normal">{rowText(row)}</span>;

      return <span class={`load-note ${row.load === null ? 'normal' : loadLevel(row.load)}`}>{row.state === 'older' ? 'Load not reported' : rowText(row)}</span>;
    },
    Meter,
    Line,
  };
}

export type LoadMeter = ReturnType<typeof loadMeter>;

