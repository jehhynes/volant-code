// Where the page may start a ticket of the managing environment's row (docs/multi-environment.md § Starting a ticket in another environment):
// one rule for Start and Start with guidance…, and the row as the list draws it with them.
import type { PageHeader, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { FormField, PageAction, PageForm } from '@volant/shared/routes/workItemActionRoutes';

/** The capability an environment names when it starts another environment's ticket (`start-ticket`). */
export const START_ELSEWHERE = 'start-elsewhere';

/** The ID of Start with guidance… where it starts the ticket in another environment: `start-in:<environment ID>`. */
export const START_IN = 'start-in:';

/** An environment the ticket may start in, by its address, ID and machine name; `managing` for the managing environment, whose row it is. */
export interface StartPlace {
  readonly address: string;
  readonly id: string;
  readonly name: string;
  readonly managing: boolean;
}

/** Where a row's ticket starts: the place Start uses, and the project the ticket is of. */
export interface StartChoice {
  readonly project: string;
  readonly default: StartPlace;
}

/** One environment of the open project as the rule reads it. */
export interface ProjectEnvironment {
  readonly address: string;
  /** Its ID, from its `hello` or its pairing; null before either. */
  readonly id: string | null;
  readonly name: string;
  /** Whether commands can go to it now. */
  readonly connected: boolean;
  readonly capabilities: readonly string[];
  readonly header: PageHeader | null;
}

/** Whether an environment's header lists the source by name and kind as one it looks up one ticket of. */
function looksUp(header: PageHeader | null, source: { source: string; kind: string }): boolean {
  return header?.sources.some((group) => group.kind === source.kind && group.sources.some((one) => one.name === source.source && one.lookup === true)) === true;
}

/**
 * Where the ticket of a row of the environment `rowEnvironment` (by ID) may start, or null where only its own Start applies. The row must carry
 * `startElsewhere`, which only the managing environment gives, and every environment of the project must name that environment as its manager
 * explicitly. The places are the managing environment and each other connected environment of the project that names `start-elsewhere` and
 * looks up the row's source. Start defaults to where the ticket was last worked (`workedIn`) when that is a place, else to the managing
 * environment.
 */
export function startTargets(row: Pick<PageRow, 'workItemId' | 'startElsewhere' | 'workedIn'>, rowEnvironment: string | null, environments: readonly ProjectEnvironment[]): StartChoice | null {
  const elsewhere = row.startElsewhere;
  const manager = environments[0]?.header?.project?.managedBy ?? null;
  const project = environments[0]?.header?.project?.key ?? null;

  if (elsewhere === undefined || row.workItemId === null || manager === null || project === null || rowEnvironment !== manager || environments.some((one) => (one.header?.project?.managedBy ?? null) !== manager)) {
    return null;
  }

  const managing = environments.find((one) => one.id === manager);
  const peers = environments.filter((one) => one.id !== null && one.id !== manager && one.connected && one.capabilities.includes(START_ELSEWHERE) && looksUp(one.header, elsewhere));

  if (managing === undefined || peers.length === 0) {
    return null;
  }

  const place = (one: ProjectEnvironment): StartPlace => ({ address: one.address, id: one.id!, name: one.name, managing: one.id === manager });
  const places = [place(managing), ...peers.map(place)];
  const chosen = places.find((one) => !one.managing && one.id === row.workedIn) ?? places[0]!;

  return { project, default: chosen };
}

/** The place Start and Start with guidance… start the ticket in, the default; null without a choice, or for another control or place. */
export function placeOf(choice: StartChoice | undefined, id: string): StartPlace | null {
  if (choice === undefined) {
    return null;
  }

  return id === 'start' || id === 'start-with-guidance' || id === `${START_IN}${choice.default.id}` ? choice.default : null;
}

/** The playbook choice's first value, which leaves the playbook to triage in the environment that starts the ticket. */
export const byTriage = (name: string): string => `Chosen by triage in ${name}`;

/**
 * Start with guidance…'s form where it starts the ticket in another environment, `place`: the playbook, left to that environment's triage unless
 * the operator chooses one of the row's, and guidance.
 */
export function startForm(place: StartPlace, guided: PageForm | null, shown: string | null): PageForm {
  const text: FormField = guided?.fields.find((field) => field.kind === 'text') ?? { kind: 'text', key: 'text', text: null };
  const offered = guided?.fields.find((field) => field.kind === 'choice');
  const playbooks = offered?.kind === 'choice' ? offered.values : shown === null ? [] : [shown];
  const choice: FormField[] = playbooks.length === 0 ? [] : [{ kind: 'choice', key: 'choice', label: 'Playbook', value: byTriage(place.name), values: [byTriage(place.name), ...playbooks] }];

  return {
    question: `Start in ${place.name}`,
    subtitle: null,
    detail: `${place.name} looks the ticket up and starts it while it is still assigned to you. Volant Code adds your guidance to the end of the session's prompt.`,
    action: 'Start',
    danger: false,
    clear: null,
    fields: [...choice, text],
  };
}

/** What a pending start of the row's ticket shows on it: where it goes and whether its answer was lost. */
export interface PendingOnRow {
  readonly machine: string;
  readonly unknown: boolean;
}

/** The pending start's line, on its row and as the list's notice. */
export const pendingText = (machine: string, ref: string | null, unknown: boolean): string =>
  unknown ? `Start${ref === null ? '' : ` of ${ref}`} in ${machine}: outcome unknown; asking again.` : `Starting${ref === null ? '' : ` ${ref}`} in ${machine}…`;

/** The row's controls that start its ticket, which a pending start of it withholds. */
const starts = (action: PageAction): boolean => action.id === 'start' || action.id === 'start-with-guidance' || action.id.startsWith(START_IN);

/**
 * The managing environment's row with where its ticket starts: while a start of its ticket is pending, no control starts it and its third
 * line says first where the start went; otherwise, with a choice, Start's tooltip names its place and Start with guidance… goes there too. No
 * control offers the other places (operator decision 2026-12-12 in docs/multi-environment.md).
 */
export function withStarts<R extends PageRow>(row: R, choice: StartChoice | null, pending: PendingOnRow | null): R & { startIn?: StartChoice; startTitle?: string } {
  if (pending !== null) {
    return { ...row, main: row.main === 'start' ? null : row.main, actions: row.actions.filter((action) => !starts(action)), details: [{ text: pendingText(pending.machine, null, pending.unknown), title: null, tone: pending.unknown ? 'warning' : 'dim' }, ...row.details] };
  }

  if (choice === null) {
    return row;
  }

  // Start with guidance… takes another place's form when that is not the row's own environment.
  const actions = choice.default.managing ? row.actions : row.actions.map((action): PageAction => (action.id === 'start-with-guidance' ? { ...action, id: `${START_IN}${choice.default.id}`, form: startForm(choice.default, action.form, row.startElsewhere?.shown ?? null) } : action));

  return { ...row, actions, startIn: choice, startTitle: `Starts in ${choice.default.name}` };
}
