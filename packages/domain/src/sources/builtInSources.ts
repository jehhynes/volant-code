// Volant Code's built-in sources: the ad-hoc source, whose tickets New session makes, and
// schedules, with one ticket per schedule. Neither polls or is configured under `sources`. Their names are stored as a ticket's source and show in its key, its workspace file's name and `{{ticket.source}}`, so they never change; only this module names them.
import type { PlainKey } from '@volant/shared/language/texts';

/** The ad-hoc source's name. */
export const ADHOC_SOURCE = 'adhoc';
/** The schedules' source name; a schedule ticket's key is the schedule's name. */
export const SCHEDULE_SOURCE = 'schedule';

/** What shared code asks of a built-in source, which declares it rather than shared code testing its name. */
export interface BuiltInSource {
  name: string;
  /** What the list's source filter calls it. */
  label: PlainKey;
  /** Why settings.json may not hold `sources.<name>`. */
  sourcesEntry: { refused: PlainKey };
  /** Whether its tickets are keyed by their folder's name and number, such as `app 3`, rather than by their source and key. */
  folderKeys: boolean;
  /** Whether its work items without a playbook are session work items: standalone conversations, titled by their conversation. */
  sessions: boolean;
  /** Whether its tickets' work items are runs that settings' schedules make, which repeat by design. */
  scheduledRuns: boolean;
  /** Whether its work items keep the playbook they were made with, so Start offers no other. */
  fixedPlaybook: boolean;
}

const BUILT_IN: readonly BuiltInSource[] = [
  { name: ADHOC_SOURCE, label: 'list.source.adhoc.label', sourcesEntry: { refused: 'settings.check.source.adhoc.error' }, folderKeys: true, sessions: true, scheduledRuns: false, fixedPlaybook: false },
  {
    name: SCHEDULE_SOURCE,
    label: 'list.source.schedule.label',
    sourcesEntry: { refused: 'settings.check.source.schedules.error' },
    folderKeys: false,
    sessions: false,
    scheduledRuns: true,
    fixedPlaybook: true,
  },
];
const BY_NAME = new Map(BUILT_IN.map((source) => [source.name, source]));

/** Whether the work item is a session work item: one without a playbook of a source whose tickets are standalone sessions. */
export function isSession(item: { playbook: string | null }, ticket: { source: string }): boolean {
  return item.playbook === null && builtInSource(ticket.source)?.sessions === true;
}

/** The built-in sources' names, which no configured source or repository label may take. */
export const BUILT_IN_SOURCES: readonly string[] = BUILT_IN.map((source) => source.name);

/** The built-in source named `source`, or null for a configured one. */
export function builtInSource(source: string): BuiltInSource | null {
  return BY_NAME.get(source) ?? null;
}

/** The ad-hoc ticket with key `sourceKey`, as History and a workspace file name it after an earlier server moved its work to a source. */
export function adhocIdentity(sourceKey: string, repoRoot = ''): { source: string; sourceKey: string; repoRoot: string } {
  return { source: ADHOC_SOURCE, sourceKey, repoRoot };
}

/** The schedule's ticket's source and key. */
export function scheduleIdentity(name: string): { source: string; sourceKey: string } {
  return { source: SCHEDULE_SOURCE, sourceKey: name };
}

/** An ad-hoc ticket's key as rows and History show it: its folder's name and number, such as `app 3`; null for another ticket or one with no folder. */
export function folderKey(ticket: { source: string; sourceKey: string; repoRoot?: string }): string | null {
  if (builtInSource(ticket.source)?.folderKeys !== true || !ticket.repoRoot) {
    return null;
  }

  const folder = ticket.repoRoot.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || ticket.repoRoot;

  return `${folder} ${ticket.sourceKey}`;
}
