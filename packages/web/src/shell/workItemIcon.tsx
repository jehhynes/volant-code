// The icon that stands for a work item wherever the page shows one or goes to one: the codicons briefcase (operator decision 2026-12-12). A
// source's logo, a work item's own tile and a harness's mark still say which kind of work item it is.
import type { VNode } from 'preact';

/** The codicon for a work item. */
export const WORK_ITEM_ICON = 'briefcase';

/** The work item codicon, hidden from assistive technology, since the control it sits in names the work item. */
export function WorkItemIcon({ class: name }: { class?: string }): VNode {
  return <span class={`codicon codicon-${WORK_ITEM_ICON}${name === undefined ? '' : ` ${name}`}`} aria-hidden="true"></span>;
}
