/**
 * The list's search of work done before its Done list: the page filters the rows it has, and asks the server only when the operator widens
 * the searched range past them.
 */
import type { Link, Ticket } from '@volant/domain/model';
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import type { Store } from '../db/store.js';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import type { WorkActions } from '../work-item-actions/workActions.js';
import { listedRow, pageRow, searchText } from './readModel.js';
import type { PageRow, ReadModel } from './readModel.js';
import { doneSince } from './rows.js';
import type { RowTarget } from './rowTarget.js';
import { workItemViews } from './snapshot.js';
import type { Snapshot, SnapshotInputs, WorkItemView } from './snapshot.js';

/** The most rows a search answers when the page names no limit; the page says there are more. */
export const SEARCH_LIMIT = 100;

export interface DoneSearchResult {
  /** The matching Done rows, newest first, each in a band named by its month, such as `October 2026`. */
  rows: PageRow[];
  /** Whether more rows matched than the limit. */
  more: boolean;
  /** The epoch milliseconds back to which every matching row is in `rows`. */
  through: number;
}

/** The words of a search, in lower case; a row matches when its search text holds every one. */
export function searchWords(text: string): string[] {
  return text.toLocaleLowerCase().split(/\s+/).filter((word) => word !== '');
}

/** An older Done row's band: its month, such as `October 2026`. */
export function monthBand(doneAt: number): string {
  return new Date(doneAt).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

/**
 * Searches Done rows from a time up to the start of the snapshot's Done list. The search texts of a range are read once per snapshot, because
 * each change to the store builds a new one, so the searches as the operator types filter them in memory; only matches get a whole view.
 */
export class DoneSearch {
  #texts: { snapshot: Snapshot; since: number; until: number; entries: Array<{ id: number; text: string }> } | null = null;

  /** `harnesses` show each found work item's sessions, `linkKinds` name its links, and its rows offer those of `actions` that apply. */
  constructor(
    private readonly harnesses: HarnessDeclarations,
    private readonly linkKinds: LinkKinds,
    private readonly actions: WorkActions,
  ) {}

  /** Every row of the range matches an empty `text`. `shows` keeps the work items of the projects the page shows, before the limit counts them. */
  search(store: Store, snapshot: Snapshot, inputs: SnapshotInputs, text: string, since: number, windows: string, shows: (workItemId: number) => boolean = () => true, limit = SEARCH_LIMIT): DoneSearchResult {
    const words = searchWords(text);
    const until = doneSince(inputs.now);

    if (since >= until) {
      return { rows: [], more: false, through: since };
    }

    const matched: number[] = [];

    for (const entry of this.#entries(store, snapshot, since, until)) {
      if (words.every((word) => entry.text.includes(word)) && shows(entry.id)) {
        matched.push(entry.id);

        if (matched.length > limit) {
          break;
        }
      }
    }

    const { views } = workItemViews(store, inputs, this.harnesses, store.work.workItemsAmong(matched.slice(0, limit)));
    const order = new Map(matched.map((id, index) => [id, index]));
    const more = matched.length > limit;

    views.sort((a, b) => order.get(a.id)! - order.get(b.id)!);

    const oldest = views.at(-1);

    return {
      rows: views.map((item) => this.#row(snapshot, inputs, item, windows)),
      more,
      through: more && oldest !== undefined ? (oldest.doneAt ?? oldest.createdAt) : since,
    };
  }

  /** The current list for a command on `target`'s row: with that row added when it is a Done work item from before the Done list, which the page shows too. */
  listFor<T extends { model: Pick<ReadModel, 'groups'>; snapshot: Snapshot }>(current: T, target: RowTarget, store: Store, inputs: SnapshotInputs, windows: string): Pick<T, 'snapshot'> & { model: Pick<ReadModel, 'groups'> } {
    const { model, snapshot } = current;
    const found = 'workItemId' in target && listedRow(model, target) === null ? store.work.workItem(target.workItemId) : null;

    if (found === null || found.status !== 'done') {
      return current;
    }

    const { views } = workItemViews(store, inputs, this.harnesses, [found]);
    const rows = views.map((item) => this.#row(snapshot, inputs, item, windows));

    return {
      model: { groups: model.groups.map((group) => (group.key === 'done' ? { ...group, rows: [...group.rows, ...rows] } : group)) },
      snapshot: { ...snapshot, workItems: [...snapshot.workItems, ...views] },
    };
  }

  #row(snapshot: Snapshot, inputs: SnapshotInputs, item: WorkItemView, windows: string): PageRow {
    return pageRow(snapshot, item, 'done', inputs.now, windows, monthBand(item.doneAt ?? item.createdAt), this.linkKinds, this.actions);
  }

  #entries(store: Store, snapshot: Snapshot, since: number, until: number): Array<{ id: number; text: string }> {
    const kept = this.#texts;

    if (kept !== null && kept.snapshot === snapshot && kept.since === since && kept.until === until) {
      return kept.entries;
    }

    const entries = store.work.doneSearchEntries(since, until).map((entry) => {
      const shown = {
        status: 'done' as const,
        name: entry.name,
        playbook: entry.playbook,
        moved: entry.ticket.adhocKey !== null && entry.first,
        ticket: entry.ticket as Ticket,
        links: entry.links.map((target) => ({ target }) as Link),
        worktrees: entry.branches.map((branch) => ({ branch }) as WorkItemView['worktrees'][number]),
      };

      return { id: entry.id, text: searchText(shown, 'done', snapshot, this.linkKinds).toLocaleLowerCase() };
    });

    this.#texts = { snapshot, since, until, entries };

    return entries;
  }
}
