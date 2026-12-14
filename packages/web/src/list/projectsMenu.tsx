// The search row's Projects button (docs/multi-environment.md § The web UI): "All projects" or "N of M projects", the amber dot while an
// unchecked project the page reaches has work waiting on the operator, and a menu of the projects, where a click on a row checks or unchecks
// that project and leaves the menu open; the projects' tiles and colours.
import type { VNode } from 'preact';
import { isTileColor, TILE_COLORS } from '@volant/shared/list/workLook';
import { MenuButton, MenuRow } from '../shell/menu.js';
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

/**
 * A project's tile: its abbreviation, else its initials, on its colour, else the one its key hashes to; `label` names it to screen readers, and
 * `part` to a row's card (rowCard.tsx).
 */
export function ProjectTile({ project, size, label, part }: { project: ProjectLook; size: 'menu' | 'row'; label?: string; part?: string }): VNode {
  const color = project.color !== undefined && isTileColor(project.color) ? project.color : projectColor(project.key);

  return (
    <span class={`project-tile project-tile-${size} tile-${color}`} role={label === undefined ? undefined : 'img'} aria-hidden={label === undefined ? 'true' : undefined} aria-label={label} data-part={part}>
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
  /** Whether the list's rows show their projects' tiles on this device, which Show project badge toggles while several projects are checked. */
  badges: boolean;
  toggleBadges(): void;
}

/** Whether a project the page reaches is unchecked, and whether such a project has work waiting on the operator. */
export function projectsHidden({ choices, checked }: Pick<ProjectsMenuProps, 'choices' | 'checked'>): { hidden: boolean; waiting: boolean } {
  const hidden = choices.filter((one) => !checked.includes(one.key));

  return { hidden: hidden.length > 0, waiting: hidden.some((one) => one.waiting) };
}

/** The Projects button and its menu; nothing with fewer than two projects. */
export function ProjectsMenu({ choices, checked, toggle, badges, toggleBadges }: ProjectsMenuProps): VNode | null {
  const shown = choices.filter((one) => checked.includes(one.key));

  if (choices.length < 2) {
    return null;
  }

  const label = shown.length === choices.length ? 'All projects' : `${shown.length} of ${choices.length} projects`;
  const { waiting } = projectsHidden({ choices, checked });
  const title = `Choose which projects to show${waiting ? '\nA hidden project has work waiting on you' : ''}`;

  return (
    <MenuButton as="span" look="quiet" class={shown.length === choices.length ? '' : 'filtered'} action="project-select" title={title} name={`Projects: ${label}`} menuName="Projects" label={label} after={waiting ? <span class="project-waiting" aria-label="A hidden project has work waiting on you"></span> : null} menu="project-menu">
      {() => [
        <div class="menu-heading">Projects</div>,
        choices.map((one) => {
          const on = checked.includes(one.key);
          const last = on && shown.length === 1;

          return (
            <MenuRow
              check="box"
              checked={on}
              class="project-row"
              action="project-check"
              data={{ 'data-value': one.key, 'aria-disabled': String(last) }}
              title={last ? 'One project stays checked' : undefined}
              icon={on ? 'pass-filled' : 'circle-large'}
              lead={<ProjectTile project={one} size="menu" />}
              label={one.name}
              onClick={() => {
                if (!last) toggle(one.key);
              }}
            >
              {one.waiting && !on ? <span class="project-waiting" data-tip="Work waiting on you" aria-label="Work waiting on you"></span> : null}
            </MenuRow>
          );
        }),
        // The rows show a tile only while several projects are checked.
        shown.length < 2 ? null : [<div class="menu-separator" role="separator"></div>, <MenuRow check="box" checked={badges} action="project-badges" label="Show project badge" onClick={toggleBadges} />],
      ]}
    </MenuButton>
  );
}
