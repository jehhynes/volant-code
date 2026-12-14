// A collapsible group's head (list.css): the work items list's groups and the worktree browser's repositories.
import type { VNode } from 'preact';

export interface GroupHeadProps {
  /** The group's key, in `data-group`. */
  group: string;
  action: string;
  open: boolean;
  /** The codicon's glyph, or its class for one named by class. */
  icon: { glyph: string } | { name: string };
  title: string;
  count: number;
  countLabel: string;
  tooltip?: string;
  toggle(): void;
}

/** The button that opens or closes a group: its chevron, codicon, title and count. */
export function GroupHead({ group, action, open, icon, title, count, countLabel, tooltip, toggle }: GroupHeadProps): VNode {
  return (
    <button type="button" class="group-head" data-action={action} data-group={group} aria-expanded={open} data-tip={tooltip} onClick={toggle}>
      <span class={`codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>
      {'glyph' in icon ? (
        <span class="codicon group-icon" aria-hidden="true">{icon.glyph}</span>
      ) : (
        <span class={`codicon codicon-${icon.name} group-icon`} aria-hidden="true"></span>
      )}
      <span class="group-title">{title}</span>
      <span class={`group-count${count === 0 ? ' zero' : ''}`} aria-label={countLabel}>{count}</span>
    </button>
  );
}
