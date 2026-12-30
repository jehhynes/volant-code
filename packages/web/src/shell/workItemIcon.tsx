// The icon that stands for a work item, the codicons briefcase, for a place where no more specific icon fits. A control whose action has its own
// icon shows that icon, and a title that its place already names as a work item's has no icon (operator decision 2026-12-29).
import type { VNode } from 'preact';

/** The work item codicon, hidden from assistive technology, since the control it sits in names the work item. */
export function WorkItemIcon({ class: name }: { class?: string }): VNode {
  return <span class={`codicon codicon-briefcase${name === undefined ? '' : ` ${name}`}`} aria-hidden="true"></span>;
}
