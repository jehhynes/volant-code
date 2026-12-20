import type { VNode } from 'preact';
import { LaunchStage } from './launchStage.js';
import { WorkItemIcon } from './workItemIcon.js';

/**
 * The conversation pane with no work item open: centered, saying so, and offering the first work item waiting on you in Blocked on you, as F8
 * would open it; while the page connects, that it connects.
 */
export function renderNoWorkItem(connected: boolean, next: { workItemId: number; title: string } | null, open: (workItemId: number) => void): VNode {
  return (
    <div class="empty-pane">
      {connected ? <p class="empty">No work item open.</p> : renderConnecting()}
      {connected && next !== null ? (
        <button type="button" class="dialog-button primary empty-pane-next" data-action="select" data-work-item={String(next.workItemId)} data-tip={`Open ${next.title}`} onClick={() => open(next.workItemId)}>
          <WorkItemIcon />
          <span class="empty-pane-label">Open {next.title}</span>
        </button>
      ) : null}
    </div>
  );
}

/** In an empty pane or list while the page connects: that it connects, with a spinner. */
export function renderConnecting(): VNode {
  return (
    <p class="empty" aria-busy="true">
      <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span> Connecting to the server…
    </p>
  );
}

/** A pool ticket's start draft's pane, in the conversation's place: the New session screen's stage. */
export function renderPoolStartPane(): VNode {
  return <LaunchStage title="Not picked yet" />;
}
