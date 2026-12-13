import type { VNode } from 'preact';
import { WorkItemIcon } from './workItemIcon.js';

/**
 * The conversation pane with no work item open: centred, saying so, and offering the first work item waiting on you in Blocked on you, as F8
 * would open it; while the page connects, that it connects.
 */
export function renderNoWorkItem(connected: boolean, next: { workItemId: number; title: string } | null, open: (workItemId: number) => void): VNode {
  return (
    <div class="empty-pane">
      <p class="empty">{connected ? 'No work item open. Choose one in the list to see its conversation.' : 'Connecting to the server…'}</p>
      {connected && next !== null ? (
        <button type="button" class="dialog-button primary empty-pane-next" data-action="select" data-work-item={String(next.workItemId)} title={next.title} onClick={() => open(next.workItemId)}>
          <WorkItemIcon />
          <span class="empty-pane-label">Open {next.title}</span>
        </button>
      ) : null}
    </div>
  );
}

/** A pool ticket's start draft's pane, in the conversation's place: what Start does with it. */
export function renderPoolStartPane(): VNode {
  return (
    <div class="empty-pane new-session-pane">
      <p class="empty">
        <b>Not picked yet.</b> Start picks it with what this draft holds.
      </p>
    </div>
  );
}

/** The list header's New session draft's pane, above its composer: what it is for. */
export function renderNewSessionPane(): VNode {
  return (
    <div class="empty-pane new-session-pane">
      <p class="empty">
        <b>New session.</b> Choose where it runs, then write its first message. With a message, Run as can queue it or keep it for you to start.
      </p>
    </div>
  );
}
