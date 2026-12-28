import { DEFAULT_SETTINGS } from '../../test/harnesses.js';
import { adhocIdentity } from '@volant/domain/sources/builtInSources';
import { Store } from '../../db/store.js';
import type { SnapshotInputs } from '../snapshot.js';
import { HARNESS_STATUSES, HARNESSES } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';
import type { LegacyPrompt } from '../../test/legacyPrompt.js';

export const T0 = Date.UTC(2026, 10, 19, 12);

export const inputs = (): SnapshotInputs => ({
  settings: DEFAULT_SETTINGS,
  keyLabels: BUILT_IN_KEY_LABELS,
  playbooks: [],
  settingsError: null,
  playbookErrors: [],
  enabled: [],
  sources: [],
  held: [],
  holder: null,
  guarded: [],
  resuming: [],
  nodeError: null,
  hookErrors: { claude: null, codex: null },
  sourceErrors: {},
  kinds: {},
  harnesses: HARNESSES,
  harnessWaits: {},
  harnessStatuses: HARNESS_STATUSES,
  now: T0,
  configDir: 'C:/cfg',
});

/** A store with one running work item: in memory, or in a new file at `path`. */
export function storeWithItem(path?: string): Store {
  if (path !== undefined) {
    migrated.write(path);
  }

  const store = path === undefined ? migrated.open() : Store.open(path);
  const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 'Built in a worker', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);

  store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: T0 } as never);

  return store;
}

export const until = async (test: () => boolean): Promise<void> => {
  for (const deadline = Date.now() + 10_000; !test(); ) {
    if (Date.now() > deadline) {
      throw new Error('timed out');
    }

    await new Promise((done) => setTimeout(done, 20));
  }
};


/** The ticket an earlier server's ticket report moved a session's ad-hoc work item onto. */
interface EarlierMove {
  source: string;
  sourceKey: string;
  ref: string;
  number?: string;
  repo: string;
  title: string;
  url: string;
  playbook: string | null;
}

/**
 * Stores what an earlier server's ticket report stored when it moved the session's ad-hoc work item onto a source's ticket in place: the
 * ticket's new identity out of the assigned state, its ad-hoc key, the playbook it named, and the event with its fact.
 */
export function moveByEarlierServer(store: Store, at: number, sessionId: string, move: EarlierMove): void {
  const session = store.sessions.session(sessionId)!;
  const item = store.work.workItem(session.workItemId)!;
  const ticket = store.work.ticket(item.ticketId)!;

  store.transaction(() => {
    store.beginEvent({ at, type: 'ticket', actor: 'session', ticketId: ticket.id, workItemId: item.id, sessionId, triageId: null }, { logWithoutChanges: true });
    store.work.updateTicket(ticket.id, { source: move.source, sourceKey: move.sourceKey, ref: move.ref, number: move.number ?? '', repo: move.repo, sourceId: null, title: move.title, url: move.url, assigned: false, pool: false, adhocKey: ticket.sourceKey });

    if (move.playbook !== null) {
      store.work.updateWorkItem(item.id, { playbook: move.playbook });
    }

    store.recordFact({ type: 'ticket-reported', source: move.source, sourceKey: move.sourceKey, playbook: move.playbook, from: { sourceKey: ticket.sourceKey, repoRoot: ticket.repoRoot } });
    store.endEvent();
  });
}

/** Stores what an earlier server's Run now stored: the schedule's queued run, on its ticket. */
export function runByEarlierServer(store: Store, at: number, name: string, playbook: string): void {
  const ticket = store.work.scheduleTicket(name)!;

  store.transaction(() => {
    store.beginEvent({ at, type: 'run-schedule', actor: 'operator', ticketId: ticket.id, workItemId: null, sessionId: null, triageId: null }, { logWithoutChanges: true });
    store.work.updateTicket(ticket.id, { arrivedAt: at });
    store.work.insertWorkItem({ ticketId: ticket.id, playbook, status: 'queued', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: at, createdAt: at, statusAt: at, readyAt: null, runStartedAt: at, arrivedAt: null, doneAt: null, doneReason: null });
    store.recordFact({ type: 'schedule-run' });
    store.endEvent();
  });
}

/** What an earlier server's task report did: queued a follow-up, added nothing for a repeat, or was refused. */
type EarlierTask = { followUp: { prompt: string; title: string; repoRoot: string } } | { repeat: true } | { refused: string };

/**
 * Stores what an earlier server's task report stored: the report on the reporting session's ticket with its kept fields, and for a queued
 * follow-up an unstarted ad-hoc ticket and work item under the next ad-hoc key, which the fact names.
 */
export function queueByEarlierServer(store: Store, at: number, sessionId: string, kept: { repo: string | null; title: string | null }, outcome: EarlierTask): void {
  const session = store.sessions.session(sessionId)!;
  const item = store.work.workItem(session.workItemId)!;

  store.transaction(() => {
    store.beginEvent({ at, type: 'report', actor: 'session', ticketId: item.ticketId, workItemId: item.id, sessionId, triageId: null }, { logWithoutChanges: true });
    let child = {};

    if ('followUp' in outcome) {
      const { prompt, title, repoRoot } = outcome.followUp;
      const key = String(Math.max(0, ...store.work.adhocKeys().map(Number)) + 1);
      const ticket = store.work.insertTicket({ ...adhocIdentity(key, repoRoot), project: 'p', ref: `#${key}`, sourceId: 'task', title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: at, lastPolledAt: null });

      store.work.insertWorkItem({ ticketId: ticket.id, model: null, playbook: null, status: 'unstarted', taskPrompt: prompt, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: at, statusAt: at, readyAt: null, runStartedAt: null, arrivedAt: null, doneAt: null, doneReason: null });
      child = { childTicketId: ticket.id, childRef: ticket.ref, childTitle: ticket.title };
    }

    if ('refused' in outcome) {
      store.refuseEvent(outcome.refused);
    }

    store.recordFact({ type: 'report', report: { kind: 'task', ...kept, ...child } });
    store.endEvent();
  });
}

/** Stores what an earlier server's question report stored: the report on the reporting session's ticket, and the question the session waited on. */
export function askByEarlierServer(store: Store, at: number, sessionId: string, text: string): void {
  const session = store.sessions.session(sessionId)!;
  const item = store.work.workItem(session.workItemId)!;

  store.transaction(() => {
    store.beginEvent({ at, type: 'report', actor: 'session', ticketId: item.ticketId, workItemId: item.id, sessionId, triageId: null }, { logWithoutChanges: true });
    store.sessions.updateSession(sessionId, { question: { id: 'q1', text } });
    store.recordFact({ type: 'report', report: { kind: 'question', text } });
    store.endEvent();
  });
}

/** A typed prompt as an earlier build logged it: its ad-hoc ticket and work item (`legacyPrompt`), and the `adhoc-created` fact History shows. */
export function promptByEarlierBuild(store: Store, at: number, legacy: LegacyPrompt): number {
  return store.transaction(() => {
    store.beginEvent({ at, type: 'adhoc', actor: 'operator', ticketId: null, workItemId: null, sessionId: null, triageId: null }, { logWithoutChanges: true });
    const id = legacyPrompt(store.work, legacy, at);
    store.recordFact({ type: 'adhoc-created' });
    store.endEvent();
    return id;
  });
}

/** The ticket an earlier server's claim report named. */
interface EarlierClaim {
  sourceKey: string;
  ref: string;
  repo: string;
  title: string;
  url: string;
}

/**
 * Stores what an earlier server's claim report stored on a GitHub ticket: the ticket's claim of the assignment `key`, or its release, with the
 * event and its fact, or only why the release was refused.
 */
export function claimByEarlierServer(store: Store, at: number, claim: EarlierClaim, key: string, report: { release?: true; refused?: string } = {}): void {
  store.transaction(() => {
    const stored = store.work.findTicket('github', claim.sourceKey);

    store.beginEvent({ at, type: 'claim', actor: 'session', ticketId: stored?.id ?? null, workItemId: null, sessionId: null, triageId: null }, { logWithoutChanges: stored !== null });

    if (report.refused === undefined) {
      const ticket = stored ?? store.work.insertTicket({ project: 'p', source: 'github', sourceKey: claim.sourceKey, ref: claim.ref, number: '', repo: claim.repo, title: claim.title, url: claim.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

      store.work.updateTicket(ticket.id, { claimKey: report.release === true ? null : key });
    } else {
      store.refuseEvent(report.refused);
    }

    store.recordFact({ type: 'claim-reported', release: report.release === true });
    store.endEvent();
  });
}
