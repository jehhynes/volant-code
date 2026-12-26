import { NEEDS } from '@volant/shared/routes/pageEvents';
import type { PageEvents } from '../page/pageEvents.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { listsWorkItem } from '../read-model/rowTarget.js';
import { needsIcon, needsMessage, newlyNeeding } from './needs.js';

export interface NeedsAlertsDeps {
  /** The projects the page that holds `key` shows, whose work items alone it is told of (`PageScopes.projectsOf`); every project's without it. */
  projectsOf?(key: string): readonly string[];
  /** The connected pages, and their events, which carry a page its needs-you messages as `needs`. */
  pageEvents: Pick<PageEvents, 'notify' | 'pages'>;
}

/**
 * Says when a work item starts needing the operator, compared build by build: every connected page is sent the needs-you messages of its
 * projects, and shows them as its device's switches say. The server shows none itself and there is no push, so a device with no page open
 * shows nothing (operator decision 2026-12-13).
 */
export class NeedsAlerts {
  /** The build the last alerts were worked out from; null before the first, which announces nothing. */
  private announced: Snapshot | null = null;

  constructor(private readonly deps: NeedsAlertsDeps) {}

  /** Announces the work items that need the operator in `snapshot` and did not in the build before. */
  published(snapshot: Snapshot): void {
    const found = newlyNeeding(this.announced, snapshot).flatMap((item) => (!listsWorkItem(snapshot, item.id) ? [] : [{ workItemId: item.id, project: item.ticket.project, message: needsMessage(item), ...needsIcon(item) }]));

    this.announced = snapshot;

    if (found.length === 0) {
      return;
    }

    for (const page of this.deps.pageEvents.pages()) {
      const shown = this.deps.projectsOf?.(page);
      const items = found.filter((item) => shown === undefined || shown.includes(item.project)).map(({ project: _project, ...sent }) => sent);

      if (items.length > 0) {
        this.deps.pageEvents.notify(page, NEEDS, { items });
      }
    }
  }
}
