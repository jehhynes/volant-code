// The list's filter: its button in the list's header, the panel the button opens (a menu under it, or a sheet on a phone) with the search box,
// the searched range, the sources and the projects, and the line under the header that names what applies.
import { createPortal } from 'preact';
import type { ComponentChildren, Ref, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow, PopupButton } from '../shell/menu.js';
import { SourceLogo } from './listHeader.js';
import type { SourceChoice } from './listSlice.js';
import { ProjectTile } from './projectsMenu.js';
import type { ProjectsMenuProps } from './projectsMenu.js';
import { RANGES } from './search.js';
import type { ListSearch } from './search.js';

/** What the filter shows: the search, the sources of the list's rows with the unchecked ones' keys, and the projects. */
export interface FilterProps {
  search: ListSearch;
  sources: readonly SourceChoice[];
  hiddenSources: readonly string[];
  projects: ProjectsMenuProps;
  /** How many work items the filter leaves. */
  shown: number;
  /** Empties the search box and checks every source and project. */
  clear(): void;
}

/** What is checked of `names`: the name of the only one, else how many of them; null while every one is. */
function checkedText(names: readonly string[], checked: readonly string[], noun: string): string | null {
  return checked.length === names.length ? null : checked.length === 1 ? checked[0]! : `${checked.length} of ${names.length} ${noun}`;
}

/** Each filter that applies, as the filter line names it: the search text, the sources and the projects. */
export function filterParts({ search, sources, hiddenSources, projects }: Omit<FilterProps, 'shown' | 'clear'>): string[] {
  const { query, filter } = search.get();

  return [
    filter.trim() === '' ? null : `“${query.trim()}”`,
    checkedText(sources.map((one) => one.label), sources.filter((one) => !hiddenSources.includes(one.key)).map((one) => one.label), 'sources'),
    checkedText(projects.choices.map((one) => one.name), projects.choices.filter((one) => projects.checked.includes(one.key)).map((one) => one.name), 'projects'),
  ].filter((one) => one !== null);
}

const WAITING = 'Work waiting on you';

/** A source's or project's check row, whose click leaves the panel open; `last` is the only checked one, which stays checked. */
function CheckRow({ kind, value, on, last, lead, label, waiting, toggle }: { kind: 'source' | 'project'; value: string; on: boolean; last: boolean; lead: VNode; label: string; waiting: boolean; toggle(key: string): void }) {
  return (
    <MenuRow
      check="box"
      checked={on}
      class="filter-check"
      action={`${kind}-check`}
      data={{ 'data-value': value, 'aria-disabled': String(last) }}
      title={last ? `One ${kind} stays checked` : undefined}
      icon={on ? 'pass-filled' : 'circle-large'}
      lead={lead}
      label={label}
      onClick={() => {
        if (!last) toggle(value);
      }}
    >
      {waiting && !on ? <span class="project-waiting" data-tip={WAITING} aria-label={WAITING}></span> : null}
    </MenuRow>
  );
}

function CheckList({ name, class: own, children }: { name: string; class: string; children: ComponentChildren }) {
  return (
    <div class={`filter-list ${own}`} role="menu" aria-label={name}>
      <div class="menu-heading">{name}</div>
      {children}
    </div>
  );
}

/** The panel's content; `focus` gives the search box the focus as it opens, which on a phone would raise the keyboard over the sheet. */
function FilterPanel({ search, sources, hiddenSources, projects, shown, clear, focus }: FilterProps & { focus: boolean }) {
  const box = useRef<HTMLInputElement>(null);
  const searched = search.get();
  const waiting = search.waitingSources();
  const checkedProjects = projects.choices.filter((one) => projects.checked.includes(one.key)).length;

  useLayoutEffect(() => {
    if (focus) box.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <div class="search-field">
        <input
          ref={box}
          type="search"
          class="search-box"
          placeholder="Title, key, PR, playbook, branch"
          aria-label="Search title, key, PR, playbook, branch"
          value={searched.query}
          autocomplete="off"
          spellcheck={false}
          onInput={(event) => search.type(event.currentTarget.value)}
        />
        <button
          type="button"
          class="icon"
          data-action="list-search-clear"
          data-tip="Clear search"
          aria-label="Clear search"
          onClick={() => {
            search.clear();
            box.current?.focus();
          }}
        >
          <span class="codicon codicon-close" aria-hidden="true"></span>
        </button>
      </div>
      <label class="filter-range">
        Search range
        <select
          class="dialog-select"
          data-action="list-range"
          value={String(searched.range)}
          onChange={(event) => search.setRange(Number(event.currentTarget.value))}
          // Up and Down choose a range here, not the menu's rows.
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') event.stopPropagation();
          }}
        >
          {RANGES.map((label, index) => (
            <option value={String(index)}>{label}</option>
          ))}
        </select>
      </label>
      {sources.length < 2 && hiddenSources.length === 0 ? null : (
        <CheckList name="Sources" class="source-filter-menu">
          {sources.map((one) => {
            const on = !hiddenSources.includes(one.key);

            return <CheckRow key={one.key} kind="source" value={one.key} on={on} last={on && sources.length - hiddenSources.length === 1} lead={<SourceLogo enabled={true} icon={one.icon} plug />} label={one.label} waiting={waiting.has(one.key)} toggle={search.toggleSource} />;
          })}
        </CheckList>
      )}
      {projects.choices.length < 2 ? null : (
        <CheckList name="Projects" class="project-menu">
          {projects.choices.map((one) => {
            const on = projects.checked.includes(one.key);

            return <CheckRow key={one.key} kind="project" value={one.key} on={on} last={on && checkedProjects === 1} lead={<ProjectTile project={one} size="menu" />} label={one.name} waiting={one.waiting} toggle={projects.toggle} />;
          })}
          {/* The rows show a tile only while several projects are checked. */}
          {checkedProjects < 2 ? null : [<div class="menu-separator" role="separator"></div>, <MenuRow check="box" checked={projects.badges} action="project-badges" label="Show project badge" onClick={projects.toggleBadges} />]}
        </CheckList>
      )}
      <div class="filter-foot">
        <span role="status">{shown === 1 ? '1 work item shown' : `${shown} work items shown`}</span>
        <button
          type="button"
          class="link"
          data-action="filter-clear"
          disabled={filterParts({ search, sources, hiddenSources, projects }).length === 0}
          onClick={(event) => {
            clear();
            // The button turns off, so the focus stays in the panel or the sheet.
            if (focus) box.current?.focus();
            else event.currentTarget.closest('.dialog')?.querySelector<HTMLElement>('.dialog-close')?.focus();
          }}
        >
          Clear all
        </button>
      </div>
    </>
  );
}

/**
 * The filter's button and its panel. The button has no dot, as the filter line says what applies (operator decision 2026-12-28). On a phone the
 * panel is a sheet drawn into `sheet.host`, whose dialogs the page's layers take in on `sheet.sync`; without a host the sheet draws in place.
 */
export function FilterButton({ buttonRef, sheet, ...filter }: FilterProps & { buttonRef: Ref<HTMLButtonElement>; sheet?: { host: HTMLElement; sync(): void } | undefined }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const phone = isPhone();
  const inSheet = phone && sheetOpen;
  const sync = sheet?.sync;
  const button = {
    look: 'icon',
    class: 'search-toggle',
    action: 'list-search',
    popup: 'dialog',
    title: 'Filter',
    name: 'Filter',
    icon: 'filter',
    buttonRef,
  } as const;

  // Outside the phone's layout the sheet closes, so it does not open again unasked on the way back.
  useLayoutEffect(() => {
    if (!phone) setSheetOpen(false);
  }, [phone]);
  useLayoutEffect(() => sync?.(), [inSheet, sync]);

  if (!phone) {
    return (
      <MenuButton {...button} attrs={{ 'data-key': 'filter' }}>
        {() => (
          <div class="glass menu filter-panel" role="dialog" aria-label="Filters">
            <FilterPanel {...filter} focus />
          </div>
        )}
      </MenuButton>
    );
  }

  const shut = (): void => setSheetOpen(false);
  const frame = !inSheet ? null : (
    <ModalFrame title="Filters" titleId="list-filters-title" dismiss={shut} escape={shut} close focus=".dialog-close" wide="filter-sheet">
      <FilterPanel {...filter} focus={false} />
    </ModalFrame>
  );

  return (
    <div class="menu-anchor" data-key="filter">
      <PopupButton {...button} open={inSheet} onClick={() => setSheetOpen(true)} />
      {frame === null || sheet === undefined ? frame : createPortal(frame, sheet.host)}
    </div>
  );
}

/** The line under the header while a filter applies: what applies, which a press opens the panel to change, and × to clear it all; an amber dot, with `waiting` its reason, while hidden work waits on the operator. */
export function FilterLine({ parts, waiting, open, clear }: { parts: readonly string[]; waiting: string | null; open(): void; clear(): void }) {
  if (parts.length === 0) {
    return null;
  }

  const text = parts.join(' · ');

  return (
    <div class="filter-line">
      <button type="button" class="filter-line-open" data-action="filter-line-open" data-tip={text} aria-label={`Change the filters: ${text}`} onClick={open}>
        <span class="codicon codicon-filter" aria-hidden="true"></span>
        <span class="filter-line-text">{text}</span>
        {waiting === null ? null : <span class="project-waiting" data-tip={waiting} aria-label={waiting}></span>}
      </button>
      <button type="button" class="icon" data-action="filter-line-clear" data-tip="Clear all filters" aria-label="Clear all filters" onClick={clear}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </div>
  );
}
