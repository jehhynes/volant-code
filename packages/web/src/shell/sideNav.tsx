// The navigation a view draws in the list's column in the work items' place, Settings' and Server's, with Settings' styles (settings.css):
// its entries, the page shown marked; on a phone a list whose entries each open their page as a screen of its own, with a chevron.
import type { ComponentChildren, VNode } from 'preact';

/** The navigation, named `label`, with `foot` under it, as Settings' Save bar on a phone. */
export function SideNav({ label, foot = null, children }: { label: string; foot?: ComponentChildren; children: ComponentChildren }): VNode {
  return (
    <div class="settings-nav-pane">
      <nav class="settings-nav" aria-label={label}>
        {children}
      </nav>
      {foot}
    </div>
  );
}

/** An entry: its label and marks (`children`), `current` while its page shows; `kind` adds a class, as Settings' groups. */
export function SideNavEntry({ kind = '', current, expanded, data, onClick, children }: { kind?: string; current: boolean; expanded?: boolean | undefined; data?: Readonly<Record<string, string | undefined>>; onClick(): void; children: ComponentChildren }): VNode {
  return (
    <button type="button" class={`settings-nav-entry${kind === '' ? '' : ` ${kind}`}${current ? ' current' : ''}`} {...data} aria-current={current ? 'page' : undefined} aria-expanded={expanded} onClick={onClick}>
      {children}
      <span class="codicon codicon-chevron-right settings-drill" aria-hidden="true"></span>
    </button>
  );
}
