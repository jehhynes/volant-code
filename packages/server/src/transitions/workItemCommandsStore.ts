import type { WorkQueries } from '../db/work.js';
import { turnFailed } from '@volant/domain/sentence';
import type { QueueWait, Ticket, WorkItem, Harness } from '@volant/domain/model';
import type { StartKind } from '@volant/domain/harnesses/detection';
import type { Applied } from '@volant/domain/transitions/domain';
import { itemHarness, queueWaits } from '@volant/domain/transitions/starts';
import { freshRefusal, liveWorktree, permissionStartRefusal, queueRecords, queuedItem, startSession } from './startsStore.js';
import type { QueueStore, StartContext, StartStore } from './startsStore.js';
import { block, endHeldSessions, endRun, markDone, queue, restoreApproval, setStatus, settled, waitsOnChildren } from './statusStore.js';
import type { ChildResultQueries } from '../db/childResults.js';
import type { SettleContext, SettledStore, StatusContext, StatusStore } from './statusStore.js';
import type { Session } from '@volant/domain/model';
import { QUESTION_CARD, openReview } from '@volant/domain/list/group';
import { isSession } from '@volant/domain/sources/builtInSources';
import { changeStart, itemSession, markedDone, pickSession, reopen, retry, start } from '@volant/domain/transitions/workItemCommands';
import type { WorkItemCommandEvent } from '@volant/domain/transitions/workItemCommands';
import type { RunResetChanges } from '@volant/domain/transitions/approval';
import type { CommandFact } from '@volant/domain/transitions/commandHistory';
import type { StopEvent, StopSession } from '@volant/domain/transitions/sessionStop';
import type { StartSession } from '@volant/domain/transitions/sessionStart';
import { preference } from '@volant/domain/transitions/sessionStart';

/** What the operator's commands on a work item read and write. */
export interface CommandStore extends StartStore {
  work: StartStore['work'] & QueueStore['work'] & Pick<WorkQueries, 'workItemsForTicket' | 'deleteApproval'>;
  sessions: StartStore['sessions'] & QueueStore['sessions'];
}

/** The ticket of a work item that exists, which the store's foreign key guarantees. */
function ticketOf(store: Pick<CommandStore, 'work'>, item: WorkItem): Ticket {
  const ticket = store.work.ticket(item.ticketId);

  if (ticket === null) {
    throw new Error(`Work item ${item.id} has no ticket ${item.ticketId}.`);
  }

  return ticket;
}

/** Start: writes the guidance, playbook and prompt it returns and queues the work item; returns the refusal, or null. */
export function applyStart(store: CommandStore, context: Pick<StartContext, 'now' | 'playbooks'>, event: Extract<WorkItemCommandEvent, { type: 'start' }>): string | null {
  const item = store.work.workItem(event.workItemId);
  const outcome = start({ item, ticket: item === null ? null : ticketOf(store, item), playbooks: context.playbooks }, event);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  store.work.updateWorkItem(outcome.changes.workItem.id, outcome.changes.workItem.patch);
  queue(store, context.now, outcome.changes.workItem.id);
  return null;
}

/**
 * Change start…: writes the choices of a queued work item that never had a session, in one write with the check, and records those it changed;
 * the work item keeps its place in the queue.
 */
export function applyChangeStart(store: CommandStore, context: Pick<StartContext, 'playbooks'>, event: Extract<WorkItemCommandEvent, { type: 'change-start' }>): Applied<CommandFact> {
  const item = store.work.workItem(event.workItemId);
  const outcome = changeStart({ item, ticket: item === null ? null : ticketOf(store, item), playbooks: context.playbooks, sessions: item === null ? 0 : store.sessions.sessionsFor(item.id).length }, event);

  if ('refused' in outcome) {
    return outcome;
  }

  store.work.updateWorkItem(event.workItemId, outcome.changes.patch);
  return { made: null, fact: outcome.changes.changed === null ? null : { type: 'start-changed', ...outcome.changes.changed } };
}

/**
 * Why setup cannot start now in `harness`, by what the queue would wait for, or null: Retry in another harness starts at once, so it is
 * refused where the queue would hold the start; Retry queues it instead.
 */
function setupWait(store: CommandStore, context: StartContext, item: WorkItem, harness: Harness): string | null {
  const queued = queuedItem(store, item, harness);

  if (queued.ticket.claimKey != null) {
    return "Another environment claims the ticket's assignment. Retry to queue setup.";
  }

  // The chosen harness was checked as a manual start's (harnessRefusal), which a Signed out or Checking harness passes.
  const wait = queueWaits(queueRecords(store, context.settings.sessions.concurrency, context.playbooks, {}), queued, context.now)[0];
  const why: Record<QueueWait['kind'], string> = {
    slot: 'All session slots are in use.',
    playbook: "All of its playbook's session slots are in use.",
    session: 'A session of this work item is in a turn.',
    snoozed: 'The ticket is snoozed.',
    blockers: 'The ticket has open blockers.',
    limit: 'That harness is at a usage limit.',
    harness: 'That harness is not ready.',
  };

  return wait === undefined ? null : `${why[wait.kind]} Retry to queue setup.`;
}

/**
 * Retry: starts a standalone session again, triages again, queues, or starts setup in the chosen harness unless it refuses; returns the refusal, or null.
 */
export function applyRetry(
  store: CommandStore,
  context: StartContext & Pick<HarnessRefusals, 'harnessRefusal'> & { actions: { push(action: StartSession | StopSession): void } },
  event: Extract<WorkItemCommandEvent, { type: 'retry' }>,
): string | null {
  const item = store.work.workItem(event.workItemId);
  const outcome = retry(
    {
      item: item === null ? null : { ...item, session: isSession(item, ticketOf(store, item)) },
      latest: item === null ? null : (store.sessions.sessionsFor(item.id).at(-1) ?? null),
      worktree: item !== null && liveWorktree(store.work, context.isFolder, item.ticketId) !== null,
      triage: item === null ? null : (store.work.triagesFor(item.id).at(-1) ?? null),
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome.refused;
  }

  switch (outcome.changes.next) {
    case 'start': {
      // A session work item starts again at once, in its own harness, as a manual start.
      const refused = context.harnessRefusal(itemHarness(context.settings, context.playbooks, item!));

      if (refused !== null) {
        return refused;
      }

      startSession(store, context, item!);
      break;
    }
    case 'setup': {
      const refused = context.harnessRefusal(outcome.changes.harness) ?? setupWait(store, context, item!, outcome.changes.harness);

      if (refused !== null) {
        return refused;
      }

      startSession(store, context, item!, null, outcome.changes.harness);
      break;
    }
    case 'triage':
      setStatus(store, context.now, event.workItemId, { status: 'triaging', error: null });
      break;
    case 'queue':
      queue(store, context.now, event.workItemId);
      break;
  }

  return null;
}

/**
 * Writes a run reset (`runReset`): drops the approval and widens the latest task session's reports as it says. A done check left from the
 * last run, as one of a session a later one replaced, no longer settles the new run.
 */
function writeRunReset(store: CommandStore, workItemId: number, reset: RunResetChanges): void {
  for (const session of store.sessions.sessionsFor(workItemId)) {
    store.sessions.endDoneCheck(session.id);
  }

  if (reset.dropApproval) {
    store.work.deleteApproval(workItemId);
  }

  if (reset.reports !== null) {
    store.sessions.updateSession(reset.reports.sessionId, { reports: reset.reports.reports });
  }
}

/** Reopen: clears how the latest session ended, resets the run and writes the status Reopen returns; returns the refusal, or null. */
export function applyReopen(store: CommandStore, context: Pick<StartContext, 'now' | 'playbooks'>, event: Extract<WorkItemCommandEvent, { type: 'reopen' }>): string | null {
  const item = store.work.workItem(event.workItemId);
  const sessions = item === null ? [] : store.sessions.sessionsFor(item.id);
  const outcome = reopen(
    {
      item,
      ticketItems: item === null ? [] : store.work.workItemsForTicket(item.ticketId),
      ticket: item === null ? null : ticketOf(store, item),
      latest: sessions.at(-1) ?? null,
      task: sessions.filter((one) => one.kind === 'task').at(-1) ?? null,
      approval: item === null ? null : store.work.approval(item.id),
      playbooks: context.playbooks,
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome.refused;
  }

  const { session, status, approval, reset } = outcome.changes;

  if (session !== null) {
    store.sessions.updateSession(session.id, session.patch);
  }

  writeRunReset(store, event.workItemId, reset);
  setStatus(store, context.now, event.workItemId, status, approval);
  return null;
}

/** Mark done: the status area's done write, for an open work item; returns the refusal, or null. */
export function applyMarkDone(store: StatusStore, context: StatusContext, event: Extract<WorkItemCommandEvent, { type: 'mark-done' }>): string | null {
  const outcome = markedDone(store.work.workItem(event.workItemId), event);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  markDone(store, context, outcome.changes.done, 'operator', null);
  return null;
}

/** What New session in this work item… asks of the harnesses: why the chosen harness cannot take an interactive session now, or null. */
export interface HarnessRefusals {
  harnessRefusal(harness: Harness, kind?: StartKind): string | null;
}

/** Stop as the page sends it, for a session in a turn New session in this work item… ends first: asks its harness to stop it, or why not. */
export interface ItemSessionStops {
  stop(event: StopEvent): string | null;
}

/**
 * New session in this work item…: starts the session the transition asks for in the chosen harness, unless that harness refuses, at once
 * whatever the queue would wait for, since the operator asked for it. While a session of the ticket is in a turn it stops each with Stop
 * instead, once every refusal has been checked, and starts nothing: the caller sends the event again, with `afterStop`, once they ended. A
 * done work item's run reset is written before the start, whose contract reads the review gate, and its return to In progress after it; the
 * start's refusals are checked before either (`freshRefusal`).
 */
export function applyItemSession(store: CommandStore, context: StartContext & HarnessRefusals & ItemSessionStops, event: Extract<WorkItemCommandEvent, { type: 'item-session' }>): Applied<CommandFact> {
  const item = store.work.workItem(event.workItemId);
  const outcome = itemSession(
    {
      item,
      ticketItems: item === null ? [] : store.work.workItemsForTicket(item.ticketId),
      ticket: item === null ? null : ticketOf(store, item),
      approval: item === null ? null : store.work.approval(item.id),
      harness: item === null ? context.settings.models.default.harness : (store.sessions.sessionsFor(item.id).at(-1)?.harness ?? itemHarness(context.settings, context.playbooks, item)),
      itemSessions: item === null ? [] : store.sessions.sessionsFor(item.id),
      playbooks: context.playbooks,
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome;
  }

  const { prompt, harness, model, effort, speed, mode, reopened, approval, stop } = outcome.changes;
  const permissionMode = event.permissionMode;
  // A handoff to another harness stops a working session first, so it takes only a Ready harness.
  const refused = context.harnessRefusal(harness, event.carried === undefined ? 'manual' : 'continue')
    ?? permissionStartRefusal(context, harness, permissionMode)
    ?? freshRefusal(store, context, item!, harness, preference(model, effort, speed));

  if (refused !== null) {
    return { refused };
  }

  if (stop.length > 0) {
    for (const session of stop) {
      const why = context.stop({ type: 'stop', workItemId: session.workItemId, sessionId: session.id });

      if (why !== null) {
        return { refused: `${event.carried === undefined ? 'The session in a turn' : 'The session'} cannot be stopped, so no new session started: ${why}` };
      }
    }

    return { made: { workItemId: event.workItemId, stopping: stop.map((session) => session.id) }, fact: { type: 'item-session-stopping' } };
  }

  // The mode chosen for this session waits on the work item for its start, which takes it (workItems.mode).
  if (mode !== null) {
    store.work.updateWorkItem(item!.id, { mode });
  }

  if (reopened !== null) {
    writeRunReset(store, event.workItemId, reopened.reset);
  }

  const sessionId = startSession(store, context, store.work.workItem(item!.id)!, { prompt, harness, model, effort, speed, ...(permissionMode === undefined ? {} : { permissionMode }) });

  if (reopened !== null) {
    store.work.updateWorkItem(event.workItemId, reopened.patch);
  }

  // The start's status change clears the approval's state, so the approval the new run holds is set after it. A start that failed at once
  // returns the work item to that approval with the cause, as a start that fails later does (startFailed).
  if (sessionId !== null && approval !== null) {
    store.work.setApprovalState(event.workItemId, approval);
  } else if (approval !== null) {
    restoreApproval(store, context.now, event.workItemId, store.work.workItem(event.workItemId)!.error);
  }

  const carried = event.carried === undefined || sessionId === null ? null : ({ type: 'continued', harness: event.carried.label, model: model === null ? '' : 'id' in model ? model.id : model.follow, messages: event.carried.messages, tokens: event.carried.tokens } as const);

  return { made: sessionId === null ? null : { workItemId: event.workItemId, sessionId }, fact: carried };
}

/** What a reply in an earlier session reads and writes: the status area's store, and the child results its settlement waits on. */
export type PickStore = StatusStore & SettledStore & { results: Pick<ChildResultQueries, 'pending'> };

/**
 * A reply in an earlier session: makes it the work item's session, then applies the end rule to the work item's sessions, which releases the
 * session it replaced once that one's turn has ended; one in a turn runs on, and its turn's end releases it. `refusesMessages` is why the session
 * takes no message, from its harness's view.
 */
export function applyPickSession(store: PickStore, context: StatusContext & SettleContext & { refusesMessages(session: Session): string | null }, event: Extract<WorkItemCommandEvent, { type: 'pick-session' }>): Applied<CommandFact> {
  const item = store.work.workItem(event.workItemId);
  const sessions = item === null ? [] : store.sessions.sessionsFor(item.id);
  const named = sessions.find((one) => one.id === event.sessionId);
  const outcome = pickSession({ item, sessions, approval: item === null ? null : store.work.approval(item.id), refusesMessages: named === undefined ? null : context.refusesMessages(named) }, event, context.now);

  if ('refused' in outcome) {
    return outcome;
  }

  if (outcome.changes === null) {
    return { made: null, fact: null };
  }

  const { session, picked, previous, run, settle } = outcome.changes;

  // The current session is not released, so a release its replacement left pending, such as a held session's until it idles past the limit, is
  // canceled; one already running ends it, and the reply then resumes it.
  store.sessions.updateSession(session.id, { currentAt: session.currentAt, currents: [...(named?.currents ?? []), session.currentAt], ...(named?.releasing === true && !named.released ? { releasing: false } : {}) });

  // As a turn's start after its end: an outcome or done check from before no longer settles the work item. The reply is new work for a
  // session whose turn has ended too, so its done report, superseded by a later session or from a run since reopened, or its stop no longer
  // decides its next turn's end; a failure stays, shown until a resume runs a turn.
  const cleared = run !== null || named?.outcome === 'done' || named?.outcome === 'stopped';

  if (cleared) {
    store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
    store.sessions.endDoneCheck(session.id);
  }

  if (run !== null) {
    setStatus(store, context.now, event.workItemId, { status: 'running', error: null }, run.approval ?? undefined);
  }

  if (settle && item !== null && named !== undefined) {
    settleOnPicked(store, context, item, cleared ? { ...named, outcome: null, outcomeDetail: null } : named);
  }

  endHeldSessions(store, context, event.workItemId);
  return { made: { workItemId: event.workItemId, sessionId: session.id }, fact: { type: 'session-picked', session: picked, previous } };
}

/**
 * A work item running for the session a reply replaced follows the picked one, whose turn has ended, as observeState and ended settle it at
 * that turn's or process's end: a failed turn or session blocks it with why, so a resume the reply cannot make leaves that failure shown, not
 * the replaced session's run. A question card's wait, a child still working or its result waiting, or a session work item's successful end
 * without a report, leaves it running, as a turn end does.
 */
function settleOnPicked(store: PickStore, context: StatusContext & SettleContext, item: WorkItem, picked: Session): void {
  const cause = picked.state === 'failed' ? turnFailed(picked.stateDetail) : picked.outcome === 'failed' ? picked.outcomeDetail : null;

  if (item.unassignedAt !== null) {
    markDone(store, context, item.id, 'unassigned', null);
  } else if (cause === null && (picked.stateDetail === QUESTION_CARD || waitsOnChildren(store, item.id, picked.id))) {
    return;
  } else if (openReview(item, store.work.approval(item.id))) {
    restoreApproval(store, context.now, item.id, cause);
  } else if (cause !== null) {
    block(store, context.now, item.id, cause);
  } else if (!settled(store, context, item).staysOpen) {
    endRun(store, context.now, item.id, picked, picked.state !== 'ended');
  }
}
