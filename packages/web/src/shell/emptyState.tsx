import type { ComponentChildren, VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import { WorkItemIcon } from './workItemIcon.js';

/** The app's flat mark, in the color and size of its class. */
export const VolantMark = ({ class: classes }: { class: string }): VNode => (
  <svg class={classes} viewBox="0 0 64 64" aria-hidden="true">
    <path d="M32 51 C27 34 17 21 3 13 C15 15 25 21 32 33 C39 21 49 15 61 13 C47 21 37 34 32 51 Z" />
  </svg>
);

/** A large area with nothing in it: centered, the logo over what it says or offers. `extra` names its own class. */
export const EmptyPane = ({ class: extra = '', children }: { class?: string; children?: ComponentChildren }): VNode => (
  <div class={`empty-pane${extra === '' ? '' : ` ${extra}`}`}>
    <VolantMark class="empty-mark" />
    {children}
  </div>
);

/**
 * The conversation pane with no work item open: centered, the logo over a line that says so, and offering the first work item waiting on you in Blocked on you, as F8
 * would open it; while the page connects, that it connects.
 */
export function renderNoWorkItem(connected: boolean, next: { workItemId: number; title: string } | null, open: (workItemId: number) => void): VNode {
  return (
    <EmptyPane>
      {connected ? <p class="empty">{t('app.noWorkItem.empty')}</p> : renderConnecting()}
      {connected && next !== null ? (
        <button type="button" class="dialog-button primary empty-pane-next" data-action="select" data-work-item={String(next.workItemId)} data-tip={t('app.openItem.label', { title: next.title })} onClick={() => open(next.workItemId)}>
          <WorkItemIcon />
          <span class="empty-pane-label">{t('app.openItem.label', { title: next.title })}</span>
        </button>
      ) : null}
    </EmptyPane>
  );
}

/** In an empty pane or list while the page connects: that it connects, with a spinner. */
export function renderConnecting(): VNode {
  return (
    <p class="empty" aria-busy="true">
      <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span> {t('app.connection.connecting.status')}
    </p>
  );
}
