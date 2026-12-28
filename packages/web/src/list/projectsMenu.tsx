// The projects the list's filter offers (filterPanel.tsx), their tiles and colors, and whether a hidden one has work waiting.
import type { VNode } from 'preact';
import { isTileColor, TILE_COLORS } from '@volant/shared/list/workLook';
import type { ProjectChoice } from './listSlice.js';
import type { ProjectLook } from './listState.js';

/** A project's tile color, hashed from its key, so every device draws it alike. */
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
 * A project's tile: its abbreviation, else its initials, on its color, else the one its key hashes to; `label` names it to screen readers.
 */
export function ProjectTile({ project, size, label }: { project: ProjectLook; size: 'menu' | 'row'; label?: string }): VNode {
  const color = project.color !== undefined && isTileColor(project.color) ? project.color : projectColor(project.key);

  return (
    <span class={`project-tile project-tile-${size} tile-${color}`} role={label === undefined ? undefined : 'img'} aria-hidden={label === undefined ? 'true' : undefined} aria-label={label}>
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
