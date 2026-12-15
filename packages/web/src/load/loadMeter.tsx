// The load meter (docs/product.md § Load meter): the `load` slice, each environment's last readings from its stream kept in memory only, and what
// shows them: the icon strip's dial, the card it opens, Server's load line and the notes in Server's environment picker. Only this module writes the
// slice.
import type { VNode } from 'preact';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { EnvironmentChoice } from '../connection/dialogEnvironment.js';
import type { Environment } from '../connection/environment.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { Menu } from '../shell/menu.js';
import type { Store } from '../shell/store.js';
import { useSlice } from '../shell/store.js';
import { busiest, cpuOf, KEPT, loadLevel, ramOf, withSample } from './loadLevels.js';
import type { EnvironmentLoad, Level } from './loadLevels.js';

/** What the page holds of an environment: the host name and page key its last `hello` gave, and its readings since; null before any. */
interface Kept {
  readonly host: string | null;
  readonly key: string | null;
  readonly load: EnvironmentLoad | null;
}

/** An environment as the meter shows it: reached with readings, waiting for its first, on a build that sends none, or not reached. */
export interface LoadRow {
  readonly address: string;
  readonly name: string;
  readonly icon: EnvironmentChoice['icon'];
  /** The page is on its computer. */
  readonly local: boolean;
  readonly state: 'read' | 'waiting' | 'older' | 'off';
  readonly load: EnvironmentLoad | null;
}

export interface LoadMeterDeps {
  /** The environments shown, in the environment picker's order: Server's picker's choices. */
  choices(): readonly EnvironmentChoice[];
  /** The capabilities the environment at `address` named at its last ping; none before one. */
  capabilities(address: string): readonly string[];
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
  if (row.state === 'older') return 'Load not reported (older Volant Code)';
  if (row.state === 'waiting') return 'No reading yet';

  const level = loadLevel(row.load!);

  return `${level === 'normal' ? '' : `${LEVEL_WORD[level]} · `}CPU ${percent(cpuOf(row.load!))} · RAM ${percent(ramOf(row.load!))}`;
}

/** The dial's arc point at `value` percent on radius `radius`: 240° from the lower left, clockwise. */
function at(value: number, radius: number): [number, number] {
  const angle = ((150 + (240 * Math.min(100, Math.max(0, value))) / 100) * Math.PI) / 180;

  return [12 + radius * Math.cos(angle), 13.2 + radius * Math.sin(angle)];
}

function arc(value: number): string {
  const [x0, y0] = at(0, 9);
  const [x1, y1] = at(value, 9);

  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A9 9 0 ${(240 * value) / 100 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** The gauge: its track; with a reading, the rim to RAM in use and the needle at CPU, each in its level's colour. */
export function Dial({ load }: { load: EnvironmentLoad | null }): VNode {
  const [nx, ny] = load === null ? [12, 13.2] : at(cpuOf(load), 6.4);

  return (
    <svg class="load-dial" viewBox="0 0 24 24" aria-hidden="true">
      <path class="load-dial-track" d={arc(100)} />
      {load === null ? null : (
        <>
          <path class={`load-dial-rim ${load.ram}`} data-value={String(Math.round(ramOf(load)))} d={arc(ramOf(load))} />
          <g class={`load-dial-needle ${load.cpu}`} data-value={String(Math.round(cpuOf(load)))}>
            <path d={`M12 13.2L${nx.toFixed(2)} ${ny.toFixed(2)}`} />
            <circle cx="12" cy="13.2" r="1.7" />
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

/** A level's words with its icon; nothing while normal. */
function LevelChip({ level }: { level: Level }): VNode | null {
  return level === 'normal' ? null : (
    <span class={`load-level ${level}`}>
      <span class={`codicon codicon-${LEVEL_ICON[level]}`} aria-hidden="true"></span>
      {LEVEL_WORD[level]}
    </span>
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

export function loadMeter(store: Store, deps: LoadMeterDeps) {
  const slice = store.own<'load', ReadonlyMap<string, Kept>>('load', new Map());
  const kept = (address: string): Kept => slice.get().get(address) ?? { host: null, key: null, load: null };
  const keep = (address: string, change: Partial<Kept>): void => slice.set(new Map(slice.get()).set(address, { ...kept(address), ...change }));

  /** Every environment shown, in the picker's order; the page's own on a loopback address is named by its host name. */
  const rows = (): LoadRow[] =>
    deps.choices().map((one) => {
      const { host, load } = kept(one.address);
      const capabilities = deps.capabilities(one.address);
      const state = !deps.connected(one.address) ? 'off' : capabilities.length > 0 && !capabilities.includes('load') ? 'older' : load === null || capabilities.length === 0 ? 'waiting' : 'read';

      return { address: one.address, name: one.name === 'This computer' && host !== null ? host : one.name, icon: one.icon, local: one.local, state, load: state === 'read' ? load : null };
    });

  /** The tooltip: every environment's level and values, or why it has none. */
  const tip = (shown: readonly LoadRow[]): string => ['Load', ...shown.map((row) => `${row.name}: ${rowText(row)}`)].join('\n');

  /** The card: a row per environment, each opening Server on it; the busiest one while Busy or High stands out. */
  const Card = ({ shown, close }: { shown: readonly LoadRow[]; close(refocus?: boolean): void }): VNode => {
    const top = busiest(shown);

    return (
      <div class="menu glass load-card placed-in-box" role="menu" aria-label="Load">
        <div class="load-card-head">
          Load<span class="load-card-legend">Needle CPU · rim RAM</span>
        </div>
        {shown.map((row) => {
          const level = row.load === null ? 'normal' : loadLevel(row.load);
          const reason = why(row);

          return (
            <button
              type="button"
              key={row.address}
              role="menuitem"
              class={`load-row${row === top && level !== 'normal' ? ' busiest' : ''}`}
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
                <LevelChip level={level} />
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
   * The icon strip's meter: the dial of the busiest environment, with its icon in a corner badge while it is Busy (an amber outline) or High (red
   * filled); a press opens the card. The same 44 px button for any number of environments.
   */
  const Meter = (): VNode => {
    useSlice(slice);
    const shown = rows();
    const top = busiest(shown);
    const level = top === null ? 'normal' : loadLevel(top.load);

    return (
      <Menu
        class="load-anchor"
        place={placeCard}
        button={(open, toggle) => (
          <button type="button" class={`icon-strip-button load-meter${open ? ' active' : ''}`} data-action="load-meter" data-level={level} aria-haspopup="menu" aria-expanded={open} aria-label="Load" data-tip={tip(shown)} onClick={toggle}>
            <Dial load={top?.load ?? null} />
            {top === null || level === 'normal' ? null : (
              <span class={`load-badge ${level}`} data-value={top.address} aria-hidden="true">
                <MachineIcon icon={top.icon} />
              </span>
            )}
          </button>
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
    /** Takes an environment's `hello`, for its host name, and its `load` readings. */
    apply: (environment: Pick<Environment, 'address'>, data: PageEvent): void => {
      // A new stream's `hello` names a new page key: readings from before it, perhaps long ago, would pass for current.
      if (data.type === 'hello') {
        const before = kept(environment.address);

        keep(environment.address, { host: data.host ?? before.host, key: data.key ?? before.key, load: data.key !== undefined && data.key !== before.key ? null : before.load });
      }
      if (data.type === 'load') keep(environment.address, { load: withSample(kept(environment.address).load, data.load) });
    },
    rows,
    /** Server's environment picker's note for the environment at `address`: its level and values, in the warning colour while Busy or High. */
    note: (address: string): VNode | undefined => {
      const row = rows().find((one) => one.address === address);

      if (row === undefined || row.state === 'off' || row.state === 'waiting') return undefined;

      return <span class={`load-note ${row.load === null ? 'normal' : loadLevel(row.load)}`}>{row.state === 'older' ? 'Load not reported' : rowText(row)}</span>;
    },
    Meter,
    Line,
  };
}

export type LoadMeter = ReturnType<typeof loadMeter>;

