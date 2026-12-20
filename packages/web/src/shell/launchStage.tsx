import type { ComponentChildren, VNode } from 'preact';

/**
 * The New session screen's stage (newSession.css), which New session, a pool ticket's start and a not-started work item's Agent tab draw above
 * their draft's composer: its heading, a muted line under it, and what the draft shows before its composer, such as New session's project tiles.
 */
export function LaunchStage({ title, sub = '', children }: { title: string; sub?: string; children?: ComponentChildren }): VNode {
  return (
    <div class="new-session-stage new-session-pane">
      <div class="new-session-hero">
        <h2 class="new-session-title">{title}</h2>
        {sub === '' ? null : <p class="new-session-sub">{sub}</p>}
      </div>
      {children}
    </div>
  );
}
