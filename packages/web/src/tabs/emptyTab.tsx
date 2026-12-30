// What the panel shows with no tab open: the logo, with a button for Changes and Files while the work item has them.
import type { VNode } from 'preact';
import { VolantMark } from '../shell/emptyState.js';
import type { TabKind, TabView } from './tabs.js';

/** The buttons' icons, by the tab each opens. */
const ICONS: Readonly<Record<string, string>> = { changes: 'diff-multiple', files: 'files' };

/** The empty panel, with a button for each of `tabs` that has one. */
function EmptyPanel({ tabs }: { tabs: readonly TabView[] }): VNode {
  const offered = tabs.filter((one) => one.id in ICONS);

  return (
    <div class="empty-pane no-tab">
      <VolantMark class="no-tab-mark" />
      {offered.length === 0 ? null : (
        <div class="no-tab-buttons">
          {offered.map((one) => (
            <button key={one.id} type="button" class="dialog-button" data-action={`open-${one.id}`} onClick={() => one.choose()}>
              <span class={`codicon codicon-${ICONS[one.id]}`} aria-hidden="true"></span>
              {one.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The empty panel's kind, which has no tab: the column's fallback where no other applies. `tabs` gives the work item's tabs, closed or not. */
export function emptyKind(tabs: () => readonly TabView[]): TabKind {
  return { id: 'empty', tabs: () => [], shows: () => true, pane: { Pane: () => <EmptyPanel tabs={tabs()} /> }, open: () => false, route: () => ({ t: null }) };
}
