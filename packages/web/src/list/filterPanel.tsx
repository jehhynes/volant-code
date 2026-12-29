// The list's filter: its button in the list's header, the panel the button opens (a menu under it, or a sheet on a phone) with the search box,
// the time range and the projects with their sources, and the line under the header that names what applies.
import { createPortal } from 'preact';
import type { ComponentChildren, Ref, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow, PopupButton } from '../shell/menu.js';
import { SourceLogo } from './listHeader.js';
import type { ProjectChoice, SourceChoice } from './listSlice.js';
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
  /** Empties the search box, checks every source and project and takes the first time range. */
  clear(): void;
}

/** A project of the filter with its sources that have work in the list; an unchecked project has no rows, so none of its sources is known. */
interface ProjectSources {
  project: ProjectChoice;
  on: boolean;
  sources: readonly SourceChoice[];
  /** How many of `sources` are checked. */
  checked: number;
}

function projectSources({ sources, hiddenSources, projects }: Pick<FilterProps, 'sources' | 'hiddenSources' | 'projects'>): ProjectSources[] {
  return projects.choices.map((project) => {
    const on = projects.checked.includes(project.key);
    const own = on ? sources.filter((one) => one.project === project.key) : [];

    return { project, on, sources: own, checked: own.filter((one) => !hiddenSources.includes(one.key)).length };
  });
}

/** What is checked of `sources`: the name of the only one, else how many of them; null while every one is. */
function sourcesText(sources: readonly SourceChoice[], hidden: readonly string[]): string | null {
  const checked = sources.filter((one) => !hidden.includes(one.key));

  return checked.length === sources.length ? null : checked.length === 1 ? checked[0]!.label : t('list.filter.someSources.label', { checked: checked.length, all: sources.length });
}

/**
 * What applies, as the filter line names it: the search text, a time range past the Done list, then each checked project, with what is checked of its sources while some are
 * not, once a project or source is unchecked. With one project, its sources alone.
 */
export function filterParts({ search, sources, hiddenSources, projects }: Omit<FilterProps, 'shown' | 'clear'>): string[] {
  const { query, filter, range } = search.get();
  const text = [...(filter.trim() === '' ? [] : [t('list.filter.text.label', { text: query.trim() })]), ...(range === 0 ? [] : [t(RANGES[range]!)])];

  if (projects.choices.length < 2) {
    const only = sourcesText(sources, hiddenSources);

    return only === null ? text : [...text, only];
  }

  const each = projectSources({ sources, hiddenSources, projects });

  if (each.every((one) => one.on && one.checked === one.sources.length)) {
    return text;
  }

  return [
    ...text,
    ...each.filter((one) => one.on).map((one) => {
      const own = sourcesText(one.sources, hiddenSources);

      return own === null ? one.project.name : `${one.project.name} › ${own}`;
    }),
  ];
}

/** A filled circle with a dash, as large as the check rows' icons: some of a project's sources are checked. */
const MIXED = (
  <svg class="filter-mixed" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path fill="currentColor" fill-rule="evenodd" d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM4.75 7.25h6.5v1.5h-6.5z" />
  </svg>
);

/** A source's or project's check row, whose press leaves the panel open; `last` is the only checked one, which stays checked. */
function CheckRow({ kind, value, on, last, lead, label, waiting, press }: { kind: 'source' | 'project'; value: string; on: boolean | 'mixed'; last: boolean; lead: VNode; label: string; waiting: boolean; press(event: MouseEvent): void }) {
  return (
    <MenuRow
      check="box"
      checked={on}
      class="filter-check"
      action={`${kind}-check`}
      data={{ 'data-value': value, 'aria-disabled': String(last) }}
      title={last ? t(kind === 'source' ? 'list.filter.lastSource.tip' : 'list.filter.lastProject.tip') : undefined}
      icon={on === 'mixed' ? MIXED : on ? 'pass-filled' : 'circle-large'}
      lead={lead}
      label={label}
      onClick={(event) => {
        if (!last) press(event);
      }}
    >
      {waiting && on === false ? <span class="project-waiting" data-tip={t('list.filter.waiting.tip')} aria-label={t('list.filter.waiting.tip')}></span> : null}
    </MenuRow>
  );
}

/** The check rows of `sources`. A press on the only checked one runs `uncheckLast`, or with none leaves it checked. */
function SourceRows({ search, sources, hidden, waiting, uncheckLast }: { search: ListSearch; sources: readonly SourceChoice[]; hidden: readonly string[]; waiting: ReadonlySet<string>; uncheckLast?: ((event: MouseEvent) => void) | undefined }) {
  const checked = sources.filter((one) => !hidden.includes(one.key)).length;

  return sources.map((one) => {
    const on = !hidden.includes(one.key);
    const only = on && checked === 1;

    return <CheckRow key={one.key} kind="source" value={one.key} on={on} last={only && uncheckLast === undefined} lead={<SourceLogo enabled={true} icon={one.icon} plug />} label={one.label} waiting={waiting.has(one.key)} press={(event) => (only ? uncheckLast?.(event) : search.toggleSource(one.key))} />;
  });
}

/** Each project with its sources under it. A press on a project with only some of its sources checked checks them all. */
function ProjectRows({ search, sources, hiddenSources, projects, waiting }: Pick<FilterProps, 'search' | 'sources' | 'hiddenSources' | 'projects'> & { waiting: ReadonlySet<string> }) {
  const each = projectSources({ sources, hiddenSources, projects });
  const several = each.filter((one) => one.on).length > 1;

  return each.map(({ project, on, sources: own, checked }) => {
    const mixed = on && checked < own.length;
    const toggle = (): void => projects.toggle(project.key);
    /** Unchecks the project from its last source's row, which goes as the project folds, so the project's row takes the focus. */
    const fold = (event: MouseEvent): void => {
      const row = (event.currentTarget as HTMLElement).closest('.filter-sources')?.previousElementSibling;

      if (row instanceof HTMLElement) row.focus();
      toggle();
    };

    return [
      <CheckRow key={project.key} kind="project" value={project.key} on={mixed ? 'mixed' : on} last={on && !mixed && !several} lead={<ProjectTile project={project} size="menu" />} label={project.name} waiting={project.waiting} press={() => (mixed ? search.showSources(own.map((one) => one.key)) : toggle())} />,
      own.length === 0 ? null : (
        <div key={`sources:${project.key}`} class="filter-sources" role="group" aria-label={project.name}>
          {/* Unchecking a project's last source unchecks the project, whose choices come back with it. */}
          <SourceRows search={search} sources={own} hidden={hiddenSources} waiting={waiting} uncheckLast={several ? fold : undefined} />
        </div>
      ),
    ];
  });
}

function CheckList({ name, class: own, children }: { name: string; class: string; children: ComponentChildren }) {
  return (
    <div class={`filter-list ${own}`} role="menu" aria-label={name}>
      <div class="menu-heading">{name}</div>
      {children}
    </div>
  );
}

/** The panel's search box, time range, projects and sources; `focus` gives the search box the focus as it opens, which on a phone would raise the keyboard over the sheet. */
function FilterFields({ search, sources, hiddenSources, projects, focus }: FilterProps & { focus: boolean }) {
  const box = useRef<HTMLInputElement>(null);
  const searched = search.get();
  const waiting = search.waitingSources();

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
          placeholder={t('list.filter.search.placeholder')}
          aria-label={t('list.filter.search.label')}
          value={searched.query}
          autocomplete="off"
          spellcheck={false}
          onInput={(event) => search.type(event.currentTarget.value)}
        />
        <button
          type="button"
          class="icon"
          data-action="list-search-clear"
          data-tip={t('common.clearSearch.label')}
          aria-label={t('common.clearSearch.label')}
          onClick={() => {
            search.clear();
            box.current?.focus();
          }}
        >
          <span class="codicon codicon-close" aria-hidden="true"></span>
        </button>
      </div>
      <label class="filter-range">
        {t('list.filter.range.label')}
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
            <option value={String(index)}>{t(label)}</option>
          ))}
        </select>
      </label>
      {projects.choices.length > 1 ? (
        <CheckList name={t('list.filter.projects.label')} class="project-menu">
          <ProjectRows search={search} sources={sources} hiddenSources={hiddenSources} projects={projects} waiting={waiting} />
          {/* The rows show a tile only while several projects are checked. */}
          {projects.checked.length < 2 ? null : [<div class="menu-separator" role="separator"></div>, <MenuRow check="box" checked={projects.badges} action="project-badges" label={t('list.filter.projectBadge.label')} onClick={projects.toggleBadges} />]}
        </CheckList>
      ) : sources.length < 2 && hiddenSources.length === 0 ? null : (
        <CheckList name={t('common.sources.label')} class="source-filter-menu">
          <SourceRows search={search} sources={sources} hidden={hiddenSources} waiting={waiting} />
        </CheckList>
      )}
    </>
  );
}

/** Clears every filter, and turns off as none applies: `refocus` then keeps the focus in the panel or the sheet. */
function ClearAll({ class: look, refocus, ...filter }: FilterProps & { class: string; refocus(button: HTMLElement): void }) {
  return (
    <button
      type="button"
      class={look}
      data-action="filter-clear"
      disabled={filterParts(filter).length === 0}
      onClick={(event) => {
        filter.clear();
        refocus(event.currentTarget);
      }}
    >
      {t('list.filter.clearAll.label')}
    </button>
  );
}

/**
 * The filter's button and its panel. The button has an amber dot, with `waiting` its reason, while hidden work waits on the operator; the filter
 * line has none, as a dot there would seem to be about the project or source the line names (operator decision 2026-12-28). On a phone the panel
 * is a sheet drawn into `sheet.host`, whose dialogs the page's layers take in on `sheet.sync`; without a host the sheet draws in place.
 */
export function FilterButton({ buttonRef, sheet, waiting, ...filter }: FilterProps & { buttonRef: Ref<HTMLButtonElement>; waiting: string | null; sheet?: { host: HTMLElement; sync(): void } | undefined }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const phone = isPhone();
  const { shown, search } = filter;
  const { more } = search.get();
  const inSheet = phone && sheetOpen;
  const sync = sheet?.sync;
  const title = waiting === null ? t('list.filter.open.label') : t('list.filter.openWaiting.label', { why: waiting });
  const button = {
    look: 'icon',
    class: 'search-toggle',
    action: 'list-search',
    popup: 'dialog',
    title,
    name: title,
    icon: 'filter',
    after: waiting === null ? null : <span class="project-waiting" aria-hidden="true"></span>,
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
          <div class="glass menu filter-panel" role="dialog" aria-label={t('common.filters.label')}>
            <FilterFields {...filter} focus />
            <div class="filter-foot">
              <span role="status">{more ? t('list.filter.shownMore.status', { shown }) : t('list.filter.shown.status', { count: shown })}</span>
              <ClearAll {...filter} class="link" refocus={(from) => from.closest('.filter-panel')?.querySelector<HTMLElement>('.search-box')?.focus({ preventScroll: true })} />
            </div>
          </div>
        )}
      </MenuButton>
    );
  }

  const shut = (): void => setSheetOpen(false);
  // Each choice applies as it is made, so the sheet's button only closes it, and its count shows that the choices apply (operator decision 2026-12-29).
  const buttons = (
    <>
      <ClearAll {...filter} class="dialog-button" refocus={(from) => from.closest('.dialog')?.querySelector<HTMLElement>('.dialog-close')?.focus()} />
      <button type="button" class="dialog-button primary" data-action="filter-show" onClick={shut}>
        {more ? t('list.filter.showMore.label', { shown }) : t('list.filter.show.label', { count: shown })}
      </button>
    </>
  );
  const frame = !inSheet ? null : (
    <ModalFrame title={t('common.filters.label')} titleId="list-filters-title" dismiss={shut} escape={shut} close focus=".dialog-close" wide="filter-sheet" buttons={buttons}>
      <FilterFields {...filter} focus={false} />
    </ModalFrame>
  );

  return (
    <div class="menu-anchor" data-key="filter">
      <PopupButton {...button} open={inSheet} onClick={() => setSheetOpen(true)} />
      {frame === null || sheet === undefined ? frame : createPortal(frame, sheet.host)}
    </div>
  );
}

/** The line under the header while a filter applies: what applies, which a press opens the panel to change, and × to clear it all. */
export function FilterLine({ parts, open, clear }: { parts: readonly string[]; open(): void; clear(): void }) {
  if (parts.length === 0) {
    return null;
  }

  const text = parts.join(' · ');

  return (
    <div class="filter-line">
      <button type="button" class="filter-line-open" data-action="filter-line-open" data-tip={text} aria-label={t('list.filter.change.label', { filters: text })} onClick={open}>
        <span class="codicon codicon-filter" aria-hidden="true"></span>
        <span class="filter-line-text">{text}</span>
      </button>
      <button type="button" class="icon" data-action="filter-line-clear" data-tip={t('list.filter.clearFilters.label')} aria-label={t('list.filter.clearFilters.label')} onClick={clear}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </div>
  );
}
