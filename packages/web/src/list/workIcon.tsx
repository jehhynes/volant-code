// Work item tiles: a work item's tile, its chosen Lucide icon or its letter in white on its color, and Customize's Tile field. A row carries
// its own icon's shapes, so the page draws tiles without the icon set, which loads only when the picker opens (`loadWorkIcons`).
import type { PlainKey } from '@volant/shared/language/texts';
import { h } from 'preact';
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { characters, COMMON_ICONS, DEFAULT_TILE_COLOR, TILE_COLORS, tileLetter } from '@volant/shared/list/workLook';
import type { IconShapes, TileColor, WorkIconFile } from '@volant/shared/list/workLook';
import { t } from '../language/pageTexts.js';
import { IconGrid } from '../shell/iconGrid.js';
import type { IconChoice } from '../shell/iconGrid.js';

/** The icon set's file by the hashed name of the page's build (packages/web/assets.mjs). */
declare const __WORK_ICONS__: string | undefined;

/** The elements and attributes an icon's shapes may use; any other is left out, so a shape draws only geometry. */
const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'line', 'ellipse', 'polyline', 'polygon']);
const SHAPE_ATTRIBUTES = new Set(['d', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'x2', 'y1', 'y2', 'fill', 'points']);

/** An icon's shapes as an SVG drawn in the current color. */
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

/** The key of each tile color's name. */
const COLOR_KEYS = { blue: 'list.color.blue.label', green: 'list.color.green.label', amber: 'list.color.amber.label', red: 'list.color.red.label', purple: 'list.color.purple.label', teal: 'list.color.teal.label', pink: 'list.color.pink.label', gray: 'list.color.gray.label' } as const satisfies Record<TileColor, PlainKey>;

/**
 * A tile color's swatches, one radio per color, `chosen` marked, each marked `data-field` with `field`. With `auto`, they start with Auto, drawn
 * in the color that applies while none is chosen, which `choose(null)` picks.
 */
export function ColorSwatches({ chosen, choose, labeledBy, field, auto }: { chosen: string; choose: (color: TileColor | null) => void; labeledBy: string; field?: string; auto?: TileColor }): VNode {
  return (
    <div class="color-swatches" role="radiogroup" aria-labelledby={labeledBy}>
      {auto === undefined ? null : (
        <button type="button" role="radio" class={`color-swatch auto tile-${auto}${chosen === '' ? ' on' : ''}`} data-field={field} data-color="" aria-checked={chosen === ''} data-tip={t('list.tile.auto.tip', { color: t(COLOR_KEYS[auto]) })} onClick={() => choose(null)}>
          {t('list.tile.auto.label')}
        </button>
      )}
      {TILE_COLORS.map((color) => (
        <button type="button" role="radio" class={`color-swatch tile-${color}${chosen === color ? ' on' : ''}`} data-field={field} data-color={color} aria-checked={chosen === color} aria-label={t(COLOR_KEYS[color])} data-tip={t(COLOR_KEYS[color])} onClick={() => choose(color)}></button>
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
    return Promise.reject(new Error('The page has not started.')); // not UI text: the picker says that the icons did not load
  }

  from.load ??= (async () => {
    const response = await from.fetch(`/page/${typeof __WORK_ICONS__ === 'undefined' ? 'work-icons.json' : __WORK_ICONS__}`, { credentials: 'same-origin' });
    const body: unknown = response.ok ? await response.json() : null;

    if (!isIconFile(body)) {
      throw new Error(`The icons did not load (status ${response.status}).`); // not UI text: the picker says it without the status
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
 * Customize's Tile field: the tile in `color` with what it shows, and an Icon | Letter switch. Icon shows the icon grid (IconGrid) of the common
 * icons, with a search over the icons' names and search words; Letter shows a box that keeps what `tileLetter` keeps, where Enter goes ahead with
 * `go`, and empty shows no tile. `shapes` draws the chosen icon until the set loads, which it starts. Switching clears the other side, so the
 * tile shows one: Icon chooses the last icon, and Letter starts on `suggested`, the name's first letter. Without `chooseLetter`, as from a server
 * that takes no letter, there is no switch. `required` while the form pins the work item, which needs a tile, so none asks for one.
 */
export function IconPicker({ label, value, letter, suggested, shapes, color, required = false, choose, chooseLetter, go }: { label: string; value: string | null; letter: string | null; suggested: string; shapes: IconShapes | null; color: TileColor | null; required?: boolean; choose: (name: string | null) => void; chooseLetter: ((letter: string | null) => void) | null; go: () => void }): VNode {
  const [file, setFile] = useState<WorkIconFile | null>(null);
  const [failed, setFailed] = useState(false);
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
  const none = t(required ? 'list.tile.noneRequired.note' : 'list.tile.none.note');
  const choice = (name: string): IconChoice => ({ id: name, label: name, icon: <IconSvg shapes={shapesOf(name) ?? []} /> });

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
        {/* The preview tile shows what is chosen; text only says what an empty tile means. */}
        {(kind === 'letter' ? shown : value) === null ? <span class="icon-chosen-name">{none}</span> : null}
        {chooseLetter === null ? null : (
          <span class="file-toggle tile-kind" role="group" aria-label={t('list.tile.shows.label')}>
            {side('icon', t('common.icon.label'))}
            {side('letter', t('list.tile.letter.label'))}
          </span>
        )}
      </div>
      {kind === 'letter' ? (
        <div class="tile-letter-field">
          <input
            ref={letterBox}
            type="text"
            class="dialog-input tile-letter-input"
            aria-label={t('list.tile.letter.label')}
            placeholder={t('list.tile.letter.placeholder')}
            data-tip={t(required ? 'list.tile.letterRequired.tip' : 'list.tile.letter.tip')}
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
        </div>
      ) : failed ? (
        <p class="dialog-error">{t('list.tile.notLoaded.error')}</p>
      ) : file === null ? (
        <p class="icon-loading">{t('list.tile.loading.status')}</p>
      ) : (
        <IconGrid
          icons={COMMON_ICONS.filter((name) => name in file.icons).map(choice)}
          value={value}
          label={t('list.tile.icons.label')}
          choose={choose}
          search={{
            placeholder: t('list.tile.search.placeholder', { icons: Object.keys(file.icons).length }),
            find: (query) => {
              const matches = iconMatches(file.icons, query);

              return { shown: matches.slice(0, SHOWN_MATCHES).map(choice), count: matches.length };
            },
          }}
        />
      )}
    </div>
  );
}
