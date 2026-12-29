// The icon grid every icon choice draws (dialogs.css): an environment's icon in a select's dropdown (IconSelect) and Customize's Tile inline.
// The caller gives its own icons in order, in whole rows: 8 columns on a wide layout, 4 on a phone. One Tab stop: the arrow keys move by cell
// and row, Home and End to the ends, a letter to the next icon whose name starts with it, or with a search to the search box.
import type { VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { isPhone } from './layout.js';
import { MenuButton } from './menu.js';

/** An icon a grid offers: what it stores, its name, which is the cell's tooltip and accessible name, and its drawing. */
export interface IconChoice {
  id: string;
  label: string;
  icon: VNode;
}

/** A larger set a grid searches: the search box's placeholder, and the matches of what is typed, best first, at most as many as it draws. */
export interface IconSearch {
  placeholder: string;
  find(query: string): { shown: readonly IconChoice[]; count: number };
}

export function IconGrid({ icons, value, label, choose, search, focus = false }: { icons: readonly IconChoice[]; value: string | null; label: string; choose(id: string): void; search?: IconSearch; focus?: boolean }): VNode {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const searching = search !== undefined && query.trim() !== '';
  const found = searching ? search.find(query) : null;
  const shown = found?.shown ?? icons;
  const stop = shown.find((one) => one.id === at) ?? shown.find((one) => one.id === value) ?? shown[0];

  useLayoutEffect(() => {
    if (focus) grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, []);

  const move = (event: KeyboardEvent): void => {
    const cells = [...grid.current!.querySelectorAll<HTMLElement>('.icon-choice')];
    const from = cells.indexOf(event.target as HTMLElement);
    const columns = isPhone() ? 4 : 8;
    const steps: Record<string, number> = { ArrowRight: from + 1, ArrowLeft: from - 1, ArrowDown: from + columns, ArrowUp: from - columns, Home: 0, End: cells.length - 1 };
    let to = steps[event.key];

    if (from === -1 || event.ctrlKey || event.metaKey || event.altKey) return;

    if (to === undefined && event.key.length === 1 && event.key !== ' ') {
      // Typed into the search box, which takes the key itself.
      if (box.current !== null) return box.current.focus();
      const letter = event.key.toLowerCase();
      const next = [...shown.slice(from + 1), ...shown.slice(0, from + 1)].find((one) => one.label.toLowerCase().startsWith(letter));

      to = next === undefined ? undefined : shown.indexOf(next);
    }

    if (to === undefined) return;
    event.preventDefault();
    // A row that is not there leaves the focus where it is.
    cells[to]?.focus();
  };

  return (
    <>
      {search === undefined ? null : (
        <div class="icon-search">
          <span class="codicon codicon-search" aria-hidden="true"></span>
          <input ref={box} type="search" class="dialog-input icon-search-input" aria-label={t('app.icons.search.label')} placeholder={search.placeholder} value={query} onInput={(event) => setQuery(event.currentTarget.value)} />
        </div>
      )}
      {found === null || found.count === 0 ? null : <div class="icon-count">{t('app.icons.matches.status', { count: found.count })}</div>}
      <div ref={grid} class={`icon-grid${searching ? ' icon-matches' : ''}`} role="radiogroup" aria-label={label} onKeyDown={move}>
        {found?.count === 0 ? <p class="icon-empty">{t('app.icons.noMatch.empty', { query: query.trim() })}</p> : null}
        {shown.map((one) => (
          <button
            key={one.id}
            type="button"
            role="radio"
            class={`icon-choice${one.id === value ? ' on' : ''}`}
            aria-checked={one.id === value}
            aria-label={one.label}
            data-tip={one.label}
            data-icon={one.id}
            tabIndex={one === stop ? 0 : -1}
            onFocus={() => setAt(one.id)}
            onClick={() => choose(one.id)}
          >
            {one.icon}
          </button>
        ))}
      </div>
    </>
  );
}

/** A select-like button showing the chosen icon and its name, which opens the grid in a dropdown, or on a phone in a sheet titled `label`. */
export function IconSelect({ icons, value, label, action, class: own, choose }: { icons: readonly IconChoice[]; value: string; label: string; action: string; class: string; choose(id: string): void }): VNode {
  const chosen = icons.find((one) => one.id === value) ?? icons[0]!;

  return (
    <MenuButton as="span" look="select" class={own} action={action} name={`${label}: ${chosen.label}`} icon={chosen.icon} label={chosen.label} sheet={{ title: label, class: 'icon-sheet' }}>
      {(close, inSheet) => {
        const grid = (
          <IconGrid
            icons={icons}
            value={value}
            label={label}
            focus
            choose={(id) => {
              close(true);
              choose(id);
            }}
          />
        );

        return inSheet ? grid : <div class="menu glass icon-menu">{grid}</div>;
      }}
    </MenuButton>
  );
}
