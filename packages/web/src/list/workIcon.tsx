// Work item tiles: a work item's tile, its chosen Lucide icon or its letter in white on its colour, and Customize's Tile field. A row carries
// its own icon's shapes, so the page draws tiles without the icon set, which loads only when the picker opens (`loadWorkIcons`).
import { h } from 'preact';
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { characters, COMMON_ICONS, DEFAULT_TILE_COLOR, TILE_COLORS, tileLetter } from '@volant/shared/list/workLook';
import type { IconShapes, TileColor, WorkIconFile } from '@volant/shared/list/workLook';

/** The icon set's file by the hashed name of the page's build (packages/web/assets.mjs). */
declare const __WORK_ICONS__: string | undefined;

/** The elements and attributes an icon's shapes may use; any other is left out, so a shape draws only geometry. */
const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'line', 'ellipse', 'polyline', 'polygon']);
const SHAPE_ATTRIBUTES = new Set(['d', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'x2', 'y1', 'y2', 'fill', 'points']);

/** An icon's shapes as an SVG drawn in the current colour. */
export function IconSvg({ shapes }: { shapes: IconShapes }): VNode {
  return (
    <svg class="work-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {shapes.filter(([tag]) => SHAPE_TAGS.has(tag)).map(([tag, attributes]) => h(tag, Object.fromEntries(Object.entries(attributes).filter(([name]) => SHAPE_ATTRIBUTES.has(name)))))}
    </svg>
  );
}

/** A tile's letter, sized to the tile (list.css): smaller for two characters, and for an emoji, which draws larger than a letter. */
function TileLetter({ letter }: { letter: string }): VNode {
  const two = characters(letter).length > 1;
  const emoji = /\p{Extended_Pictographic}/u.test(letter);

  return <span class={`work-tile-letter${two ? ' two' : ''}${emoji ? ' emoji' : ''}`}>{letter}</span>;
}

/** A tile in `color`: the icon's shapes, else its letter, else `fallback`, such as a source's logo, else nothing. */
export function WorkTile({ icon, letter = null, color, fallback = null, class: classes = '' }: { icon: IconShapes | null; letter?: string | null; color: TileColor | null; fallback?: VNode | null; class?: string }): VNode {
  return (
    <span class={`work-tile tile-${color ?? DEFAULT_TILE_COLOR}${classes === '' ? '' : ` ${classes}`}`} aria-hidden="true">
      {icon !== null ? <IconSvg shapes={icon} /> : letter !== null && letter !== '' ? <TileLetter letter={letter} /> : fallback}
    </span>
  );
}

/**
 * A tile colour's swatches, one radio per colour, `chosen` marked, each marked `data-field` with `field`. With `auto`, they start with Auto, drawn
 * in the colour that applies while none is chosen, which `choose(null)` picks.
 */
export function ColorSwatches({ chosen, choose, labelledBy, field, auto }: { chosen: string; choose: (color: TileColor | null) => void; labelledBy: string; field?: string; auto?: TileColor }): VNode {
  return (
    <div class="color-swatches" role="radiogroup" aria-labelledby={labelledBy}>
      {auto === undefined ? null : (
        <button type="button" role="radio" class={`color-swatch auto tile-${auto}${chosen === '' ? ' on' : ''}`} data-field={field} data-color="" aria-checked={chosen === ''} title={`Auto: ${auto}`} onClick={() => choose(null)}>
          Auto
        </button>
      )}
      {TILE_COLORS.map((color) => (
        <button type="button" role="radio" class={`color-swatch tile-${color}${chosen === color ? ' on' : ''}`} data-field={field} data-color={color} aria-checked={chosen === color} aria-label={color} title={color} onClick={() => choose(color)}></button>
      ))}
    </div>
  );
}

type Fetch = typeof globalThis.fetch;

/** The page's fetch, which the page registers as it starts (`registerWorkIconLoader`), and the icon set's load once asked for. */
let loader: { fetch: Fetch; load: Promise<WorkIconFile> | null } | null = null;

/** Gives the icon set's load the page's fetch; answers what unregisters it, which forgets a load. */
export function registerWorkIconLoader(fetch: Fetch): () => void {
  const mine = { fetch, load: null };

  loader = mine;
  return () => {
    if (loader === mine) loader = null;
  };
}

/** Whether a body read as JSON is an icon set this page can use. */
function isIconFile(body: unknown): body is WorkIconFile {
  const file = body as Partial<WorkIconFile> | null;

  return typeof file === 'object' && file !== null && typeof file.icons === 'object' && file.icons !== null;
}

/** The icon set, loaded the first time it is asked for; a load that fails is tried again the next time. */
export function loadWorkIcons(): Promise<WorkIconFile> {
  const from = loader;

  if (from === null) {
    return Promise.reject(new Error('The page has not started.'));
  }

  from.load ??= (async () => {
    const response = await from.fetch(`/page/${typeof __WORK_ICONS__ === 'undefined' ? 'work-icons.json' : __WORK_ICONS__}`, { credentials: 'same-origin' });
    const body: unknown = response.ok ? await response.json() : null;

    if (!isIconFile(body)) {
      throw new Error(`The icons did not load (status ${response.status}).`);
    }

    return body;
  })();
  from.load.catch(() => {
    if (loader === from) from.load = null;
  });
  return from.load;
}

/**
 * The names of the icons that match `query`, best first: every word of it in the name or a search word. An exact name first, then a name that
 * starts with it, then one holding it, then an exact search word; shorter names first within each.
 */
export function iconMatches(icons: WorkIconFile['icons'], query: string): string[] {
  const typed = query.trim().toLowerCase();

  if (typed === '') {
    return [];
  }

  const words = typed.split(/\s+/);
  const named = words.join('-');
  const ranked: Array<[number, string]> = [];

  for (const [name, [, tags]] of Object.entries(icons)) {
    const said = tags.split(',');

    if (words.every((word) => name.includes(word) || said.some((tag) => tag.includes(word)))) {
      ranked.push([name === named ? 0 : name.startsWith(named) ? 1 : name.includes(named) ? 2 : said.includes(typed) ? 3 : 4, name]);
    }
  }

  return ranked.sort(([a, one], [b, other]) => a - b || one.length - other.length || one.localeCompare(other)).map(([, name]) => name);
}

/** The most matches the picker draws; the count says how many there are. */
const SHOWN_MATCHES = 200;

/** What Customize's Tile field shows: an icon or a letter. */
type TileKind = 'icon' | 'letter';

/**
 * Customize's Tile field: the tile in `color` with what it shows, and an Icon | Letter switch. Icon shows a search over the icons' names and
 * search words, and one grid of None then the common icons, or while searching the matches with their count; Letter shows a box that keeps
 * what `tileLetter` keeps, where Enter goes ahead with `go`. `shapes` draws the chosen icon until the set loads, which it starts. The search box
 * keeps focus as the grid changes, and None keeps its button. Switching clears the other side, so the tile shows one: Icon chooses the last
 * icon, and Letter starts on `suggested`, the name's first letter. Without `chooseLetter`, as from a server that takes no letter, there is no
 * switch.
 */
export function IconPicker({ label, value, letter, suggested, shapes, color, choose, chooseLetter, go }: { label: string; value: string | null; letter: string | null; suggested: string; shapes: IconShapes | null; color: TileColor | null; choose: (name: string | null) => void; chooseLetter: ((letter: string | null) => void) | null; go: () => void }): VNode {
  const [file, setFile] = useState<WorkIconFile | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<TileKind>(letter === null || chooseLetter === null ? 'icon' : 'letter');
  const lastIcon = useRef(value);
  const letterBox = useRef<HTMLInputElement>(null);
  const switched = useRef(false);

  useEffect(() => {
    let current = true;

    loadWorkIcons().then(
      (loaded) => current && setFile(loaded),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (switched.current && kind === 'letter') letterBox.current?.focus();
    switched.current = false;
  }, [kind]);

  const show = (next: TileKind): void => {
    if (next === kind || chooseLetter === null) return;
    switched.current = true;
    setKind(next);

    if (next === 'letter') {
      lastIcon.current = value;
      choose(null);
      chooseLetter(suggested === '' ? null : suggested);
    } else {
      chooseLetter(null);
      choose(lastIcon.current);
    }
  };
  // The box shows what the tile keeps as it is typed, but not while an input method composes, which would lose its text.
  const typed = (box: HTMLInputElement): void => {
    const kept = tileLetter(box.value);

    box.value = kept;
    chooseLetter?.(kept === '' ? null : kept);
  };
  const shapesOf = (name: string): IconShapes | null => file?.icons[name]?.[0] ?? (name === value ? shapes : null);
  const chosen = kind === 'letter' || value === null ? null : shapesOf(value);
  const shown = kind === 'letter' ? letter : null;
  const cell = (name: string | null): VNode => (
    <button
      key={name ?? ''}
      type="button"
      role="radio"
      class={`icon-choice${name === value ? ' on' : ''}${name === null ? ' none' : ''}`}
      aria-checked={name === value}
      aria-label={name ?? 'None'}
      title={name ?? 'None'}
      data-icon={name ?? ''}
      onClick={() => choose(name)}
    >
      {name === null ? 'None' : <IconSvg shapes={shapesOf(name) ?? []} />}
    </button>
  );
  const matches = file === null ? [] : iconMatches(file.icons, query);
  const searching = query.trim() !== '';

  const side = (one: TileKind, text: string): VNode => (
    <button type="button" data-tile-kind={one} aria-pressed={kind === one} onClick={() => show(one)}>
      {text}
    </button>
  );

  return (
    <div class="dialog-field icon-picker">
      <span class="dialog-label">{label}</span>
      <div class="icon-chosen">
        <WorkTile icon={chosen} letter={shown} color={color} />
        <span class="icon-chosen-name">{kind === 'letter' ? (shown === null ? 'None: the source logo' : `Letter ${shown}`) : (value ?? 'None: the source logo')}</span>
        {chooseLetter === null ? null : (
          <span class="file-toggle tile-kind" role="group" aria-label="Tile shows">
            {side('icon', 'Icon')}
            {side('letter', 'Letter')}
          </span>
        )}
      </div>
      {kind === 'letter' ? (
        <div class="tile-letter-field">
          <input
            ref={letterBox}
            type="text"
            class="dialog-input tile-letter-input"
            aria-label="Letter"
            aria-describedby="tile-letter-hint"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck={false}
            value={letter ?? ''}
            onInput={(event) => {
              if (!(event as InputEvent).isComposing) typed(event.currentTarget);
            }}
            onCompositionEnd={(event) => typed(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) {
                event.preventDefault();
                go();
              }
            }}
          />
          <span class="dialog-hint" id="tile-letter-hint">One or two characters: a letter, digits or an emoji. Empty shows the source logo.</span>
        </div>
      ) : failed ? (
        <p class="dialog-error">The icons did not load.</p>
      ) : file === null ? (
        <p class="icon-loading">Loading icons…</p>
      ) : (
        <>
          <div class="icon-search">
            <span class="codicon codicon-search" aria-hidden="true"></span>
            <input type="search" class="dialog-input icon-search-input" aria-label="Search icons" placeholder={`Search ${Object.keys(file.icons).length.toLocaleString('en-US')} icons…`} value={query} onInput={(event) => setQuery(event.currentTarget.value)} />
          </div>
          <div class="icon-grid-head">
            <span>{searching ? 'Matches' : 'Common'}</span>
            {searching ? <span class="icon-count">{`${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`}</span> : null}
          </div>
          <div class={`icon-grid${searching ? ' icon-matches' : ''}`} role="radiogroup" aria-label={searching ? 'Matching icons' : 'Common icons'}>
            {cell(null)}
            {!searching ? COMMON_ICONS.filter((name) => name in file.icons).map(cell) : matches.length === 0 ? <p class="icon-empty">{`No icon matches “${query.trim()}”.`}</p> : matches.slice(0, SHOWN_MATCHES).map(cell)}
          </div>
        </>
      )}
    </div>
  );
}
