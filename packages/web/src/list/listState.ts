import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { createContext } from 'preact';
import { t } from '../language/pageTexts.js';
import type { StartChoice } from './startTargets.js';


/** The longest menu label for a link; a longer one is cut with an ellipsis and shown whole in its tooltip. */
export const LINK_LABEL_MAX = 48;

/** A project as its tile draws it: its key, its name, and the color and abbreviation its settings set, if any. */
export interface ProjectLook {
  readonly key: string;
  readonly name: string;
  readonly color?: string | undefined;
  readonly abbreviation?: string | undefined;
}

/**
 * A row of the merged list (multi-environment.md § The page and its environments): another environment's row names that environment by its
 * address and its ID; the page's own environment's names none.
 */
export type ListRow = Readonly<PageRow> & {
  readonly environment?: string;
  readonly environmentId?: string;
  /** The name of the environment that runs it, while the list holds more than one environment's rows. */
  readonly environmentName?: string;
  /** That environment's icon, beside its name. */
  readonly environmentIcon?: EnvironmentIcon;
  /** Its project, whose tile starts its second line while several projects are checked. */
  readonly shownProject?: ProjectLook;
  /** Where the managing environment's row may start its ticket, when another environment may (startTargets.ts). */
  readonly startIn?: StartChoice;
};

/**
 * A row's key in the list: `item:<work item ID>`, or a pool ticket's `ticket:<ticket ID>`, for the page's own environment; another
 * environment's puts its ID before the number, as `item:<environment ID>/<work item ID>`.
 */
export function rowKey(row: Pick<ListRow, 'workItemId' | 'ticketId' | 'environmentId'>): string {
  const before = row.environmentId === undefined ? '' : `${row.environmentId}/`;

  return row.workItemId !== null ? `item:${before}${row.workItemId}` : `ticket:${before}${row.ticketId ?? ''}`;
}

/** The key its pool ticket's row had, for the row of a work item; null for a row with no ticket History. */
export const poolRowKey = (row: Pick<ListRow, 'history' | 'environmentId'>): string | null => (row.history === null ? null : rowKey({ ...row, workItemId: null, ticketId: row.history.ticketId }));

/** The key of a work item's row in the environment with `environmentId`, null for the page's own (`rowKey`). */
export function itemRowKey(workItemId: number, environmentId: string | null = null): string {
  return `item:${environmentId === null ? '' : `${environmentId}/`}${workItemId}`;
}

/** The source a row's ticket came from, as the filter tells sources apart: by project and name. */
export function rowSource(row: Pick<PageRow, 'source' | 'sourceKind' | 'project'>): string {
  return `${row.project ?? ''} ${row.source ?? row.sourceKind}`;
}

/** The keys a filter of the list keeps on this device, as a JSON array; null for none, or a value that is not an array of keys. */
export function savedKeys(text: string | null): readonly string[] | null {
  try {
    const kept = JSON.parse(text ?? 'null') as unknown;

    return Array.isArray(kept) && kept.length > 0 && kept.every((one) => typeof one === 'string') ? (kept as string[]) : null;
  } catch {
    return null;
  }
}

/** A row's title as its tooltip gives it: the title, with the ticket's title under it while the work item has a name. */
export function titleTooltip(row: { title: string; sourceTitle?: string | undefined }): string {
  return row.sourceTitle === undefined ? row.title : `${row.title}\n${t('list.row.ticketTitle.label', { title: row.sourceTitle })}`;
}

/** The groups the list shows collapsed until the operator opens them. */
export const COLLAPSED_GROUPS: readonly string[] = ['done', 'snoozed'];
/** Where the page keeps the operator's open or closed choice per group. */
export const GROUPS_KEY = 'volant.groups';
/** Where the page keeps whether the list shows ticket and link numbers on this device: '1'. */
export const ITEM_NUMBERS_KEY = 'volant.showItemNumbers';
/** Where the page keeps whether the list's rows leave out their projects' tiles on this device: '0'. */
export const PROJECT_BADGES_KEY = 'volant.showProjectBadges';

/** The collapsed groups: `COLLAPSED_GROUPS`, then each choice kept under `GROUPS_KEY`, `{<group>: open}`; a kept value that does not read is ignored. */
export function collapsedGroups(kept: string | null): Set<string> {
  const collapsed = new Set(COLLAPSED_GROUPS);
  let choices: unknown = null;

  try {
    choices = JSON.parse(kept ?? 'null');
  } catch {
    choices = null;
  }

  if (choices !== null && typeof choices === 'object' && !Array.isArray(choices)) {
    for (const [group, open] of Object.entries(choices)) {
      if (open === true) {
        collapsed.delete(group);
      } else if (open === false) {
        collapsed.add(group);
      }
    }
  }

  return collapsed;
}

/** The Done bands open until the operator closes them: Today and Yesterday; the older bands start closed. */
export const openBands = (): readonly string[] => [`done:${t('common.today.label')}`, `done:${t('common.yesterday.label')}`];

/** Whether a band shows its rows: the operator's choice this page load, else `openBands`. */
export function bandOpen(key: string, bands: ReadonlyMap<string, boolean>): boolean {
  return bands.get(key) ?? openBands().includes(key);
}

/** What the heads read of the list: whether a row's control runs, so the row's controls wait. */
export interface ListShown {
  readonly acting: boolean;
}

/** The list's `ListShown`, which the list feature gives the trees its row menus are drawn in (`rowControls`). */
export const ListShownContext = createContext<ListShown>({ acting: false });

/** The URL of a row's ticket (`ticket`) or of its link by index, or null when the row has no such link. */
export function rowLink(row: PageRow, which: string): string | null {
  if (which === 'ticket') {
    return row.url === '' ? null : row.url;
  }

  return /^\d+$/.test(which) ? (row.links[Number(which)]?.url ?? null) : null;
}
