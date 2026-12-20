// Where the page may start a ticket of the managing environment's row (docs/multi-environment.md § Starting a ticket in another environment):
// the rule Start and its start draft follow, and the row as the list draws it with them.
import type { PageHeader, PageRow } from '@volant/shared/routes/listHeaderRoutes';

/** The capability an environment names when it starts another environment's ticket (`start-ticket`). */
export const START_ELSEWHERE = 'start-elsewhere';

/** An environment the ticket may start in, by its address, ID and machine name; `managing` for the managing environment, whose row it is. */
export interface StartPlace {
  readonly address: string;
  readonly id: string;
  readonly name: string;
  readonly managing: boolean;
}

/** The capability an environment names when its `start-ticket` takes a model choice. */
export const START_CHOICE = 'start-choice';

/** Where a row's ticket may start: the place Start uses by default, every place that can take it, the others with why not, and the project. */
export interface StartChoice {
  readonly project: string;
  readonly default: StartPlace;
  /** Every environment that can take the ticket, the managing one first. */
  readonly places: readonly StartPlace[];
  /** Each other environment of the project that cannot take it now, with the first reason that applies. */
  readonly refused: readonly { readonly id: string; readonly name: string; readonly reason: string }[];
  /** Why the ticket starts only in its managing environment, a reason of the ticket's or the project's; null otherwise. */
  readonly only: string | null;
  /** The places that take a model choice with the start (`start-choice`), by ID. */
  readonly choosing: readonly string[];
}

/** One environment of the row's project as the rule reads it. */
export interface ProjectEnvironment {
  readonly address: string;
  /** Its ID, from its `hello` or its pairing; null before either. */
  readonly id: string | null;
  readonly name: string;
  /** Whether commands can go to it now. */
  readonly connected: boolean;
  readonly capabilities: readonly string[];
  readonly header: PageHeader | null;
  /** The managing environment its definition of the project names; null when left out. */
  readonly managedBy: string | null;
}

/** Whether an environment's header lists the source by name and kind, in the row's project, as one it looks up one ticket of. */
function looksUp(header: PageHeader | null, source: { source: string; kind: string }, project: string): boolean {
  return header?.sources.some((group) => group.kind === source.kind && group.sources.some((one) => one.name === source.source && one.lookup === true && (one.project === undefined || one.project === project))) === true;
}

/**
 * Where the ticket of a row of the environment `rowEnvironment` (by ID) may start; null where the question does not arise: a row that is not a
 * work item of the managing environment, or a project the page reaches in one environment. The places are the managing environment and each
 * other environment of the project that is connected, names `start-elsewhere` and looks up the row's source; the row must carry
 * `startElsewhere`, which only the managing environment gives, and every environment must name that environment as its manager explicitly.
 * Start defaults to where the ticket was last worked (`workedIn`) when that is a place, else to the managing environment.
 */
export function startTargets(row: Pick<PageRow, 'workItemId' | 'startElsewhere' | 'workedIn' | 'onlyHere'>, rowEnvironment: string | null, project: string, environments: readonly ProjectEnvironment[]): StartChoice | null {
  const elsewhere = row.startElsewhere;
  const named = environments.map((one) => one.managedBy);
  const manager = named.find((one) => one !== null && environments.some((each) => each.id === one)) ?? null;
  const managing = environments.find((one) => one.id === manager);

  if (row.workItemId === null || environments.length < 2 || manager === null || managing === undefined || rowEnvironment !== manager) {
    return null;
  }

  const place = (one: ProjectEnvironment): StartPlace => ({ address: one.address, id: one.id ?? one.address, name: one.name, managing: one === managing });
  const others = environments.filter((one) => one !== managing);
  const leftOut = environments.filter((one) => one.managedBy !== manager).map((one) => one.name);
  const only = leftOut.length > 0 ? `${leftOut.join(', ')} ${leftOut.length === 1 ? 'does' : 'do'} not name the managing environment` : elsewhere === undefined ? (row.onlyHere ?? 'Its source cannot start it elsewhere') : null;
  const why = (one: ProjectEnvironment): string | null =>
    one.id === null || !one.connected ? 'Offline' : !one.capabilities.includes(START_ELSEWHERE) ? 'Needs a newer Volant Code' : !looksUp(one.header, elsewhere!, project) ? `Cannot look up ${elsewhere!.source} tickets` : null;
  const peers = only === null ? others.filter((one) => why(one) === null) : [];
  const places = [place(managing), ...peers.map(place)];
  // Every other environment of the project shows in the Environment chip, the ones that cannot take the ticket disabled with why.
  const refused = others.flatMap((one) => ((reason) => (reason === null ? [] : [{ id: one.id ?? one.address, name: one.name, reason }]))(only ?? why(one)));
  const chosen = places.find((one) => !one.managing && one.id === row.workedIn) ?? places[0]!;

  return { project, default: chosen, places, refused, only, choosing: peers.filter((one) => one.capabilities.includes(START_CHOICE)).map((one) => one.id!) };
}

/** The playbook choice's first value, which leaves the playbook to triage in the environment that starts the ticket. */
export const byTriage = (name: string): string => `Chosen by triage in ${name}`;

/** The row's controls that start its ticket, which a start out for it withholds. */
const starts = (action: { id: string }): boolean => action.id === 'start';

/**
 * The managing environment's row with where its ticket starts: while a start of its ticket is out to `starting`, no control starts it and its
 * third line says first where the start went; otherwise, with a choice, Start's tooltip names its default place, and its start draft's
 * Environment chip offers the others; no control names each place (operator decision 2026-12-12 in docs/multi-environment.md).
 */
export function withStarts<R extends PageRow>(row: R, choice: StartChoice | null, starting: string | null): R & { startIn?: StartChoice } {
  if (starting !== null) {
    return { ...row, main: row.main === 'start' ? null : row.main, actions: row.actions.filter((action) => !starts(action)), details: [{ text: `Starting in ${starting}…`, title: null, tone: 'dim' }, ...row.details] };
  }

  if (choice === null) {
    return row;
  }

  return { ...row, startIn: choice };
}
