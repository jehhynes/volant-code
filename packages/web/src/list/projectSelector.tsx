// The project selector, the list header's title on every layout (docs/multi-environment.md § The web UI): the checked projects' tiles, with
// the name of one or the count of several, the amber dot while an unchecked project the page reaches has work waiting on the operator, and a
// menu of the projects, where a click on a box checks or unchecks that project and a click on a name shows it alone, with Project settings… and
// Add project….
import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { TILE_COLORS } from '@volant/shared/list/workLook';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import type { ProjectChoice } from './listSlice.js';

/** A project's tile colour, hashed from its key, so every device draws it alike. */
export function projectColor(key: string): (typeof TILE_COLORS)[number] {
  let hash = 0;

  for (const char of key) {
    hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  }

  return TILE_COLORS[hash % TILE_COLORS.length]!;
}

/** A project's initials: the first letters of its name's first two words, else its first two letters, in capitals. */
export function projectInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const letters = words.length >= 2 ? [...words[0]!].slice(0, 1).concat([...words[1]!].slice(0, 1)) : [...(words[0] ?? '?')].slice(0, 2);

  return letters.join('').toUpperCase();
}

/** A project's tile: its initials on its colour. */
export function ProjectTile({ project, size, title }: { project: Pick<ProjectChoice, 'key' | 'name'>; size: 'title' | 'menu' | 'row'; title?: string }): VNode {
  return (
    <span class={`project-tile project-tile-${size} tile-${projectColor(project.key)}`} aria-hidden={title === undefined ? 'true' : undefined} title={title}>
      {projectInitials(project.name)}
    </span>
  );
}

export interface ProjectSelectorProps {
  /** The projects the page reaches, the page's own first. */
  choices: readonly ProjectChoice[];
  /** The checked projects' keys, in the menu's order. */
  checked: readonly string[];
  /** Checks or unchecks a project; the last checked one stays checked. */
  toggle(key: string): void;
  /** Checks one project alone. */
  only(key: string): void;
  /** Opens Settings at the project Settings edits; left out where Settings does not edit a checked project, on another machine or a paired device. */
  settings?: () => void;
  /** Opens Settings at New project; left out on a paired device. */
  add?: () => void;
}

/** How many checked projects' tiles the face draws before "+N". */
const FACE_TILES = 3;

/** The selector; nothing before an environment names a project. */
export function ProjectSelector({ choices, checked, toggle, only, settings, add }: ProjectSelectorProps): VNode | null {
  const [sheet, setSheet] = useState(false);
  const shown = choices.filter((one) => checked.includes(one.key));
  const current = shown[0];

  if (current === undefined) {
    return null;
  }

  const several = shown.length > 1;
  const label = several ? `${shown.length} projects` : current.name;
  const waiting = choices.some((one) => one.waiting && !checked.includes(one.key));
  const title = `${several ? `Projects: ${shown.map((one) => one.name).join(', ')}` : `Project: ${current.name}`}${waiting ? '\nAnother project has work waiting on you' : ''}`;
  const face = (opened: boolean) => [
    ...shown.slice(0, FACE_TILES).map((one) => <ProjectTile project={one} size="title" />),
    shown.length > FACE_TILES ? <span class="project-more">{`+${shown.length - FACE_TILES}`}</span> : null,
    <span class="bar-dropdown-label project-selector-name">{label}</span>,
    waiting ? <span class="project-waiting" aria-label="Another project has work waiting on you"></span> : null,
    <span class={`codicon codicon-chevron-${opened ? 'up' : 'down'}`} aria-hidden="true"></span>,
  ];
  // A phone's sheet carries its own title, so only the menu heads its rows.
  const rows = (close: () => void, headed: boolean) => [
    headed ? <div class="menu-heading">{choices.length > 1 ? 'Projects' : 'Project'}</div> : null,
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
    settings === undefined && add === undefined ? null : <div class="menu-separator" role="separator"></div>,
    settings === undefined ? null : (
      <button
        type="button"
        class="menu-row"
        role="menuitem"
        data-action="project-settings"
        onClick={() => {
          close();
          settings();
        }}
      >
        <span class="menu-gutter" aria-hidden="true">
          <span class="codicon codicon-settings-gear"></span>
        </span>
        <span class="title">Project settings…</span>
      </button>
    ),
    add === undefined ? null : (
      <button
        type="button"
        class="menu-row"
        role="menuitem"
        data-action="project-add"
        onClick={() => {
          close();
          add();
        }}
      >
        <span class="menu-gutter" aria-hidden="true">
          <span class="codicon codicon-add"></span>
        </span>
        <span class="title">Add project…</span>
      </button>
    ),
  ];

  if (isPhone()) {
    return (
      <>
        <button type="button" class="bar-dropdown project-selector" data-action="project-select" aria-haspopup="dialog" aria-expanded={sheet} title={title} aria-label={`Projects: ${label}`} onClick={() => setSheet(true)}>
          {face(false)}
        </button>
        {sheet ? (
          <ModalFrame title={choices.length > 1 ? 'Projects' : 'Project'} titleId="project-select-title" dismiss={() => setSheet(false)} escape={() => setSheet(false)} wide="start-choice-sheet" close>
            <div class="start-choice-menu project-menu" role="menu" aria-label="Projects">
              {rows(() => setSheet(false), false)}
            </div>
          </ModalFrame>
        ) : null}
      </>
    );
  }

  return (
    <Menu
      as="span"
      class="menu-anchor project-selector-anchor"
      button={(opened, open) => (
        <button type="button" class={`bar-dropdown project-selector${opened ? ' open' : ''}`} data-action="project-select" aria-haspopup="menu" aria-expanded={opened} title={title} aria-label={`Projects: ${label}`} onClick={(event) => open(event)}>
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
