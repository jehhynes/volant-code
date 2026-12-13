// The search row's Projects button (docs/multi-environment.md § The web UI): "All projects" or "N of M projects", the amber dot while an
// unchecked project the page reaches has work waiting on the operator, and a menu of the projects (on a phone, a sheet), where a click on a box
// checks or unchecks that project and a click on a name shows it alone; the projects' tiles and colours.
import { createPortal } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { isTileColor, TILE_COLORS } from '@volant/shared/list/workLook';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import type { ProjectChoice } from './listSlice.js';
import type { ProjectLook } from './listState.js';

/** A project's tile colour, hashed from its key, so every device draws it alike. */
export function projectColor(key: string): (typeof TILE_COLORS)[number] {
  let hash = 0;

  for (const char of key) {
    hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  }

  return TILE_COLORS[hash % TILE_COLORS.length]!;
}

/**
 * A project's initials: the first letters of its name's first two words, else its first two letters, in capitals. A capital after a small
 * letter in the first word starts a second word, so "BlueHarbor" gives BH.
 */
export function projectInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const camel = /^(.*?\p{Ll})(\p{Lu}.*)$/u.exec(words[0] ?? '');
  const parts = camel === null ? words : [camel[1]!, camel[2]!, ...words.slice(1)];
  const letters = parts.length >= 2 ? [...parts[0]!].slice(0, 1).concat([...parts[1]!].slice(0, 1)) : [...(parts[0] ?? '?')].slice(0, 2);

  return letters.join('').toUpperCase();
}

/** A project's tile: its abbreviation, else its initials, on its colour, else the one its key hashes to. */
export function ProjectTile({ project, size, title }: { project: ProjectLook; size: 'menu' | 'row'; title?: string }): VNode {
  const color = project.color !== undefined && isTileColor(project.color) ? project.color : projectColor(project.key);

  return (
    <span class={`project-tile project-tile-${size} tile-${color}`} aria-hidden={title === undefined ? 'true' : undefined} title={title}>
      {project.abbreviation || projectInitials(project.name)}
    </span>
  );
}

export interface ProjectsMenuProps {
  /** The projects the page reaches, the page's own first. */
  choices: readonly ProjectChoice[];
  /** The checked projects' keys, in the menu's order. */
  checked: readonly string[];
  /** Checks or unchecks a project; the last checked one stays checked. */
  toggle(key: string): void;
  /** Checks one project alone. */
  only(key: string): void;
  /** Whether the list's rows show their projects' tiles on this device, which Show project badge toggles while several projects are checked. */
  badges: boolean;
  toggleBadges(): void;
  /** On a phone, the host the sheet is drawn into, whose dialogs the page's layers take in on `sync`; without one the sheet draws in place. */
  sheet?: { host: HTMLElement; sync(): void } | undefined;
}

/** Whether a project the page reaches is unchecked, and whether such a project has work waiting on the operator. */
export function projectsHidden({ choices, checked }: Pick<ProjectsMenuProps, 'choices' | 'checked'>): { hidden: boolean; waiting: boolean } {
  const hidden = choices.filter((one) => !checked.includes(one.key));

  return { hidden: hidden.length > 0, waiting: hidden.some((one) => one.waiting) };
}

/** The Projects button and its menu; nothing with fewer than two projects. */
export function ProjectsMenu({ choices, checked, toggle, only, badges, toggleBadges, sheet: sheetHost }: ProjectsMenuProps): VNode | null {
  const [sheet, setSheet] = useState(false);
  const sync = sheetHost?.sync;

  useLayoutEffect(() => sync?.(), [sheet, sync]);

  const shown = choices.filter((one) => checked.includes(one.key));

  if (choices.length < 2) {
    return null;
  }

  const label = shown.length === choices.length ? 'All projects' : `${shown.length} of ${choices.length} projects`;
  const { waiting } = projectsHidden({ choices, checked });
  const title = `Choose which projects to show${waiting ? '\nA hidden project has work waiting on you' : ''}`;
  const face = (opened: boolean) => [
    <span>{label}</span>,
    waiting ? <span class="project-waiting" aria-label="A hidden project has work waiting on you"></span> : null,
    <span class={`codicon codicon-chevron-${opened ? 'up' : 'down'}`} aria-hidden="true"></span>,
  ];
  // A phone's sheet carries its own title, so only the menu heads its rows.
  const rows = (close: () => void, headed: boolean) => [
    headed ? <div class="menu-heading">Projects</div> : null,
    ...choices.map((one) => {
      const on = checked.includes(one.key);
      const last = on && shown.length === 1;

      return (
        <div class="project-row" data-value={one.key}>
          <button
            type="button"
            class="menu-row project-check"
            role="menuitemcheckbox"
            aria-checked={on}
            aria-disabled={last}
            aria-label={`Show ${one.name}`}
            title={last ? 'One project stays checked' : on ? `Hide ${one.name}` : `Show ${one.name} too`}
            data-action="project-check"
            onClick={() => {
              if (!last) toggle(one.key);
            }}
          >
            <span class="menu-gutter" aria-hidden="true">
              <span class={`codicon codicon-${on ? 'pass-filled' : 'circle-large'}`}></span>
            </span>
          </button>
          <button
            type="button"
            class="menu-row project-only"
            role="menuitem"
            title={`Show ${one.name} alone`}
            data-action="project-only"
            onClick={() => {
              close();
              only(one.key);
            }}
          >
            <ProjectTile project={one} size="menu" />
            <span class="title">{one.name}</span>
            {one.waiting && !on ? <span class="project-waiting" title="Work waiting on you" aria-label="Work waiting on you"></span> : null}
          </button>
        </div>
      );
    }),
    // The rows show a tile only while several projects are checked.
    ...(shown.length < 2
      ? []
      : [
          <div class="menu-separator" role="separator"></div>,
          <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={badges} data-action="project-badges" onClick={toggleBadges}>
            <span class="menu-gutter" aria-hidden="true">
              {badges ? <span class="codicon codicon-check"></span> : null}
            </span>
            <span class="title">Show project badge</span>
          </button>,
        ]),
  ];

  if (isPhone()) {
    const sheetView = !sheet ? null : (
      <ModalFrame title="Projects" titleId="project-select-title" dismiss={() => setSheet(false)} escape={() => setSheet(false)} wide="start-choice-sheet" close>
        <div class="start-choice-menu project-menu" role="menu" aria-label="Projects">
          {rows(() => setSheet(false), false)}
        </div>
      </ModalFrame>
    );

    return (
      <>
        <button type="button" class={`search-range${shown.length === choices.length ? '' : ' filtered'}`} data-action="project-select" aria-haspopup="dialog" aria-expanded={sheet} title={title} aria-label={`Projects: ${label}`} onClick={() => setSheet(true)}>
          {face(sheet)}
        </button>
        {sheetHost === undefined ? sheetView : createPortal(sheetView, sheetHost.host)}
      </>
    );
  }

  return (
    <Menu
      as="span"
      class="menu-anchor"
      button={(opened, open) => (
        <button type="button" class={`search-range${shown.length === choices.length ? '' : ' filtered'}`} data-action="project-select" aria-haspopup="menu" aria-expanded={opened} title={title} aria-label={`Projects: ${label}`} onClick={(event) => open(event)}>
          {face(opened)}
        </button>
      )}
    >
      {(close) => (
        <div class="menu glass project-menu" role="menu" aria-label="Projects">
          {rows(() => close(true), true)}
        </div>
      )}
    </Menu>
  );
}
