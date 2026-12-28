import { backgroundCounts, failedAtTriage, ownPrompt, retries, openReview } from '../list/group.js';
import type { Approval, Session, SessionMode, Ticket, Triage, WorkItem, WorkItemStatus, Harness } from '../model.js';
import { isSession } from '../sources/builtInSources.js';
import { playbookRefusal } from '../settings/playbook.js';
import type { Playbook } from '../settings/playbook.js';
import type { NewWorkItem, Outcome, StatusPatch } from './domain.js';
import { runReset } from './approval.js';
import type { GatePlaybooks, RunResetChanges } from './approval.js';
import { TURN_ENDED } from './observation.js';
import { inTurn } from '../harnesses/models.js';
import { TURN_IN_PROGRESS } from './starts.js';
import { trimmed } from './adhoc.js';
import type { ModelPreference, ModelRef } from '@volant/shared/models';

/**
 * The operator's commands on a work item: Start, Retry, Reopen, Mark done, New session in this work item… and a reply in an earlier session. Each
 * transition takes the records it declares and the event, and returns a refusal or the changes its store module writes, with the status writes of
 * the status area.
 */

export type WorkItemCommandEvent =
  | { type: 'mark-done'; workItemId: number }
  | { type: 'reopen'; workItemId: number }
  /** Retries a failed work item from the step that failed; `harness` runs a setup it retries in that harness instead of its playbook's. */
  | { type: 'retry'; workItemId: number; harness?: Harness }
  /** `guidance` is added to the task session's prompt; `playbook` replaces triage's choice; `prompt` replaces an ad-hoc one. */
  | { type: 'start'; workItemId: number; guidance?: string | null; playbook?: string | null; prompt?: string | null; choice?: ModelPreference | null; mode?: SessionMode | null }
  /**
   * Change start… on a queued work item that never had a session: the playbook, guidance, model choice and mode its start runs with, each
   * as the page sends it whole, so null or blank clears it.
   */
  | { type: 'change-start'; workItemId: number; playbook: string | null; guidance: string | null; choice: ModelPreference | null; mode: SessionMode | null }
  /**
   * New session in this work item… on the web page: a new session of the work item, in its folder, with `prompt`, the
   * operator's first message, as its prompt; in `harness`, else its latest session's; with `model`, a model of `harness`'s, else the model it
   * would start with otherwise. `afterStop`: sent again once the sessions in a turn it stopped ended, so a session in a turn again refuses it.
   * `carried`: a handoff to another harness, which also stops the work item's own sessions that have not ended, in any state, and records what
   * it carried to `label`, the harness's label.
   */
  | { type: 'item-session'; workItemId: number; prompt: string; harness?: Harness; model?: ModelRef; effort?: string; speed?: string; permissionMode?: string; mode?: SessionMode; afterStop?: true; carried?: Carried }
  /** The operator's reply in an earlier session of the work item: it becomes the work item's session before the reply is sent to it. */
  | { type: 'pick-session'; workItemId: number; sessionId: string };

/** What a handoff to another harness carried: the target harness's label, and how many messages of about how many tokens. */
export interface Carried {
  label: string;
  messages: number;
  tokens: number;
}

/** The operator's text, such as Start's guidance or a comment, trimmed, or null when blank. */
export function textOf(text: string | null | undefined): string | null {
  return text?.trim() || null;
}

/** Start's edited prompt, trimmed, when it differs from the work item's own prompt (an ad-hoc work item's), else null. */
export function editedPrompt(item: Pick<WorkItem, 'playbook' | 'taskPrompt'> | null, prompt: string | null | undefined): string | null {
  const text = textOf(prompt);

  return text === null || item === null || text === ownPrompt(item)?.trim() ? null : text;
}

/** Why a command that needs an open work item is refused: it does not exist, or it is done; null when it is open. */
export function openRefusal(item: Pick<WorkItem, 'status'> | null, workItemId: number): string | null {
  return item === null ? `Unknown work item ${workItemId}.` : item.status === 'done' ? 'The work item is done.' : null;
}

/**
 * Why a work item cannot be reopened, or null: it must be done, its ticket's latest work item with no open one, and its ticket not
 * claimed by another environment, whose work the scheduler would not start.
 */
export function reopenRefusal(item: Pick<WorkItem, 'id' | 'status'>, ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[], ticket: Pick<Ticket, 'claimKey'>): string | null {
  if (item.status !== 'done') {
    return 'The work item is not done.';
  }

  if (ticketItems.some((other) => other.id > item.id || other.status !== 'done')) {
    return 'Only the latest work item of a ticket with no open work item can be reopened.';
  }

  return ticket.claimKey == null ? null : "Another environment claims the ticket's assignment.";
}

/** Mark done: an open work item becomes done as the operator's, through the status area's done write. */
export function markedDone(item: Pick<WorkItem, 'id' | 'status'> | null, event: Extract<WorkItemCommandEvent, { type: 'mark-done' }>): Outcome<{ done: number }> {
  const refused = openRefusal(item, event.workItemId);

  return refused !== null || item === null ? { refused: refused ?? `Unknown work item ${event.workItemId}.` } : { changes: { done: item.id } };
}

export interface StartRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'playbook' | 'taskPrompt'> | null;
  /** The work item's ticket, whose source and project decide the playbooks a start may choose; null with no work item. */
  ticket: Pick<Ticket, 'source' | 'project'> | null;
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name' | 'project'>>;
}

/** What Start writes before it queues the work item: the guidance, the playbook and an edited prompt. */
export interface StartChanges {
  workItem: { id: number; patch: Partial<NewWorkItem> };
}

/**
 * Start queues an unstarted work item with the operator's guidance, in the playbook the start draft chose, or triage's when it chose none. An
 * edited prompt of a work item without a playbook is kept as its prompt, which every later start runs; one of a playbook's work item replaces
 * the playbook's template for its next task session only. A mode chosen is kept for the next session, which its start reads and clears. The
 * focus stays as triage set it.
 */
export function start({ item, ticket, playbooks }: StartRecords, event: Extract<WorkItemCommandEvent, { type: 'start' }>): Outcome<StartChanges> {
  const refused = openRefusal(item, event.workItemId);

  if (refused !== null || item === null || ticket === null) {
    return { refused: refused ?? `Unknown work item ${event.workItemId}.` };
  }

  if (item.status !== 'unstarted') {
    return { refused: 'The work item is not waiting for Start.' };
  }

  const prompt = editedPrompt(item, event.prompt);
  const own = ownPrompt(item) !== null;

  const chosen = event.playbook ?? null;
  const playbook = playbookRefusal(item.playbook, ticket.source, chosen, ticket.project, playbooks);

  if (playbook !== null) {
    return { refused: playbook };
  }

  const choice = event.choice == null || Object.keys(event.choice).length === 0 ? null : event.choice;

  return { changes: { workItem: { id: item.id, patch: { guidance: textOf(event.guidance), playbook: chosen ?? item.playbook, startChoice: choice, ...(event.mode == null ? {} : { mode: event.mode }), ...(own ? (prompt === null ? {} : { taskPrompt: prompt }) : { startPrompt: prompt }) } } } };
}

export interface ChangeStartRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'playbook' | 'guidance' | 'startChoice' | 'mode'> | null;
  /** The work item's ticket, whose source and project decide the playbooks it may run; null with no work item. */
  ticket: Pick<Ticket, 'source' | 'project'> | null;
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name' | 'project'>>;
  /** How many sessions the work item had, a setup session among them. */
  sessions: number;
}

/** Why Change start… is refused once the work item left the queue or had a session, as when the scheduler started it first. */
export const START_CHANGE_LATE = 'It started before your change; its session runs as it was.';

/** What Change start… writes, and the choices it changed for History, each left out when it stayed; null for nothing changed. */
export interface ChangeStartChanges {
  patch: Pick<NewWorkItem, 'playbook' | 'guidance' | 'startChoice' | 'mode'> & Partial<Pick<NewWorkItem, 'startPrompt'>>;
  changed: { playbook?: string | null; guidance?: string | null; choice?: ModelPreference | null; mode?: SessionMode | null } | null;
}

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

/**
 * Change start…: a queued work item that never had a session takes the playbook, guidance, model choice and mode its start runs with, staying
 * where it is in the queue. Another playbook discards Start's edited prompt, so the new playbook's template runs. Refused once it left the queue
 * or had a session, so a session that started meanwhile runs as it was.
 */
export function changeStart({ item, ticket, playbooks, sessions }: ChangeStartRecords, event: Extract<WorkItemCommandEvent, { type: 'change-start' }>): Outcome<ChangeStartChanges> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  if (item.status !== 'queued' || sessions > 0) {
    return { refused: START_CHANGE_LATE };
  }

  const refused = playbookRefusal(item.playbook, ticket.source, event.playbook, ticket.project, playbooks);

  if (refused !== null) {
    return { refused };
  }

  const playbook = event.playbook ?? item.playbook;
  const patch = {
    playbook,
    guidance: textOf(event.guidance),
    startChoice: event.choice == null || Object.keys(event.choice).length === 0 ? null : event.choice,
    mode: event.mode ?? null,
    ...(playbook === item.playbook ? {} : { startPrompt: null }),
  };
  const changed = {
    ...(patch.playbook === item.playbook ? {} : { playbook: patch.playbook }),
    ...(same(patch.startChoice, item.startChoice) ? {} : { choice: patch.startChoice }),
    ...(same(patch.mode, item.mode) ? {} : { mode: patch.mode }),
    ...(patch.guidance === item.guidance ? {} : { guidance: patch.guidance }),
  };

  return { changes: { patch, changed: Object.keys(changed).length === 0 ? null : changed } };
}

export interface RetryRecords {
  /** `session`: it is a session work item (`isSession`). */
  item: (Pick<WorkItem, 'id' | 'status'> & { session: boolean }) | null;
  /** The work item's latest session, or null. */
  latest: Pick<Session, 'kind' | 'state'> | null;
  /** Whether the work item's ticket has a worktree linked. */
  worktree: boolean;
  /** The work item's latest triage, or null. */
  triage: Pick<Triage, 'error'> | null;
}

/** What Retry does next: start a standalone session, triage again, queue, or start setup in the harness the operator chose. */
export type RetryNext = { next: 'start' | 'triage' | 'queue' } | { next: 'setup'; harness: Harness };

/** Why Retry in another harness is refused: only setup, whose session takes none of its playbook's launch options, runs in another harness. */
export const SETUP_ONLY = 'Only worktree setup retries in another harness.';

/**
 * a work item that failed at triage triages again; any other failure, or a blocked setup, queues it, so its next start runs setup, the
 * approved prompt or the task session, as before it failed; a standalone session starts again at once. A setup retried in another harness
 * starts at once, as New session in this work item… does. Its playbook, approval, guidance and readiness stay.
 */
export function retry({ item, latest, worktree, triage }: RetryRecords, event: Extract<WorkItemCommandEvent, { type: 'retry' }>): Outcome<RetryNext> {
  const refused = openRefusal(item, event.workItemId);

  if (refused !== null || item === null) {
    return { refused: refused ?? `Unknown work item ${event.workItemId}.` };
  }

  if (!retries({ ...item, sessions: latest === null ? [] : [latest] })) {
    return { refused: 'The work item has not failed.' };
  }

  if (latest !== null && latest.state !== 'ended') {
    return { refused: 'The work item has an active session.' };
  }

  if (event.harness !== undefined) {
    return latest?.kind !== 'setup' || worktree || failedAtTriage({ ...item, triage }) ? { refused: SETUP_ONLY } : { changes: { next: 'setup', harness: event.harness } };
  }

  if (item.session) {
    return { changes: { next: 'start' } };
  }

  return { changes: { next: failedAtTriage({ ...item, triage }) ? 'triage' : 'queue' } };
}

/** What Reopen clears of a done work item besides its status, error and queue time. */
const DONE_CLEARED = { doneAt: null, doneReason: null, arrivedAt: null, warning: null, unassignedAt: null } as const satisfies Partial<NewWorkItem>;

export interface ReopenRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'playbook' | 'taskPrompt'> | null;
  /** The work items of its ticket, and the ticket; empty and null with no work item. */
  ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[];
  ticket: Pick<Ticket, 'claimKey' | 'source'> | null;
  /** Its latest session, or null. */
  latest: Pick<Session, 'id' | 'kind' | 'state' | 'outcome'> | null;
  /** Its latest task session, or null. */
  task: Pick<Session, 'id' | 'reports'> | null;
  approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null;
  playbooks: GatePlaybooks;
}

/** What Reopen writes: how the latest session ended, cleared, the status with the approval a turn holds, and the run reset. */
export interface ReopenChanges {
  session: { id: string; patch: Pick<Session, 'outcome' | 'outcomeDetail'> } | null;
  status: StatusPatch;
  approval?: 'pending';
  reset: RunResetChanges;
}

/**
 * a done work item opens where its work stands: running while its task session is in a turn, `in-review` for an approval that
 * waited when it became done, else `finished`, or `running` for a session work item; without a task session it waits for Start, or for
 * triage. A turn holds that approval. Any other approval goes with the run reset.
 */
export function reopen({ item, ticketItems, ticket, latest, task, approval, playbooks }: ReopenRecords, event: Extract<WorkItemCommandEvent, { type: 'reopen' }>): Outcome<ReopenChanges> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const refused = reopenRefusal(item, ticketItems, ticket);

  if (refused !== null) {
    return { refused };
  }

  // An outcome such as `stopped` from before the work item was done would keep its next turn end from settling it.
  const session = latest !== null && latest.outcome !== null && latest.outcome !== 'opened' ? { id: latest.id, patch: { outcome: null, outcomeDetail: null } } : null;
  const turnEnded = latest !== null && (TURN_ENDED.includes(latest.state) || latest.state === 'ended');
  const kept = latest?.kind === 'task' && approval?.state === 'kept';
  const status: WorkItemStatus = isSession(item, ticket) ? (task === null ? 'unstarted' : kept && turnEnded ? 'in-review' : 'running') : latest?.kind !== 'task'
    ? item.playbook !== null || item.taskPrompt !== null ? 'unstarted' : 'triaging'
    : turnEnded ? (kept ? 'in-review' : 'finished') : 'running';

  return {
    changes: {
      session,
      status: { status, ...DONE_CLEARED, error: null, queuedAt: null },
      ...(kept && !turnEnded ? { approval: 'pending' as const } : {}),
      reset: runReset({ item, playbooks, approval, task }, kept),
    },
  };
}

export interface ItemSessionRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'playbook'> | null;
  /** The work items of its ticket, and the ticket; empty and null with no work item. */
  ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[];
  ticket: Pick<Ticket, 'claimKey'> | null;
  /** The work item's approval, which a done work item kept for Reopen; null for none. */
  approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null;
  /** The harness of the work item's latest session, else the one its next session starts in. */
  harness: Harness;
  /** The work item's sessions, its current session last; another work item's of the same ticket are its own (multi-environment.md § Requirements this changes). */
  itemSessions: readonly (Pick<Session, 'id' | 'workItemId' | 'state' | 'kind' | 'reports'> & { stateDetail?: string | null })[];
  playbooks: GatePlaybooks;
}

/** What New session in this work item… starts; for a done work item, what its return to In progress clears. */
export interface ItemSessionChanges {
  prompt: string;
  harness: Harness;
  model: ModelRef | null;
  /** The effort and speed chosen with the model; null for the inherited ones. */
  effort: string | null;
  speed: string | null;
  /** The new session's mode, kept on the work item for it (`workItems.mode`); null for its harness's setting. */
  mode: SessionMode | null;
  /** For a done work item: the run reset, written before the start, and what its return to In progress clears. */
  reopened: { patch: Partial<NewWorkItem>; reset: RunResetChanges } | null;
  /** `pending` when the new session's run holds the work item's approval, so a run that ends without a report returns to it; else null. */
  approval: 'pending' | null;
  /** The work item's sessions in a turn, which Stop ends before the new session starts; none to start it now. */
  stop: Pick<Session, 'id' | 'workItemId'>[];
}

/**
 * The statuses in which New session in this work item… and a handoff to another harness would cut across work the server runs: triage, the
 * queue and setup. An approval does not refuse them: the new session holds the approval while it runs, as a session the operator resumes does.
 */
export const NO_ITEM_SESSION: ReadonlySet<WorkItemStatus> = new Set(['triaging', 'queued', 'setup']);

export const ITEM_SESSION_STATUS = 'Wait until the work item has started.';

export const CARRIED_SESSION_STATUS = 'The work item cannot continue on another harness while it is triaging, queued or setting up a worktree.';

export const IN_TURN_AGAIN = 'A session of this work item is in a turn again since it was stopped, so no new session started.';

export const RUNS_AGAIN = 'A session of this work item runs again since it was stopped, so no new session started.';

/**
 * New session in this work item…: another session of the work item, started at once with the operator's first message as its prompt, in the
 * folder its sessions run in. It becomes the work item's session; its earlier sessions stay, and a reply in one makes it current again. A session of the work item in a
 * turn is stopped first; another work item's of the same ticket keeps running, as Stop does, so none is left running where the page cannot answer it; the new session starts once it ended. A work item not started starts with it, as Start would, but at once and without its playbook's prompt; a done one returns to In
 * progress, as Reopen would, so only the latest work item of its ticket does. Neither starts while another environment claims the ticket's assignment.
 * The new session holds the approval the work item awaits, or the one the stopped run held: the approval stays pending, and a run that ends
 * without a new report returns the work item to it, with Approve offered again, as after the operator resumes a session.
 * A handoff to another harness (`carried`) is the same, but also stops the work item's own sessions that have not ended.
 */
export function itemSession({ item, ticketItems, ticket, approval, harness, itemSessions, playbooks }: ItemSessionRecords, event: Extract<WorkItemCommandEvent, { type: 'item-session' }>): Outcome<ItemSessionChanges> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const prompt = event.prompt.trim();

  if (prompt === '') {
    return { refused: 'Write the first message of the new conversation.' };
  }

  if (NO_ITEM_SESSION.has(item.status)) {
    return { refused: event.carried === undefined ? ITEM_SESSION_STATUS : CARRIED_SESSION_STATUS };
  }

  if (item.status === 'done') {
    const refused = reopenRefusal(item, ticketItems, ticket);

    if (refused !== null) {
      return { refused };
    }
  } else if (item.status === 'unstarted' && ticket.claimKey != null) {
    return { refused: "Another environment claims the ticket's assignment." };
  }

  // A handoff to another harness ends the work item's own session in any state, since its CLI may continue by itself, as after a usage limit.
  const sessions = itemSessions.filter((one) => one.workItemId === item.id);
  // A child's background work alone, such as a CI watch, goes on beside the new session.
  const runs = (one: (typeof sessions)[number]) => (one.kind === 'child' ? inTurn(one.state, backgroundCounts(one) !== null) : TURN_IN_PROGRESS.includes(one.state));
  const stop = sessions.filter((one) => runs(one) || (event.carried !== undefined && one.state !== 'ended')).map(({ id, workItemId }) => ({ id, workItemId }));

  if (stop.length > 0 && event.afterStop === true) {
    return { refused: sessions.some(runs) ? IN_TURN_AGAIN : RUNS_AGAIN };
  }

  // A stopped run that held the approval returns the work item to it, and the new session holds it again.
  const held = item.status === 'done' ? approval?.state === 'kept' : openReview(item, approval);
  const task = sessions.filter((one) => one.kind === 'task').at(-1) ?? null;
  const reopened = item.status === 'done' ? { patch: { ...DONE_CLEARED }, reset: runReset({ item, playbooks, approval, task }, held) } : null;

  return { changes: { prompt, harness: event.harness ?? harness, model: event.model == null ? null : trimmed(event.model), effort: textOf(event.effort), speed: textOf(event.speed), mode: event.mode ?? null, reopened, approval: held ? 'pending' : null, stop } };
}

export interface PickSessionRecords {
  item: Pick<WorkItem, 'id' | 'status'> | null;
  /** The work item's sessions, its current session last. */
  sessions: readonly Pick<Session, 'id' | 'kind' | 'shortId' | 'currentAt' | 'startedAt' | 'state'>[];
  approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null;
  /** Why the named session takes no message from the page, as its view says; null when it takes one. */
  refusesMessages: string | null;
}

/**
 * What a reply in an earlier session writes: the session's `currentAt`, and the sessions for History; null when it is current already or a
 * child session. `run`:
 * the session is in a turn, so the work item runs again, as when its turn started, holding its approval (`pending`) while it awaits one.
 * `settle`: the work item runs for the session it replaces while the picked one's turn has ended, so it settles as at the picked one's turn end.
 */
export type PickSessionChanges = { session: { id: string; currentAt: number }; picked: string; previous: string; run: { approval: 'pending' | null } | null; settle: boolean } | null;

export const PICK_SESSION_STATUS = 'A reply cannot go to an earlier session while the work item is triaging, queued or setting up a worktree.';

export const SETUP_READ_ONLY = 'An earlier setup session is read-only.';

/**
 * A reply in an earlier session makes it the work item's session: it becomes the latest by `currentAt`, so every rule that reads the work
 * item's latest session follows it. Refused while the work item is triaging, queued or setting up a worktree, for a setup session, and for a
 * session that takes no message. The session it replaces is never stopped here; the end rule releases it once its turn ends. A picked session
 * in its turn moves the work item as its turn's start would have, had it been current.
 */
export function pickSession({ item, sessions, approval, refusesMessages }: PickSessionRecords, event: Extract<WorkItemCommandEvent, { type: 'pick-session' }>, now: number): Outcome<PickSessionChanges> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const session = sessions.find((one) => one.id === event.sessionId);

  if (session === undefined) {
    return { refused: `Session ${event.sessionId} is not a session of the work item.` };
  }

  const current = sessions.at(-1)!;

  // A reply in a child session goes to it and leaves its parent current.
  if (current.id === session.id || session.kind === 'child') {
    return { changes: null };
  }

  if (NO_ITEM_SESSION.has(item.status)) {
    return { refused: PICK_SESSION_STATUS };
  }

  if (session.kind === 'setup') {
    return { refused: SETUP_READ_ONLY };
  }

  if (refusesMessages !== null) {
    return { refused: refusesMessages };
  }

  // Above the current session's, so a session that started in the same millisecond does not stay current.
  const currentAt = Math.max(now, (current.currentAt ?? current.startedAt) + 1);

  // A session still in its turn, whose turn start its work item did not follow while it was replaced, moves it as that start would have.
  const inTurn = TURN_IN_PROGRESS.includes(session.state);
  const run = inTurn && (item.status === 'blocked' || item.status === 'finished') ? { approval: null } : inTurn && item.status === 'in-review' && approval !== null ? { approval: 'pending' as const } : null;

  // A work item running for the session it replaces follows the picked one, whose turn has ended; the reply's resume runs it again.
  const settle = !inTurn && item.status === 'running';

  return { changes: { session: { id: session.id, currentAt }, picked: session.shortId ?? session.id, previous: current.shortId ?? current.id, run, settle } };
}
