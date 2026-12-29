import { t } from '@volant/shared/language/serverTexts';
import { backgroundDetail } from '../../list/group.js';
import { describe, expect, it } from 'vitest';
import type { Playbook } from '../../settings/playbook.js';
import { changeStart, editedPrompt, itemSession, markedDone, pickSession, reopen, retry, start } from '../workItemCommands.js';
import type { PickSessionRecords } from '../workItemCommands.js';
import { commandLine } from '../commandHistory.js';
import type { ReopenRecords } from '../workItemCommands.js';

// The transitions run on records built here: no store, no harnesses, no rig.

/** A review Approve has not used. */
const REVIEW = { sending: null, approved: false };

const PLAYBOOKS = new Map<string, Pick<Playbook, 'kind' | 'name'>>([
  ['dev:develop', { kind: 'task', name: 'dev:develop' }],
  ['dev:review', { kind: 'task', name: 'dev:review' }],
  ['dev:triage', { kind: 'triage', name: 'dev:triage' }],
]);

describe('Start', () => {
  const unstarted = { id: 4, status: 'unstarted' as const, playbook: 'dev:develop', taskPrompt: null };
  const START = { type: 'start', workItemId: 4 } as const;

  it('writes the trimmed guidance and the chosen playbook, else keeps triage’s', () => {
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, guidance: '  Keep it small. ', playbook: 'dev:review' })).toEqual({
      changes: { workItem: { id: 4, patch: { guidance: 'Keep it small.', playbook: 'dev:review', startChoice: null, startPrompt: null } } },
    });
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, guidance: '   ' })).toEqual({ changes: { workItem: { id: 4, patch: { guidance: null, playbook: 'dev:develop', startChoice: null, startPrompt: null } } } });
  });

  it("keeps Start's harness and model for the task session, and none for an empty choice", () => {
    const choice = { harness: 'codex', model: { follow: 'gpt-sol' }, effort: 'high' } as const;

    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, choice })).toMatchObject({ changes: { workItem: { patch: { startChoice: choice } } } });
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, choice: {} })).toMatchObject({ changes: { workItem: { patch: { startChoice: null } } } });
  });

  it("keeps Start's mode for the next session, and leaves the one kept before when Start chooses none", () => {
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, mode: 'structured' })).toMatchObject({ changes: { workItem: { patch: { mode: 'structured' } } } });
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, START)).not.toHaveProperty('changes.workItem.patch.mode');
  });

  it('writes an edited prompt of a work item without a playbook, and keeps one of a playbook’s work item for its next task session only', () => {
    const adhoc = { ...unstarted, playbook: null, taskPrompt: 'Fix the build' };

    expect(start({ item: adhoc, ticket: { source: 'adhoc', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, prompt: 'Fix the build and the docs' })).toMatchObject({ changes: { workItem: { patch: { taskPrompt: 'Fix the build and the docs' } } } });
    // The stored prompt sent again is no edit.
    expect(start({ item: adhoc, ticket: { source: 'adhoc', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, prompt: ' Fix the build ' })).not.toHaveProperty('changes.workItem.patch.taskPrompt');
    expect(editedPrompt(adhoc, ' Fix the build ')).toBeNull();
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, prompt: ' Something else ' })).toMatchObject({ changes: { workItem: { patch: { startPrompt: 'Something else' } } } });
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, prompt: 'Something else' })).not.toHaveProperty('changes.workItem.patch.taskPrompt');
  });

  it('refuses a playbook it cannot choose, a work item that is not unstarted, a done one and an unknown one', () => {
    expect(start({ item: unstarted, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, { ...START, playbook: 'dev:triage' })).toHaveProperty('refused');
    expect(start({ item: { ...unstarted, status: 'queued' }, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, START)).toEqual({ refused: 'The work item is not waiting for "Start".' });
    expect(start({ item: { ...unstarted, status: 'done' }, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS }, START)).toEqual({ refused: 'The work item is already done.' });
    expect(start({ item: null, ticket: null, playbooks: PLAYBOOKS }, START)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('Change start…', () => {
  const queued = { id: 4, status: 'queued' as const, playbook: 'dev:develop', guidance: 'Be brief.', startChoice: { harness: 'codex' }, mode: null };
  const records = { item: queued, ticket: { source: 'github', project: 'acme' }, playbooks: PLAYBOOKS, sessions: 0 };
  const CHANGE = { type: 'change-start', workItemId: 4, playbook: 'dev:develop', guidance: 'Be brief.', choice: { harness: 'codex' }, mode: null } as const;

  it('writes every choice as sent, and names only the changed ones for History', () => {
    expect(changeStart(records, { ...CHANGE, playbook: 'dev:review', choice: { harness: 'claude', effort: 'high' }, mode: 'terminal' })).toEqual({
      changes: { patch: { playbook: 'dev:review', guidance: 'Be brief.', startChoice: { harness: 'claude', effort: 'high' }, mode: 'terminal', startPrompt: null }, changed: { playbook: 'dev:review', choice: { harness: 'claude', effort: 'high' }, mode: 'terminal' } },
    });
    // Blank guidance and an empty model choice clear them.
    expect(changeStart(records, { ...CHANGE, guidance: '  ', choice: {} })).toEqual({ changes: { patch: { playbook: 'dev:develop', guidance: null, startChoice: null, mode: null }, changed: { choice: null, guidance: null } } });
    expect(changeStart(records, CHANGE)).toMatchObject({ changes: { changed: null } });
  });

  it("discards Start's edited prompt with another playbook, and keeps it for a change of model alone", () => {
    expect(changeStart(records, { ...CHANGE, playbook: 'dev:review' })).toHaveProperty('changes.patch.startPrompt', null);
    expect(changeStart(records, { ...CHANGE, choice: { harness: 'claude' } })).not.toHaveProperty('changes.patch.startPrompt');
  });

  it('refuses once the work item left the queue or had a session, and a playbook it cannot run', () => {
    expect(changeStart({ ...records, item: { ...queued, status: 'running' } }, CHANGE)).toEqual({ refused: t('work.startChangeLate.error') });
    expect(changeStart({ ...records, sessions: 1 }, CHANGE)).toEqual({ refused: t('work.startChangeLate.error') });
    expect(changeStart(records, { ...CHANGE, playbook: 'dev:triage' })).toHaveProperty('refused');
    expect(changeStart({ ...records, item: null, ticket: null }, CHANGE)).toEqual({ refused: 'Unknown work item 4.' });
  });

  it('words the changed choices in History, with the guidance as its detail', () => {
    expect(commandLine({ type: 'start-changed', playbook: 'dev:review', choice: { harness: 'claude', model: { id: 'sonnet' }, effort: 'medium' }, guidance: 'Look at the logs.' })).toMatchObject({
      text: 'You changed how Volant Code starts the work item: as dev:review, in claude with sonnet · medium, with guidance',
      detail: 'Look at the logs.',
    });
    expect(commandLine({ type: 'start-changed', choice: null, mode: 'terminal', guidance: null })).toEqual({ category: 'you', tone: 'accent', icon: 'edit', text: "You changed how Volant Code starts the work item: with the playbook's model, in terminal mode, without guidance" });
  });
});

describe('Retry and Mark done', () => {
  const RETRY = { type: 'retry', workItemId: 4 } as const;
  const failed = { id: 4, status: 'failed' as const, session: false };
  const ended = { kind: 'setup' as const, state: 'ended' as const };
  const none = { latest: null, worktree: false, triage: null };

  it('queues a failed work item, triages one that failed at triage, and starts a standalone session again at once', () => {
    expect(retry({ item: failed, ...none }, RETRY)).toEqual({ changes: { next: 'queue' } });
    expect(retry({ item: failed, ...none, triage: { error: 'The classifier timed out.' } }, RETRY)).toEqual({ changes: { next: 'triage' } });
    expect(retry({ item: { ...failed, session: true }, ...none, triage: { error: 'x' } }, RETRY)).toEqual({ changes: { next: 'start' } });
  });

  it('queues a blocked setup whatever stopped it, and refuses another blocked work item', () => {
    const blocked = { ...failed, status: 'blocked' as const };

    for (const worktree of [false, true]) {
      expect(retry({ item: blocked, ...none, latest: ended, worktree }, RETRY)).toEqual({ changes: { next: 'queue' } });
    }

    expect(retry({ item: blocked, ...none, latest: { ...ended, kind: 'task' } }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
    expect(retry({ item: blocked, ...none, latest: { kind: 'task', state: 'idle' } }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
    expect(retry({ item: blocked, ...none }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
  });

  it('starts setup in the chosen harness only for a setup with no worktree linked', () => {
    const blocked = { ...failed, status: 'blocked' as const };

    expect(retry({ item: blocked, ...none, latest: ended }, { ...RETRY, harness: 'codex' })).toEqual({ changes: { next: 'setup', harness: 'codex' } });
    expect(retry({ item: failed, ...none, latest: ended }, { ...RETRY, harness: 'codex' })).toEqual({ changes: { next: 'setup', harness: 'codex' } });
    expect(retry({ item: blocked, ...none, latest: ended, worktree: true }, { ...RETRY, harness: 'codex' })).toEqual({ refused: t('work.setupOnly.error') });
    expect(retry({ item: failed, ...none, latest: { ...ended, kind: 'task' } }, { ...RETRY, harness: 'codex' })).toEqual({ refused: t('work.setupOnly.error') });
    expect(retry({ item: failed, ...none, latest: ended, triage: { error: 'x' } }, { ...RETRY, harness: 'codex' })).toEqual({ refused: t('work.setupOnly.error') });
  });

  it('refuses a work item that has not failed, has an active session, is done or is unknown', () => {
    expect(retry({ item: { ...failed, status: 'running' }, ...none }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
    expect(retry({ item: failed, ...none, latest: { ...ended, state: 'idle' } }, RETRY)).toEqual({ refused: 'The work item has an active session.' });
    expect(retry({ item: { ...failed, status: 'done' }, ...none }, RETRY)).toEqual({ refused: 'The work item is already done.' });
    expect(retry({ item: null, ...none }, RETRY)).toEqual({ refused: 'Unknown work item 4.' });
  });

  it('marks only an open work item done', () => {
    const MARK = { type: 'mark-done', workItemId: 4 } as const;

    expect(markedDone({ id: 4, status: 'blocked' }, MARK)).toEqual({ changes: { done: 4 } });
    expect(markedDone({ id: 4, status: 'done' }, MARK)).toEqual({ refused: 'The work item is already done.' });
    expect(markedDone(null, MARK)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('Reopen', () => {
  const REOPEN = { type: 'reopen', workItemId: 4 } as const;
  const ADHOC = { claimKey: null, source: 'adhoc' };
  const OPENED = { doneAt: null, doneReason: null, arrivedAt: null, warning: null, error: null, unassignedAt: null, queuedAt: null };

  function records(change: Partial<ReopenRecords> = {}): ReopenRecords {
    return {
      item: { id: 4, status: 'done', playbook: 'dev:develop', taskPrompt: null },
      ticketItems: [{ id: 4, status: 'done' }],
      ticket: { claimKey: null, source: 'github' },
      latest: { id: 's1', kind: 'task', state: 'idle', outcome: 'stopped' },
      task: { id: 's1', reports: ['stage', 'done', 'review', 'link'] },
      approval: null,
      playbooks: PLAYBOOKS,
      ...change,
    };
  }

  it('opens where the work stands: finished after its turn, running in a turn, waiting for a kept approval, holding it in a turn', () => {
    const kept = { dropApproval: false, reports: null };

    expect(reopen(records(), REOPEN)).toEqual({ changes: { session: { id: 's1', patch: { outcome: null, outcomeDetail: null } }, status: { status: 'finished', ...OPENED }, reset: kept } });
    expect(reopen(records({ latest: { id: 's1', kind: 'task', state: 'running', outcome: null } }), REOPEN)).toEqual({ changes: { session: null, status: { status: 'running', ...OPENED }, reset: kept } });
    expect(reopen(records({ approval: { ...REVIEW, state: 'kept' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'in-review' } } });
    expect(reopen(records({ approval: { ...REVIEW, state: 'kept' }, latest: { id: 's1', kind: 'task', state: 'running', outcome: null } }), REOPEN)).toMatchObject({ changes: { status: { status: 'running' }, approval: 'pending' } });
    // An approval not kept, as after a done report, does not wait again.
    expect(reopen(records({ approval: { ...REVIEW, state: 'none' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'finished' } } });
  });

  it('waits for Start or triage without a task session, keeps an opened outcome, and runs a session work item', () => {
    expect(reopen(records({ latest: { id: 's1', kind: 'setup', state: 'ended', outcome: 'done' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'unstarted' } } });
    expect(reopen(records({ item: { id: 4, status: 'done', playbook: null, taskPrompt: null }, latest: null, task: null }), REOPEN)).toEqual({
      changes: { session: null, status: { status: 'triaging', ...OPENED }, reset: { dropApproval: false, reports: null } },
    });
    expect(reopen(records({ latest: { id: 's1', kind: 'task', state: 'idle', outcome: 'opened' } }), REOPEN)).toMatchObject({ changes: { session: null } });
    expect(reopen(records({ item: { id: 4, status: 'done', playbook: null, taskPrompt: 'hi' }, ticket: ADHOC }), REOPEN)).toMatchObject({ changes: { status: { status: 'running' } } });
    // An earlier build's typed prompt marked done before its start has no task session, so it waits for Start, which runs its prompt.
    expect(reopen(records({ item: { id: 4, status: 'done', playbook: null, taskPrompt: 'hi' }, ticket: ADHOC, latest: null, task: null }), REOPEN)).toMatchObject({ changes: { status: { status: 'unstarted' } } });
  });

  it('restores a standalone session’s kept review first: in review after its turn, held by a turn under way', () => {
    const standalone = { id: 4, status: 'done' as const, playbook: null, taskPrompt: 'hi' };

    expect(reopen(records({ item: standalone, ticket: ADHOC, approval: { ...REVIEW, state: 'kept' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'in-review' }, reset: { dropApproval: false } } });
    expect(reopen(records({ item: standalone, ticket: ADHOC, approval: { ...REVIEW, state: 'kept' }, latest: { id: 's1', kind: 'task', state: 'running', outcome: null } }), REOPEN)).toMatchObject({ changes: { status: { status: 'running' }, approval: 'pending' } });
    expect(reopen(records({ item: standalone, ticket: ADHOC, approval: { ...REVIEW, state: 'none' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'running' }, reset: { dropApproval: true } } });
  });

  it('drops a settled review, closing the review gate, and lets the latest task session report review where it reports done', () => {
    const gated = new Map<string, Pick<Playbook, 'kind' | 'name'> & { reviewBeforeDone?: true }>([...PLAYBOOKS, ['dev:gated', { kind: 'task' as const, name: 'dev:gated', reviewBeforeDone: true as const }]]);
    const item = (playbook: string | null) => ({ id: 4, status: 'done' as const, playbook, taskPrompt: null });
    // An approved follow-up offers no review.
    const followUp = { id: 's2', reports: ['stage', 'worktree', 'done', 'link'] };

    expect(reopen(records({ item: item(null), task: followUp, approval: { ...REVIEW, state: 'none' } }), REOPEN)).toMatchObject({
      changes: { reset: { dropApproval: true, reports: { sessionId: 's2', reports: ['stage', 'worktree', 'done', 'link', 'review'] } } },
    });
    expect(reopen(records({ item: item('dev:gated'), task: followUp, approval: null, playbooks: gated }), REOPEN)).toMatchObject({ changes: { reset: { dropApproval: false, reports: { sessionId: 's2' } } } });
    // A restored review keeps the gate open; an ungated playbook and a session that offers no done need no review.
    expect(reopen(records({ item: item(null), task: followUp, approval: { ...REVIEW, state: 'kept' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'in-review' }, reset: { dropApproval: false, reports: null } } });
    expect(reopen(records({ task: followUp, approval: { ...REVIEW, state: 'none' } }), REOPEN)).toMatchObject({ changes: { reset: { dropApproval: true, reports: null } } });
    expect(reopen(records({ item: item(null), task: { id: 's2', reports: ['stage', 'link'] }, approval: { ...REVIEW, state: 'none' } }), REOPEN)).toMatchObject({ changes: { reset: { dropApproval: true, reports: null } } });
    // A setup session last restores nothing, so a kept review goes too.
    expect(reopen(records({ item: item('dev:gated'), latest: { id: 's3', kind: 'setup', state: 'ended', outcome: null }, task: followUp, approval: { ...REVIEW, state: 'kept' }, playbooks: gated }), REOPEN)).toMatchObject({
      changes: { status: { status: 'unstarted' }, reset: { dropApproval: true, reports: { sessionId: 's2' } } },
    });
  });

  it('refuses an open work item, an earlier one of its ticket, a claimed ticket and an unknown work item', () => {
    expect(reopen(records({ item: { id: 4, status: 'blocked', playbook: 'dev:develop', taskPrompt: null } }), REOPEN)).toEqual({ refused: 'The work item is not done.' });
    expect(reopen(records({ ticketItems: [{ id: 4, status: 'done' }, { id: 7, status: 'done' }] }), REOPEN)).toEqual({ refused: 'Only the latest work item of a ticket with no open work item can be reopened.' });
    expect(reopen(records({ ticket: { claimKey: 'assignment-1', source: 'github' } }), REOPEN)).toEqual({ refused: "Another environment claims the ticket's assignment." });
    expect(reopen(records({ item: null, ticket: null }), REOPEN)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('New session in this work item…', () => {
  const ASK = { type: 'item-session', workItemId: 4, prompt: '  Look at the logs. ' } as const;
  const item = { id: 4, playbook: 'dev:develop', status: 'finished' as const };
  const records = (over: Partial<Parameters<typeof itemSession>[0]> = {}): Parameters<typeof itemSession>[0] => ({ item, ticketItems: [item], ticket: { claimKey: null }, approval: null, harness: 'claude', playbooks: PLAYBOOKS, itemSessions: [{ id: 's1', workItemId: 4, kind: 'task' as const, reports: [], state: 'idle' }], ...over });

  it('starts with the trimmed message in the chosen harness, else the work item’s, and the model and the mode chosen, else none', () => {
    expect(itemSession(records(), ASK)).toEqual({ changes: { prompt: 'Look at the logs.', harness: 'claude', model: null, effort: null, speed: null, mode: null, reopened: null, approval: null, stop: [] } });
    expect(itemSession(records(), { ...ASK, harness: 'codex' })).toEqual({ changes: { prompt: 'Look at the logs.', harness: 'codex', model: null, effort: null, speed: null, mode: null, reopened: null, approval: null, stop: [] } });
    expect(itemSession(records(), { ...ASK, harness: 'codex', model: { follow: 'gpt-sol' } })).toEqual({ changes: { prompt: 'Look at the logs.', harness: 'codex', model: { follow: 'gpt-sol' }, effort: null, speed: null, mode: null, reopened: null, approval: null, stop: [] } });
    expect(itemSession(records(), { ...ASK, harness: 'codex', effort: ' high ', speed: 'fast' })).toMatchObject({ changes: { effort: 'high', speed: 'fast' } });
    expect(itemSession(records(), { ...ASK, harness: 'kite', mode: 'structured' })).toMatchObject({ changes: { harness: 'kite', mode: 'structured' } });
  });

  it('starts in a work item not started, in progress, blocked, ready for review or failed, as it is', () => {
    for (const status of ['unstarted', 'running', 'blocked', 'finished', 'failed'] as const) {
      expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status } }), ASK)).toMatchObject({ changes: { reopened: null } });
    }
  });

  it("stops the work item's own sessions in a turn before it starts, never another work item's of the ticket, and refuses when one is in a turn again after that stop", () => {
    const itemSessions = [
      { id: 'old', workItemId: 2, kind: 'task' as const, reports: [], state: 'running' as const },
      { id: 'idle', workItemId: 4, kind: 'task' as const, reports: [], state: 'idle' as const },
      { id: 'asks', workItemId: 4, kind: 'task' as const, reports: [], state: 'waiting' as const },
      { id: 'new', workItemId: 4, kind: 'task' as const, reports: [], state: 'starting' as const },
      { id: 'gone', workItemId: 4, kind: 'task' as const, reports: [], state: 'ended' as const },
    ];

    expect(itemSession(records({ itemSessions }), ASK)).toMatchObject({ changes: { stop: [{ id: 'asks', workItemId: 4 }, { id: 'new', workItemId: 4 }] } });
    expect(itemSession(records({ itemSessions }), { ...ASK, afterStop: true })).toEqual({ refused: t('work.inTurnAgain.error') });
    expect(itemSession(records(), { ...ASK, afterStop: true })).toMatchObject({ changes: { stop: [] } });
  });

  it('leaves a child that runs background work alone running beside the new session, which a handoff stops', () => {
    const child = { id: 'c1', workItemId: 4, kind: 'child' as const, reports: [], state: 'running' as const, stateDetail: backgroundDetail({ agents: 0, shells: 1, other: 0 }) };
    const stop = (one: Partial<typeof child> | { stateDetail: null }, event = {}) => itemSession(records({ itemSessions: [{ ...child, ...one }] }), { ...ASK, ...event });

    expect(stop({})).toMatchObject({ changes: { stop: [] } });
    expect(stop({}, { afterStop: true })).toMatchObject({ changes: { stop: [] } });
    expect(stop({ stateDetail: null })).toMatchObject({ changes: { stop: [{ id: 'c1', workItemId: 4 }] } });
    expect(stop({}, { carried: { label: 'Codex', messages: 4, tokens: 900 } })).toMatchObject({ changes: { stop: [{ id: 'c1', workItemId: 4 }] } });
  });

  it("a handoff to another harness also stops the work item's own sessions that have not ended, in any state, and refuses when one runs again", () => {
    const carried = { ...ASK, carried: { label: 'Codex', messages: 4, tokens: 900 } };
    const itemSessions = [
      { id: 'other', workItemId: 2, kind: 'task' as const, reports: [], state: 'idle' as const },
      { id: 'idle', workItemId: 4, kind: 'task' as const, reports: [], state: 'idle' as const },
      { id: 'failed', workItemId: 4, kind: 'task' as const, reports: [], state: 'failed' as const },
      { id: 'gone', workItemId: 4, kind: 'task' as const, reports: [], state: 'ended' as const },
    ];

    expect(itemSession(records({ itemSessions }), carried)).toMatchObject({ changes: { stop: [{ id: 'idle', workItemId: 4 }, { id: 'failed', workItemId: 4 }] } });
    expect(itemSession(records({ itemSessions }), { ...carried, afterStop: true })).toEqual({ refused: t('work.runsAgain.error') });
    expect(itemSession(records({ itemSessions: [{ id: 'old', workItemId: 2, kind: 'task' as const, reports: [], state: 'running' }] }), { ...carried, afterStop: true })).toMatchObject({ changes: { stop: [] } });
    expect(itemSession(records({ itemSessions: [{ id: 'own', workItemId: 4, kind: 'task' as const, reports: [], state: 'running' }] }), { ...carried, afterStop: true })).toEqual({ refused: t('work.inTurnAgain.error') });
    expect(itemSession(records({ itemSessions: [itemSessions[3]!] }), { ...carried, afterStop: true })).toMatchObject({ changes: { stop: [] } });
  });

  it('a handoff to another harness starts while the work item awaits approval, and its session holds the approval, but not during triage, the queue or setup', () => {
    const carried = { ...ASK, carried: { label: 'Codex', messages: 4, tokens: 900 } };
    const awaiting = { id: 4, playbook: 'dev:develop', status: 'in-review' as const };
    const idle = [{ id: 'idle', workItemId: 4, kind: 'task' as const, reports: [], state: 'idle' as const }];

    expect(itemSession(records({ item: awaiting, approval: { ...REVIEW, state: 'none' }, itemSessions: idle }), carried)).toMatchObject({ changes: { stop: [{ id: 'idle', workItemId: 4 }] } });
    expect(itemSession(records({ item: awaiting, approval: { ...REVIEW, state: 'none' }, itemSessions: [{ id: 'idle', workItemId: 4, kind: 'task' as const, reports: [], state: 'ended' }] }), { ...carried, afterStop: true })).toMatchObject({ changes: { approval: 'pending', reopened: null, stop: [] } });
    // A run that holds the approval is stopped, which returns the work item to the approval the new session then holds.
    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'running' }, approval: { ...REVIEW, state: 'pending' }, itemSessions: [{ id: 'run', workItemId: 4, kind: 'task' as const, reports: [], state: 'running' }] }), carried)).toMatchObject({ changes: { stop: [{ id: 'run', workItemId: 4 }] } });
    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'running' }, itemSessions: [] }), carried)).toMatchObject({ changes: { approval: null } });

    for (const status of ['triaging', 'queued', 'setup'] as const) {
      expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status } }), carried)).toEqual({ refused: t('work.cannotContinue.error') });
    }
  });

  it('starts while the work item awaits approval, and its session holds the approval, as a handoff to another harness does', () => {
    const awaiting = { id: 4, playbook: 'dev:develop', status: 'in-review' as const };

    expect(itemSession(records({ item: awaiting, approval: { ...REVIEW, state: 'none' } }), ASK)).toMatchObject({ changes: { approval: 'pending', reopened: null, stop: [] } });
    // A run that holds the approval is stopped, which returns the work item to the approval the new session then holds.
    const run = [{ id: 'run', workItemId: 4, kind: 'task' as const, reports: [], state: 'running' as const }];

    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'running' }, approval: { ...REVIEW, state: 'pending' }, itemSessions: run }), ASK)).toMatchObject({ changes: { stop: [{ id: 'run', workItemId: 4 }] } });
    expect(itemSession(records({ item: awaiting, approval: { ...REVIEW, state: 'none' }, itemSessions: [{ id: 'run', workItemId: 4, kind: 'task' as const, reports: [], state: 'ended' }] }), { ...ASK, afterStop: true })).toMatchObject({ changes: { approval: 'pending', stop: [] } });
    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'running' } }), ASK)).toMatchObject({ changes: { approval: null } });
  });

  it('returns a done work item to In progress, clearing what Reopen clears, and holds an approval it kept during the run', () => {
    const done = { id: 4, playbook: 'dev:develop', status: 'done' as const };
    const cleared = { doneAt: null, doneReason: null, arrivedAt: null, warning: null, unassignedAt: null };

    expect(itemSession(records({ item: done, ticketItems: [done] }), ASK)).toMatchObject({ changes: { reopened: { patch: cleared }, approval: null } });
    expect(itemSession(records({ item: done, ticketItems: [done], approval: { ...REVIEW, state: 'kept' } }), ASK)).toMatchObject({ changes: { reopened: { patch: cleared, reset: { dropApproval: false } }, approval: 'pending' } });
  });

  it('resets the run of a done work item: drops a settled review and lets its latest task session report review where the gate closes', () => {
    const done = { id: 4, playbook: null, status: 'done' as const };
    const sessions = [
      { id: 'child', workItemId: 4, kind: 'child' as const, reports: ['stage', 'link'], state: 'ended' as const },
      { id: 'follow-up', workItemId: 4, kind: 'task' as const, reports: ['stage', 'done', 'link'], state: 'ended' as const },
      { id: 'setup', workItemId: 4, kind: 'setup' as const, reports: ['stage', 'worktree', 'done', 'link'], state: 'ended' as const },
    ];

    expect(itemSession(records({ item: done, ticketItems: [done], approval: { ...REVIEW, state: 'none' }, itemSessions: sessions }), ASK)).toMatchObject({
      changes: { reopened: { reset: { dropApproval: true, reports: { sessionId: 'follow-up', reports: ['stage', 'done', 'link', 'review'] } } }, approval: null },
    });
    expect(itemSession(records({ item: { ...done, playbook: 'dev:develop' }, ticketItems: [done], approval: { ...REVIEW, state: 'none' }, itemSessions: sessions }), ASK)).toMatchObject({
      changes: { reopened: { reset: { dropApproval: true, reports: null } } },
    });
  });

  it('refuses a blank message, work the server runs, a done work item Reopen refuses, a claimed one not started, and an unknown one', () => {
    expect(itemSession(records(), { ...ASK, prompt: ' ' })).toEqual({ refused: 'Write the first message of the new conversation.' });

    for (const status of ['triaging', 'queued', 'setup'] as const) {
      expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status } }), ASK)).toEqual({ refused: t('work.sessionTooEarly.error') });
    }

    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'done' }, ticketItems: [{ id: 4, status: 'done' }, { id: 7, status: 'running' }] }), ASK)).toEqual({ refused: 'Only the latest work item of a ticket with no open work item can be reopened.' });
    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'done' }, ticketItems: [{ id: 4, status: 'done' }], ticket: { claimKey: 'assignment-1' } }), ASK)).toEqual({ refused: "Another environment claims the ticket's assignment." });
    expect(itemSession(records({ item: { id: 4, playbook: 'dev:develop', status: 'unstarted' }, ticket: { claimKey: 'assignment-1' } }), ASK)).toEqual({ refused: "Another environment claims the ticket's assignment." });
    // A claim does not hold back work that has started.
    expect(itemSession(records({ ticket: { claimKey: 'assignment-1' } }), ASK)).toHaveProperty('changes');
    expect(itemSession(records({ item: null, ticket: null }), ASK)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('a reply in an earlier session (pick-session)', () => {
  const PICK = { type: 'pick-session', workItemId: 4, sessionId: 'old' } as const;
  const old = { id: 'old', kind: 'task' as const, shortId: 'aaaa1111', currentAt: 10, startedAt: 10, state: 'ended' as const };
  const current = { id: 'new', kind: 'task' as const, shortId: 'bbbb2222', currentAt: 50, startedAt: 50, state: 'idle' as const };
  const records = (patch: Partial<PickSessionRecords> = {}): PickSessionRecords => ({ item: { id: 4, status: 'finished' }, sessions: [old, current], approval: null, refusesMessages: null, ...patch });

  it('makes the earlier session current above the current one, naming both for History, and stops nothing', () => {
    expect(pickSession(records(), PICK, 100)).toEqual({ changes: { session: { id: 'old', currentAt: 100 }, picked: 'aaaa1111', previous: 'bbbb2222', run: null, settle: false } });
    // A clock that has not passed the current session's currentAt still puts it above.
    expect(pickSession(records(), PICK, 50)).toMatchObject({ changes: { session: { id: 'old', currentAt: 51 } } });
    expect(commandLine({ type: 'session-picked', session: 'aaaa1111', previous: 'bbbb2222' }).text).toBe("You replied in session aaaa1111; it is now the work item's session in place of bbbb2222");
  });

  it('changes nothing for the current session, as after a reply that already picked it', () => {
    expect(pickSession(records(), { ...PICK, sessionId: 'new' }, 100)).toEqual({ changes: null });
  });

  it('runs the work item again when the picked session is still in its turn, holding a pending approval', () => {
    const running = { ...old, state: 'running' as const };

    expect(pickSession(records({ sessions: [running, current] }), PICK, 100)).toMatchObject({ changes: { run: { approval: null } } });
    expect(pickSession(records({ item: { id: 4, status: 'blocked' }, sessions: [running, current] }), PICK, 100)).toMatchObject({ changes: { run: { approval: null } } });
    expect(pickSession(records({ item: { id: 4, status: 'in-review' }, sessions: [running, current], approval: { ...REVIEW, state: 'none' } }), PICK, 100)).toMatchObject({ changes: { run: { approval: 'pending' } } });
    // Running already, or an ended session the reply resumes: its resumed turn moves the work item.
    expect(pickSession(records({ item: { id: 4, status: 'running' }, sessions: [running, current] }), PICK, 100)).toMatchObject({ changes: { run: null, settle: false } });
    // Running for the replaced session, the work item follows the picked one, whose turn has ended.
    expect(pickSession(records({ item: { id: 4, status: 'running' } }), PICK, 100)).toMatchObject({ changes: { run: null, settle: true } });
    expect(pickSession(records({ item: { id: 4, status: 'running' }, sessions: [{ ...old, state: 'idle' }, current] }), PICK, 100)).toMatchObject({ changes: { settle: true } });
  });

  it('refuses while triaging, queued or setting up, for a setup session, a session that takes no message, and one not of the work item', () => {
    for (const status of ['triaging', 'queued', 'setup'] as const) {
      expect(pickSession(records({ item: { id: 4, status } }), PICK, 100)).toEqual({ refused: t('work.pickTooEarly.error') });
    }

    expect(pickSession(records({ sessions: [{ ...old, kind: 'setup' }, current] }), PICK, 100)).toEqual({ refused: t('work.setupReadOnly.error') });
    expect(pickSession(records({ refusesMessages: 'Volant Code did not hold this session in its terminal host, so the session cannot be reached.' }), PICK, 100)).toEqual({ refused: 'Volant Code did not hold this session in its terminal host, so the session cannot be reached.' });
    expect(pickSession(records({ sessions: [current] }), PICK, 100)).toEqual({ refused: 'Session old is not a session of the work item.' });
    expect(pickSession(records({ item: null }), PICK, 100)).toEqual({ refused: 'Unknown work item 4.' });
    // A done work item takes the reply, and stays done.
    expect(pickSession(records({ item: { id: 4, status: 'done' } }), PICK, 100)).toMatchObject({ changes: { run: null } });
  });
});
