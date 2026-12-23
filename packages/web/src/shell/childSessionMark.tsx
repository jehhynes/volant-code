import type { VNode } from 'preact';

/**
 * A child session's mark: a node branching down to a second node, one mark wherever the page shows a child session. It is drawn in a
 * codicon's box, its `codicon-` class matching the codicon font's own rule, so it takes the size and color a codicon has there; no glyph has
 * that name. With a `label` it is an image of that name, else decoration.
 */
export function ChildSessionMark({ class: name, label }: { class?: string; label?: string }): VNode {
  return (
    <span class={`codicon codicon-child-session child-mark${name === undefined ? '' : ` ${name}`}`} {...(label === undefined ? { 'aria-hidden': 'true' } : { role: 'img', 'aria-label': label })}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="4.5" cy="4" r="1.8" />
        <path d="M4.5 5.8v2.7a2.5 2.5 0 0 0 2.5 2.5h2.2" />
        <circle cx="11.2" cy="11" r="1.8" />
      </svg>
    </span>
  );
}
