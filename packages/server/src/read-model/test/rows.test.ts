import { t } from '@volant/shared/language/serverTexts';
import { describe, expect, it } from 'vitest';
import { PERMISSION_PROMPT, START_PROMPT, heldRecord } from '@volant/claude';
import { PERMISSION_PROMPT as CODEX_APPROVAL, threadRecord } from '@volant/codex';
import { groupOf } from '@volant/domain/list/group';
import { SETUP_AT_LIMIT } from '@volant/domain/transitions/limit';
import {
  clockOf,
  listGroups,
  doneBand,
  doneSince,
  doneStamp,
  priorityTitle,
  queueTime,
  rankOf,
  rowTime,
  errorNotices,
  setupNotices,
  startPromptText,
  stripeOf,
  shownKey,
  externalRef,
  realPlaybook,
  rowRepo,
  waitTexts,
  limitTexts,
  limitTime,
} from '../rows.js';
import type { RowOperatorEvent } from '../rows.js';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { PoolView, WorkItemView } from '../../read-model/snapshot.js';
import { offersOn, runAction } from '../../work-item-actions/workActions.js';
import type { ActionRow } from '../../work-item-actions/workActions.js';
import { approvalOf, item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

describe('ad hoc key', () => {
  it('shows the folder name before the stored sequence', () => {
    expect(shownKey({ source: 'adhoc', sourceKey: '12', repoRoot: 'D:/git/widgets-app/' }, { labels: BUILT_IN_KEY_LABELS })).toBe('widgets-app 12');
    expect(shownKey({ source: 'adhoc', sourceKey: '13', repoRoot: 'D:\\git\\support' }, { labels: BUILT_IN_KEY_LABELS })).toBe('support 13');
  });
});

describe("line 2's repository, reference and playbook", () => {
  const known = { repoNames: { 'acme/app': 'acme/app', 'contoso-labs/app': 'contoso-labs/app', 'acme/widgets': 'widgets' } };

  it('names a known repository by its shown name, with its whole name as the tooltip', () => {
    expect(rowRepo(item(1, { repository: { name: 'acme/widgets' } }), known)).toEqual({ text: 'widgets', title: 'acme/widgets' });
    expect(rowRepo(item(1, { repository: { name: 'contoso-labs/app' } }), known)).toEqual({ text: 'contoso-labs/app', title: 'contoso-labs/app' });
    expect(rowRepo(item(1, { repository: { name: 'acme/app' } }), known)).toEqual({ text: 'acme/app', title: 'acme/app' });
    expect(rowRepo(item(1, { repository: null }), known)).toBeNull();
    // A repository the snapshot does not list, such as an older Done row's, shows by its name.
    expect(rowRepo(item(1, { repository: { name: 'fabrikam/portal' } }), known)).toEqual({ text: 'portal', title: 'fabrikam/portal' });
    expect(rowRepo(pool(2, { repository: { name: 'acme/widgets' } }), known)).toEqual({ text: 'widgets', title: 'acme/widgets' });
  });

  it("names a folder no listed repository holds by its last segment, with the folder as the tooltip", () => {
    onPlatform('win32', () => expect(rowRepo(item(1, { repository: { folder: 'D:\\scratch\\notes\\' } }), known)).toEqual({ text: 'notes', title: 'D:\\scratch\\notes\\' }));
    onPlatform('linux', () => {
      expect(rowRepo(item(1, { repository: { folder: '/home/me/tools/' } }), known)).toEqual({ text: 'tools', title: '/home/me/tools/' });
      // A POSIX folder name may hold a backslash.
      expect(rowRepo(item(1, { repository: { folder: '/home/me/a\\b' } }), known)).toEqual({ text: 'a\\b', title: '/home/me/a\\b' });
    });
  });

  it("gives a configured source's reference without the repository it names, and none for an ad-hoc or schedule ticket", () => {
    expect(externalRef({ source: 'github', ref: '#18941' })).toBe('#18941');
    expect(externalRef({ source: 'github', ref: 'fabrikam/fleet-telemetry-api#18941' })).toBe('#18941');
    expect(externalRef({ source: 'zoho', ref: '#104233' })).toBe('#104233');
    expect(externalRef({ source: 'wiki', ref: 'T456' })).toBe('T456');
    expect(externalRef({ source: 'github', ref: '' })).toBeNull();
    expect(externalRef({ source: 'adhoc', ref: '#12' })).toBeNull();
    expect(externalRef({ source: 'schedule', ref: 'nightly' })).toBeNull();
  });

  it('takes the chosen playbook as real, and none while triage runs or for an ad-hoc work item', () => {
    expect(realPlaybook(item(1, { playbook: 'dev:fix-bug' }))).toBe('dev:fix-bug');
    expect(realPlaybook(item(1, { status: 'triaging', playbook: 'dev:fix-bug' }))).toBeNull();
    expect(realPlaybook(item(1, { playbook: null, taskPrompt: 'Fix it' }))).toBeNull();
    expect(realPlaybook(pool(2))).toBe('dev:develop');
    expect(realPlaybook(pool(2, { triage: triage({ ticketId: 2, workItemId: null, endedAt: null }) }))).toBeNull();
    expect(realPlaybook(pool(2, { triage: null }))).toBeNull();
  });
});

/** A work item's row, or a pool ticket's. */
const rowOf = (entry: WorkItemView | PoolView): ActionRow => ('status' in entry ? { item: entry, labels: BUILT_IN_KEY_LABELS, ticket: shownKey(entry.ticket, { labels: BUILT_IN_KEY_LABELS }) } : { pool: entry, ticket: shownKey(entry.ticket, { labels: BUILT_IN_KEY_LABELS }) });
/** The built-in actions the row offers, in menu order within each group. */
const offers = (entry: WorkItemView | PoolView) => offersOn(WORK_ACTIONS, rowOf(entry));
const labels = (entry: WorkItemView | PoolView) => offers(entry).map((offer) => offer.label);
const offered = (entry: WorkItemView | PoolView, id: string) => offers(entry).find((offer) => offer.id === id);
/** The label of the row's main action, or null. */
const mainOf = (entry: WorkItemView | PoolView) => offers(entry).find((offer) => offer.main)?.label ?? null;
/** The event the action sends to the flow on the row, or why not. */
const sends = (row: ActionRow, id: string, extra: RowControl = {}) => {
  let sent: RowOperatorEvent | null = null;
  const why = runAction(WORK_ACTIONS, row, id, { until: null, ...extra }, { send: (event) => ((sent = event), null) });

  return why ?? sent;
};

describe('groupOf', () => {
  it('puts done first, then unstarted, triaging and queued work, then ready work, then work blocked on the operator, then the rest', () => {
    expect(groupOf(item(1, { status: 'done', sessions: [session({ state: 'waiting' })] }))).toBe('done');
    expect(['unstarted', 'triaging', 'queued'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['unstarted', 'unstarted', 'unstarted']);
    expect(['blocked', 'failed'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['blocked', 'blocked']);
    expect(groupOf(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toBe('unstarted');
    expect(groupOf(item(1, { sessions: [session({ state: 'waiting' })] }))).toBe('blocked');
    expect(['blocked', 'failed'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'], readyAt: NOW })))).toEqual(['review', 'review']);
    expect(groupOf(item(1, { readyAt: NOW, sessions: [session({ state: 'waiting' })] }))).toBe('review');
    expect(['in-review', 'finished'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['review', 'review']);
    expect(groupOf(item(1, { readyAt: NOW, sessions: [session()] }))).toBe('review');
    expect(['setup', 'running'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['progress', 'progress']);
  });
});

describe('the built-in work item actions', () => {
  it('shows only the controls that apply, with no session controls and no Change playbook', () => {
    expect(labels(item(1, { status: 'unstarted' }))).toEqual(['Start', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'in-review', approval: approvalOf(1) }))).toEqual(['Approve', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    // A review without a prompt waits for the operator's reply in the session, with nothing to approve.
    expect(labels(item(1, { status: 'in-review', approval: approvalOf(1, { prompt: null }) }))).toEqual(['Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { sessions: [session({ harnessRecord: heldRecord(true) })] }))).toEqual(['Stop session', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { sessions: [session({ state: 'starting', shortId: null })] }))).toEqual(['Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…']);
    expect(labels(item(1, { status: 'blocked', sessions: [session({ state: 'ended' })] }))).toEqual(['Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'finished', sessions: [session({ state: 'ended' })] }))).toEqual(['Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed' }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    // A failed work item whose setup session the operator reopened resumes in that session.
    expect(labels(item(1, { status: 'failed', sessions: [session({ state: 'idle' })] })).includes('Retry')).toBe(false);
    expect(offers(item(7, { status: 'failed' }))[0]).toMatchObject({ id: 'retry', icon: 'refresh' });
    expect(sends(rowOf(item(7, { status: 'failed' })), 'retry')).toEqual({ type: 'retry', workItemId: 7 });
    expect(labels(item(1, { status: 'triaging' }))).toEqual(['Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'done', sessions: [session({ state: 'ended' })] }))).toEqual(['Reopen', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(sends(rowOf(item(7, { status: 'done' })), 'reopen')).toEqual({ type: 'reopen', workItemId: 7 });
    expect(labels(item(1, { status: 'done', reopenable: false }))).toEqual(['Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed', ticket: { ...item(1).ticket, source: 'adhoc' } }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed', ticket: { ...item(1).ticket, source: 'schedule' } }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'blocked', sessions: [session({ released: true })] }))).toEqual(['Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    const held = item(7, { sessions: [session({ harnessRecord: heldRecord(true) })] });

    expect(offers(held).map((offer) => [offer.id, sends(rowOf(held), offer.id, { text: 'Note' })])).toEqual([
      ['stop', { type: 'stop', workItemId: 7 }],
      ['mark-done', { type: 'mark-done', workItemId: 7 }],
      ['snooze', { type: 'snooze', ticketId: 7, until: null }],
      ['customize', { type: 'customize', workItemId: 7, name: 'Note' }],
      ['pin', { type: 'customize', workItemId: 7, pinned: true }],
      ['comment', { type: 'comment', workItemId: 7, text: 'Note' }],
      ['delete', { type: 'delete', workItemId: 7 }],
    ]);
  });

  it("offers a work item's Start with no form, its start draft taking guidance and a playbook", () => {
    const unstarted = item(7, { status: 'unstarted', playbookChoices: ['dev:develop', 'dev:other'] });

    expect(offered(unstarted, 'start')).toMatchObject({ label: 'Start', main: true });
    expect(offered(unstarted, 'start')?.form ?? null).toBeNull();
    expect(sends(rowOf(unstarted), 'start', { text: ' Be brief. ', choice: 'dev:other' })).toEqual({ type: 'start', workItemId: 7, guidance: ' Be brief. ', playbook: 'dev:other' });
    expect(offers(unstarted).filter((offer) => (offer.form?.fields.length ?? 0) > 0).map((offer) => offer.label)).toEqual(['Snooze…', 'Customize…', 'Pin…', 'Add comment…']);
  });

  it("offers Change start… on a queued work item that never had a session, which sends every choice whole", () => {
    const queued = item(7, { status: 'queued' });

    expect(offered(queued, 'change-start')).toMatchObject({ label: 'Change start…', main: false });
    expect(offered(queued, 'change-start')?.form ?? null).toBeNull();
    expect(offered(item(7, { status: 'queued', sessions: [session({ id: 's1', kind: 'setup' })] }), 'change-start')).toBeUndefined();
    expect(offered(item(7, { status: 'unstarted' }), 'change-start')).toBeUndefined();
    expect(sends(rowOf(queued), 'change-start', { choice: 'dev:other', text: 'Be brief.', model: { harness: 'codex', permission: { harness: 'codex', mode: 'auto' } }, mode: 'terminal' })).toEqual({ type: 'change-start', workItemId: 7, playbook: 'dev:other', guidance: 'Be brief.', choice: { harness: 'codex', permission: { harness: 'codex', mode: 'auto' } }, mode: 'terminal' });
    // The draft's picker always names a permission mode; a choice without one is refused, so the start never takes the playbook's.
    expect(sends(rowOf(queued), 'change-start', { choice: 'dev:other', text: '', model: { harness: 'codex' }, mode: null })).toBe(t('row.chooseStartMode.error'));
    expect(sends(rowOf(queued), 'change-start', { choice: 'dev:develop', text: '', model: {}, mode: null })).toEqual({ type: 'change-start', workItemId: 7, playbook: 'dev:develop', guidance: '', choice: {}, mode: null });
    // A request that leaves a choice out is from a page with no draft.
    expect(sends(rowOf(queued), 'change-start', { choice: 'dev:develop' })).toBe('"Change start…" is now in the message box. Reload the page, then try again.');
  });

  it("makes Start an ad-hoc work item's main control, with no Start with prompt…", () => {
    const adhoc = item(7, { status: 'unstarted', playbook: null, taskPrompt: 'Write hello.txt' });

    expect(labels(adhoc)).not.toContain('Start with prompt…');
    expect(mainOf(adhoc)).toBe('Start');
    expect(sends(rowOf(adhoc), 'start', { prompt: 'Write bye.txt' })).toEqual({ type: 'start', workItemId: 7, prompt: 'Write bye.txt' });
  });

  it('asks for the text before Add comment… and posts it as the comment action', () => {
    expect(offered(item(7, { status: 'done' }), 'comment')).toEqual({
      id: 'comment',
      label: 'Add comment…',
      icon: 'comment',
      group: 'notes',
      main: false,
      form: { question: 'Add comment', subtitle: null, detail: 'The comment shows on the work item only and is not sent to the ticket.', action: 'Add', danger: false, clear: null, fields: [{ kind: 'text', key: 'text', sets: 'text', text: null }] },
    });
  });

  it('asks before Delete, naming the session it stops, and offers no Delete while a session starts', () => {
    const confirm = (entry: WorkItemView) => offered(entry, 'delete')?.form ?? null;
    const kept = 'Deletes the work item with its sessions and history. The ticket, the worktree and the session files stay.';
    const returns = 'Volant Code will make a new work item only if the ticket is assigned to you again.';

    expect(confirm(item(7, { sessions: [session()] }))).toEqual({ question: 'Delete gh 107?', subtitle: null, detail: `The work item's running session will stop. ${kept} ${returns}`, action: 'Delete', danger: true, clear: null, fields: [] });
    expect(confirm(item(7, { sessions: [session({ state: 'idle', released: true })] }))?.detail).toBe(`${kept} ${returns}`);
    // A session a reply in an earlier one replaced may still run beside it, and Delete stops both.
    expect(confirm(item(7, { sessions: [session({ id: 'old' }), session()] }))?.detail).toBe(`The work item's 2 running sessions will stop. ${kept} ${returns}`);
    expect(confirm(item(7, { sessions: [session({ id: 'old' }), session({ state: 'ended', released: true })] }))?.detail).toBe(`The work item's running session will stop. ${kept} ${returns}`);
    expect(confirm(item(7, { status: 'done', sessions: [session({ state: 'ended' })] }))?.detail).toBe(`${kept} ${returns}`);
    expect(confirm(item(7, { status: 'failed', ticket: { ...item(7).ticket, source: 'adhoc' } }))?.detail).toBe(kept);
    expect(confirm(item(7, { status: 'failed', ticket: { ...item(7).ticket, source: 'schedule' } }))?.detail).toBe(kept);
    expect(confirm(item(7, { sessions: [session({ state: 'starting', shortId: null })] }))).toBeNull();
  });

  it('offers Stop session and says to answer in the terminal while a held session without Code Mode waits on a prompt before it starts', () => {
    const waiting = item(7, { status: 'running', sessions: [session({ harnessRecord: heldRecord(false), state: 'waiting', stateDetail: START_PROMPT })] });

    expect(labels(waiting)).toContain('Stop session');
    expect(mainOf(waiting)).toBeNull();
    expect(startPromptText(waiting)).toEqual([{ text: 'The session needs your answer in the terminal before it starts', title: "Claude asks before the session starts, such as to approve the project's MCP servers. Answer on the page or in the Console tab." }]);
    expect(startPromptText(item(7, { sessions: [session({ harnessRecord: heldRecord(true), state: 'waiting' })] }))).toEqual([]);
    expect(mainOf(item(7, { status: 'in-review', sessions: [session({ harnessRecord: heldRecord(true), state: 'waiting' })] }))).toBeNull();
  });

  it('offers Stop session and says to answer in the terminal while a held session without Code Mode waits on a permission prompt', () => {
    const waiting = item(7, { status: 'running', sessions: [session({ harnessRecord: heldRecord(false), state: 'waiting', stateDetail: PERMISSION_PROMPT })] });

    expect(labels(waiting)).toContain('Stop session');
    expect(mainOf(waiting)).toBeNull();
    expect(startPromptText(waiting)).toEqual([{ text: 'The session needs your permission in the terminal', title: 'Claude asks to approve a tool call. Answer on the page or in the Console tab. If you stop the session, the prompt will be canceled.' }]);
    // A released session has no terminal to answer the prompt in.
    expect(startPromptText(item(7, { sessions: [session({ state: 'waiting', stateDetail: PERMISSION_PROMPT, released: true })] }))).toEqual([]);
  });

  it('offers Stop session until a release stop finishes, Retry on a failed work item and Reopen on a done one', () => {

    // Volant Code no longer attaches to a session in Claude's background service.
    // An ended Claude session resumes in the holder, so a Codex exec run's is the CLI's own resume.
    // Released and not ended: the roster lists it as interactive, as for a terminal or a VS Code tab.
    // Its release stop has not finished, so its background process may still hold it.
    expect(labels(item(7, { sessions: [session({ state: 'idle', released: true, releasing: true })] }))).toContain('Stop session');
  });
});

describe('Codex sessions', () => {
  const codex = (patch: Partial<WorkItemView['sessions'][number]> = {}) => session({ harness: 'codex', nativeSessionId: 'thread-1', shortId: 'thread-1', ...patch });

  it('offers no Open in Codex for an exec run waiting on its question', () => {
    const waiting = item(7, { sessions: [codex({ state: 'waiting', question: { id: 'q1', text: 'Which?' } })] });

    expect(mainOf(item(7, { sessions: [codex({ state: 'waiting' })] }))).toBeNull();
    expect(mainOf(waiting)).toBeNull();
    expect(labels(waiting)).not.toContain('Open in Codex');
  });

  it("shows no terminal prompt, and none of Claude's words, while an app-server thread waits on an approval, which the page's card answers", () => {
    expect(startPromptText(item(7, { status: 'running', sessions: [codex({ harnessRecord: threadRecord(null), state: 'waiting', stateDetail: CODEX_APPROVAL })] }))).toEqual([]);
  });
});

describe('Code Mode sessions', () => {
  const held = (patch: Partial<WorkItemView['sessions'][number]> = {}) => session({ harnessRecord: heldRecord(true), ...patch });

  it('offers no Open in Claude and no main control on a question, a permission prompt and a start prompt', () => {
    for (const stateDetail of [null, PERMISSION_PROMPT, START_PROMPT]) {
      const waiting = item(7, { sessions: [held({ state: 'waiting', stateDetail })] });

      expect(labels(waiting)).not.toContain('Open in Claude');
      expect(mainOf(waiting)).toBeNull();
    }
  });

  it('offers Delete while it starts, saying that Delete stops it, unlike a starting Claude background session', () => {
    const starting = item(7, { sessions: [held({ state: 'starting', shortId: null })] });
    const remove = offered(starting, 'delete');

    expect(sends(rowOf(starting), 'delete')).toEqual({ type: 'delete', workItemId: 7 });
    expect(remove?.form?.detail).toMatch(/^The work item's running session will stop\. /);
    expect(labels(item(7, { sessions: [session({ state: 'starting', shortId: null })] }))).not.toContain('Delete');
  });

  it('offers Stop while held, after its turn too, and no main control while it runs or after its turn', () => {
    expect(labels(item(7, { sessions: [held({ state: 'idle' })] }))).toContain('Stop session');
    expect(mainOf(item(7, { sessions: [held()] }))).toBeNull();
    expect(mainOf(item(7, { status: 'blocked', sessions: [held({ state: 'idle' })] }))).toBeNull();
  });

  it('offers Stop on an ended session only while the resume guard found leftover processes', () => {
    const ended = item(7, { status: 'blocked', sessions: [held({ state: 'ended' })] });

    expect(labels(ended)).not.toContain('Stop session');
    expect(sends(rowOf({ ...ended, leftovers: [4242] }), 'stop')).toEqual({ type: 'stop', workItemId: 7 });
  });

  it('names the Code Mode session in the start and permission prompt tooltips', () => {
    expect(startPromptText(item(7, { sessions: [held({ state: 'waiting', stateDetail: START_PROMPT })] }))[0]?.title).toBe('Claude asks before the Code Mode session starts, such as to trust the folder. Answer on the page or in the Console tab.');
    expect(startPromptText(item(7, { sessions: [held({ state: 'waiting', stateDetail: PERMISSION_PROMPT })] }))[0]?.title).toBe('Claude asks to approve a tool call in the Code Mode session. Answer on the page or in the Console tab. If you stop the session, the prompt will be canceled.');
  });
});

describe('the main action', () => {
  it('picks the one primary control of a Blocked on you, Ready for review or Unstarted row', () => {

    expect(mainOf(item(1, { status: 'in-review', approval: approvalOf(1) }))).toBe('Approve');
    expect(mainOf(item(1, { status: 'in-review', approval: approvalOf(1, { prompt: null }) }))).toBeNull();
    // Approve used the review.
    expect(mainOf(item(1, { status: 'running', approval: approvalOf(1, { sending: 'm-1' }) }))).toBeNull();
    expect(mainOf(item(1, { status: 'in-review', approval: approvalOf(1, { caption: 'publish' }) }))).toBe('Publish');
    expect(mainOf(item(1, { status: 'failed' }))).toBe('Retry');
    expect(mainOf(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toBe('Retry');
    // A ready row keeps the control of what it waits on.
    expect(mainOf(item(1, { status: 'failed', readyAt: NOW }))).toBe('Retry');
    expect(mainOf(item(1, { status: 'in-review', readyAt: NOW, sessions: [session({ harnessRecord: heldRecord(true), state: 'waiting' })] }))).toBeNull();
    expect(mainOf(item(1, { status: 'failed', ticket: { ...item(1).ticket, source: 'adhoc' } }))).toBe('Retry');
    expect(mainOf(item(1, { status: 'blocked', sessions: [session({ state: 'ended' })] }))).toBeNull();
    expect(mainOf(item(1, { status: 'unstarted' }))).toBe('Start');
    expect(mainOf(item(1, { status: 'triaging' }))).toBeNull();
    expect(mainOf(item(1, { sessions: [session({ state: 'waiting', released: true })] }))).toBeNull();
    expect(mainOf(item(1))).toBeNull();
  });
});

describe('clockOf', () => {
  it('counts Blocked on you from the status or the wait, Ready for review from readyAt, In progress from the run start, and the rest from scope entry, stopping at done', () => {
    const arrived = (patch: Partial<WorkItemView>, arrivedAt: number | null = 5, snoozed = false) =>
      item(1, { createdAt: 1, statusAt: 2, runStartedAt: 3, ...patch, ticket: { ...item(1).ticket, arrivedAt, snoozed } });

    expect(clockOf(arrived({ status: 'blocked' }))).toEqual({ since: 2, label: 'Blocked since' });
    expect(clockOf(arrived({ status: 'running', sessions: [session({ state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 4, label: 'Waiting since' });
    expect(clockOf(arrived({ status: 'setup', sessions: [session({ kind: 'setup', state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 4, label: 'Waiting since' });
    // Open in Claude ended the session but the question still waits from when it was asked.
    expect(clockOf(arrived({ status: 'running', sessions: [session({ state: 'ended', outcome: 'opened', stateAt: 4 })] }))).toEqual({ since: 4, label: 'Waiting since' });
    // A blocked item whose session still waits counts from the block.
    expect(clockOf(arrived({ status: 'blocked', sessions: [session({ state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 2, label: 'Blocked since' });
    // A ready work item counts from when it became ready, through a question or a block.
    expect(clockOf(arrived({ status: 'in-review', readyAt: 6, sessions: [session({ state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'blocked', readyAt: 6 }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'in-review', readyAt: 6 }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'running', readyAt: 6 }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'running' }))).toEqual({ since: 3, label: 'Started working' });
    expect(clockOf(arrived({ status: 'setup', runStartedAt: null }))).toEqual({ since: 2, label: 'Started working' });
    expect(clockOf(arrived({ status: 'queued' }))).toEqual({ since: 5, label: 'In your queue since' });
    expect(clockOf(arrived({ status: 'unstarted' }))).toEqual({ since: 5, label: 'In your queue since' });
    expect(clockOf(arrived({ status: 'unstarted' }, null))).toEqual({ since: 1, label: 'In your queue since' });
    expect(clockOf(arrived({ status: 'blocked' }, 5, true))).toEqual({ since: 5, label: 'In your queue since' });
    // Done keeps the scope entry the work item had, not the ticket's later one.
    expect(clockOf(arrived({ status: 'done', doneAt: 9, arrivedAt: 4 }, 8))).toEqual({ since: 4, label: 'In your queue from' });
    expect(clockOf(arrived({ status: 'done', doneAt: 9 }, 8))).toEqual({ since: 1, label: 'In your queue from' });
  });
});

describe('doneStamp and doneBand', () => {
  // Wednesday 7 October 2026, 10:00 local time; the week began on Monday 5 October.
  const now = new Date(2026, 9, 7, 10).getTime();
  const at = (day: number, hour = 0) => new Date(2026, 9, day, hour).getTime();

  it('bands by local day, with weeks starting on Monday', () => {
    const times = [at(7), at(6, 23), at(6), at(5), at(4, 23), new Date(2026, 8, 28).getTime(), new Date(2026, 8, 27, 23).getTime()];

    expect(times.map((time) => doneBand(time, now))).toEqual(['common.today.label', 'common.yesterday.label', 'common.yesterday.label', 'list.band.thisWeek.label', 'list.band.lastWeek.label', 'list.band.lastWeek.label', 'list.band.twoWeeksAgo.label']);
  });

  it('lists Done from the Monday two weeks before this week’s, so Two weeks ago is a whole week', () => {
    expect(doneSince(now)).toBe(new Date(2026, 8, 21).getTime());
    expect(doneSince(at(5))).toBe(new Date(2026, 8, 21).getTime());
    expect(doneSince(at(11, 23))).toBe(new Date(2026, 8, 21).getTime());
    expect(doneSince(at(12))).toBe(new Date(2026, 8, 28).getTime());
    expect(doneBand(doneSince(now), now)).toBe('list.band.twoWeeksAgo.label');
  });

  it('puts Monday’s yesterday in Yesterday, not Last week', () => {
    expect(doneBand(at(4, 12), at(5, 9))).toBe('common.yesterday.label');
    expect(doneBand(at(3, 12), at(5, 9))).toBe('list.band.lastWeek.label');
  });

  it('stamps a done time as 24-hour HH:mm today and m/d before today, in local time', () => {
    expect([at(7, 9), at(7, 13) + 5 * 60_000, at(7, 0), at(6, 23), new Date(2026, 8, 28).getTime()].map((time) => doneStamp(time, now))).toEqual(['09:00', '13:05', '00:00', '10/6', '9/28']);
  });

});

describe('rankOf and queueTime', () => {
  it('ranks only a full rating', () => {
    expect(rankOf(triage({ immediacy: 'URGENT', severity: 'HIGH' }))).toBe(0);
    expect(rankOf(triage({ immediacy: 'NON-BLOCKING', severity: 'LOW' }))).toBe(4);
    expect(rankOf(triage({ immediacy: 'BLOCKING' }))).toBeNull();
    expect(rankOf(null)).toBeNull();
  });

  it('gives whole minutes, hours, days and weeks', () => {
    expect([59_000, 59 * 60_000, 60 * 60_000, 23 * 3_600_000 + 59 * 60_000, 86_400_000, 6 * 86_400_000, 7 * 86_400_000, 20 * 86_400_000, -5_000].map((ms) => queueTime(NOW - ms, NOW))).toEqual([
      '0m',
      '59m',
      '1h',
      '23h',
      '1d',
      '6d',
      '1w',
      '2w',
      '0m',
    ]);
  });
});

describe('the pool actions', () => {
  it('offers Start once triage chose a playbook, Triage again after a failed triage, and neither while it runs', () => {
    const shown = (entry: ReturnType<typeof pool>) => [mainOf(entry), labels(entry)];

    expect(shown(pool(3))).toEqual(['Start', ['Start', 'Snooze…']]);
    expect(shown(pool(3, { triage: triage({ playbook: null, error: 'timed out' }) }))).toEqual(['Triage again', ['Triage again', 'Snooze…']]);
    expect(sends(rowOf(pool(3, { triage: triage({ playbook: null, error: 'timed out' }) })), 'triage-again')).toEqual({ type: 'retriage-pool', ticketId: 3 });
    expect(shown(pool(3, { triage: triage({ playbook: null, endedAt: null }) }))).toEqual([null, ['Snooze…']]);
    expect(shown(pool(3, { ticket: { ...pool(3).ticket, snoozed: true } }))).toEqual(['Start', ['Start', 'Snooze…', 'Unsnooze']]);
    expect(sends(rowOf(pool(3, { ticket: { ...pool(3).ticket, snoozed: true } })), 'unsnooze')).toEqual({ type: 'restore', ticketId: 3 });
    expect(sends(rowOf(pool(3)), 'start')).toEqual({ type: 'pick', ticketId: 3 });
    // A pool ticket's start draft sends its guidance, playbook, model and mode with Start.
    expect(sends(rowOf(pool(3)), 'start', { text: 'Go', choice: 'dev:other', model: { harness: 'codex', permission: { harness: 'codex', mode: 'auto' } }, mode: 'terminal' })).toEqual({ type: 'pick', ticketId: 3, guidance: 'Go', playbook: 'dev:other', choice: { harness: 'codex', permission: { harness: 'codex', mode: 'auto' } }, mode: 'terminal' });
  });
});

describe('stripeOf', () => {
  it("stripes failed rows red, blocked or waiting rows yellow and the operator's turn, but not the agent's turn, Snoozed or the other groups", () => {
    expect(stripeOf(item(1, { status: 'failed' }))).toBe('error');
    expect(stripeOf(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toBeNull();
    expect(stripeOf(item(1, { status: 'failed', triage: triage({ error: null }) }))).toBe('error');
    expect(stripeOf(item(1, { status: 'blocked' }))).toBe('warning');
    expect(stripeOf(item(1, { sessions: [session({ state: 'waiting' })] }))).toBe('warning');
    // A ready row keeps the stripe of what it waits on.
    expect(stripeOf(item(1, { status: 'failed', readyAt: NOW }))).toBe('error');
    expect(stripeOf(item(1, { status: 'in-review', readyAt: NOW, sessions: [session({ state: 'waiting' })] }))).toBe('warning');
    expect(stripeOf(item(1, { status: 'in-review' }))).toBe('turn');
    expect(stripeOf(item(1, { status: 'finished' }))).toBe('turn');
    expect(stripeOf(item(1, { status: 'running', readyAt: NOW, sessions: [session()] }))).toBeNull();
    expect(stripeOf(item(1, { status: 'running', sessions: [session()] }))).toBeNull();
    expect(stripeOf(item(1, { status: 'unstarted' }))).toBeNull();
    expect(stripeOf(item(1, { status: 'done' }))).toBeNull();
    expect(stripeOf(item(1, { status: 'failed', ticket: { ...item(1).ticket, snoozed: true } }))).toBeNull();
  });
});

describe('listGroups', () => {
  it('orders Blocked on you by wait, Ready for review by readyAt, and In progress by run start', () => {
    const groups = listGroups(
      snapshot([
        item(1, { status: 'in-review', readyAt: NOW - 3000 }),
        item(2, { status: 'running', readyAt: NOW - 5000, sessions: [session()] }),
        item(3, { status: 'finished', readyAt: NOW - 1000 }),
        item(4, { status: 'blocked', statusAt: NOW - 100 }),
        item(5, { status: 'failed', statusAt: NOW - 200 }),
        item(6, { status: 'running', runStartedAt: NOW - 10, sessions: [session()] }),
        item(7, { status: 'setup', runStartedAt: NOW - 20, sessions: [session()] }),
      ]),
    );
    const ids = (rows: unknown[]) => rows.map((row) => (row as WorkItemView).id);

    expect([ids(groups.blocked), ids(groups.review), ids(groups.progress)]).toEqual([
      [5, 4],
      [2, 1, 3],
      [7, 6],
    ]);
  });

  it('keeps a Ready for review row in its place while its turn changes', () => {
    const rows = (first: Partial<WorkItemView>) =>
      listGroups(snapshot([item(1, { readyAt: NOW - 3000, ...first }), item(2, { status: 'in-review', readyAt: NOW - 2000 }), item(3, { status: 'finished', readyAt: NOW - 1000 })])).review.map(
        (row) => (row as WorkItemView).id,
      );

    expect(rows({ status: 'in-review', statusAt: NOW })).toEqual([1, 2, 3]);
    expect(rows({ status: 'running', statusAt: NOW, sessions: [session()] })).toEqual([1, 2, 3]);
    expect(rows({ status: 'queued', statusAt: NOW })).toEqual([1, 2, 3]);
  });
});

describe('waitTexts', () => {
  it('words each reason a queued row waits, with what ends it', () => {
    expect(
      waitTexts(
        item(1, {
          status: 'queued',
          waits: [
            { kind: 'slot', used: 2, limit: 2 },
            { kind: 'playbook', playbook: 'dev:review-pr', used: 1, limit: 1 },
            { kind: 'session', sessionId: 's2', shortId: null },
            { kind: 'snoozed' },
            { kind: 'blockers', blockers: [{ url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'Migrate the schema' }] },
          ],
        }),
      ),
    ).toEqual([
      { text: 'Queued · 2 of 2 sessions running', title: 'Volant Code runs at most 2 sessions at the same time (Settings › Sessions). Volant Code will start this work item when fewer than 2 are running. The limit does not apply when you approve a work item.' },
      { text: 'Queued · 1 of 1 dev:review-pr sessions running', title: 'Volant Code runs at most 1 dev:review-pr sessions at the same time (Settings › Playbooks). Volant Code will start this work item when fewer than 1 are running. The limit does not apply when you approve a work item.' },
      { text: 'Queued until the running session finishes its turn', title: 'Session s2 of this work item is running or waiting on a question. Volant Code will start this work item when that session\'s turn ends.' },
      { text: 'Queued until the snooze ends', title: 'The ticket is snoozed.' },
      { text: 'Queued until #12 is closed', title: 'Open issues that block this ticket:\n#12 Migrate the schema' },
    ]);
  });
});

describe('rowTime', () => {
  it('shows the time in queue, or the done time on an unsnoozed Done row, with what it counts from when', () => {
    expect(rowTime(item(1, { status: 'blocked', statusAt: NOW - 3 * 3_600_000 }), NOW)).toEqual({ text: '3h', label: 'Blocked since', at: NOW - 3 * 3_600_000 });
    expect(rowTime(item(1, { status: 'done', doneAt: NOW - 2 * 86_400_000, arrivedAt: NOW - 5 * 86_400_000 }), NOW)).toEqual({
      text: `${new Date(NOW - 2 * 86_400_000).getMonth() + 1}/${new Date(NOW - 2 * 86_400_000).getDate()}`,
      label: 'In your queue from',
      at: NOW - 5 * 86_400_000,
      until: NOW - 2 * 86_400_000,
    });
    // A snoozed Done row counts its time in queue up to its done time.
    expect(rowTime(item(1, { status: 'done', doneAt: NOW - 2 * 86_400_000, arrivedAt: NOW - 5 * 86_400_000, ticket: { ...item(1).ticket, snoozed: true } }), NOW)).toEqual({ text: '3d', label: 'In your queue from', at: NOW - 5 * 86_400_000, until: NOW - 2 * 86_400_000 });
  });
});

describe('priorityTitle', () => {
  it('names the rating of a priority ticket only', () => {
    expect(priorityTitle(triage({ immediacy: 'BLOCKING', severity: null }))).toBe('Urgency: BLOCKING   Severity: ?');
    expect(priorityTitle(triage({ immediacy: 'NON-BLOCKING', severity: 'LOW' }))).toBeNull();
    expect(priorityTitle(null)).toBeNull();
  });
});

describe('errorNotices and setupNotices', () => {
  it('lists every configuration error by a stable ID, none dismissible, and what an unconfigured Volant Code folder lacks', () => {
    expect(errorNotices(snapshot([], { errors: { settings: 'bad JSON', playbooks: ['dev/x.md: no description'], hooks: 'malformed', sources: { zoho: 'no token' } } }))).toEqual([
      { id: 'settings', class: 'action', text: 'Settings: bad JSON', dismiss: null, action: { kind: 'settings', label: 'Open Settings' } },
      { id: 'playbook:dev/x.md', class: 'action', text: 'Playbook dev/x.md: no description', dismiss: null, action: { kind: 'settings', label: 'Open Settings' } },
      { id: 'hooks', class: 'action', text: 'Hooks: malformed', dismiss: null },
      { id: 'source:zoho', class: 'action', text: 'zoho: no token', dismiss: null, action: { kind: 'poll', label: 'Check again' } },
    ]);
    expect(errorNotices(snapshot([]))).toEqual([]);
    expect(setupNotices(snapshot([]))).toEqual([]);
    // One that is on but could not be built, as a joined project's without its plugin, is not named as off.
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [{ name: 'forum', project: 'p', kind: 'forum', label: 'Forum', enabled: true }] }))).toEqual([]);
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [{ name: 'github', project: 'p', kind: 'github', label: 'GitHub', enabled: false }], playbooks: [] })).map(({ id, text, action }) => ({ id, text, action }))).toEqual([
      { id: 'setup:sources', text: 'No source is on.', action: { kind: 'sources', label: 'Turn on a source…' } },
      { id: 'setup:playbooks', text: 'No task playbooks are loaded. Add task playbooks under "playbooks" in C:\\Users\\me\\.claude\\volant\\settings.json.', action: { kind: 'settings', label: 'Open Settings' } },
    ]);
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [] })).map((one) => one.text)).toEqual(['No source is set up. Add a source in C:\\Users\\me\\.claude\\volant\\settings.json.']);
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [], configDir: '/home/me/.claude/volant' })).map((one) => one.text)).toEqual(['No source is set up. Add a source in /home/me/.claude/volant/settings.json.']);
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [{ name: 'github', project: 'p', kind: 'github', label: 'GitHub', enabled: false }], playbooks: [] })).every((one) => one.dismiss === null)).toBe(true);
  });
});

describe('limitTexts', () => {
  const RESET = NOW + 2 * 3_600_000;
  const limit = { kind: 'usage' as const, window: 'five_hour', resetsAt: RESET, exact: true, cli: true, message: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)", since: NOW, at: NOW, launchId: null, attempts: 0, nextAt: RESET + 180_000 };
  const time = (at: number) => limitTime(at, NOW);

  it("shows the reset Claude Code waits for itself, with Volant Code's own attempt in the tooltip", () => {
    const [text] = limitTexts(item(1, { status: 'running', sessions: [session({ harnessRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: limit })] }), NOW);

    expect(text).toEqual({ text: `Usage limit · resumes ${time(RESET)}`, title: `${limit.message}\nClaude Code continues on its own after the reset. If the session has not continued by ${time(RESET + 180_000)}, Volant Code will continue the session.` });
  });

  it("shows the server's next attempt: resumes before the first, retries after one or without a reset time", () => {
    const held = (patch: object) => limitTexts(item(1, { status: 'running', sessions: [session({ harness: 'codex', harnessRecord: threadRecord(null), state: 'failed', stateDetail: 'rate_limit', rateLimit: { ...limit, ...patch } })] }), NOW)[0]!.text;

    expect(held({ cli: false, nextAt: RESET + 60_000 })).toBe(`Usage limit · resumes ${time(RESET + 60_000)}`);
    expect(held({ cli: false, resetsAt: null, nextAt: NOW + 300_000 })).toBe(`Usage limit · retries ${time(NOW + 300_000)}`);
    expect(held({ attempts: 2, nextAt: NOW + 600_000 })).toBe(`Usage limit · retries ${time(NOW + 600_000)}`);
  });

  it("shows the server's next attempt only while it will make it", () => {
    const codex = { harness: 'codex', harnessRecord: threadRecord(null), state: 'failed', stateDetail: 'rate_limit' } as const;
    const shown = (status: 'running' | 'blocked' | 'setup' | 'done', patch: object, rateLimit: object = {}, snoozed = false, more: object[] = []) => {
      const one = item(1, { status, sessions: [...more.map((extra) => session(extra)), session({ ...codex, rateLimit: { ...limit, cli: false, nextAt: RESET + 60_000, ...rateLimit }, ...patch })] });

      return limitTexts({ ...one, ticket: { ...one.ticket, snoozed } }, NOW)[0]?.text ?? null;
    };

    expect(shown('running', {})).toBe(`Usage limit · resumes ${time(RESET + 60_000)}`);
    expect(shown('setup', { kind: 'setup' })).toBe(`Usage limit · resumes ${time(RESET + 60_000)}`);
    expect(shown('blocked', { kind: 'child' })).toBe(`Usage limit · resumes ${time(RESET + 60_000)}`);
    // A work item its turn's failure blocked, as Codex's systemError did before its limit arrived, waits on the operator, not on the server.
    expect(shown('blocked', {})).toBeNull();
    expect(shown('done', { kind: 'child' })).toBeNull();
    expect(shown('running', {}, {}, true)).toBeNull();
    expect(shown('running', { launchId: 'launch-2' })).toBeNull();
    // The last attempt's wait ends in the timeout, which blocks the work item instead.
    expect(shown('running', {}, { attempts: 6, nextAt: NOW + 3_600_000 })).toBeNull();
    expect(shown('running', {}, { resetsAt: null, since: NOW - 27 * 3_600_000 })).toBeNull();
    // Claude Code's own wait still shows, without the server's attempt.
    const [cli] = limitTexts(item(1, { status: 'blocked', limitContinues: 'Claude Code continues on its own', sessions: [session({ harnessRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: limit })] }), NOW);
    expect(cli).toEqual({ text: `Usage limit · resumes ${time(RESET)}`, title: `${limit.message}\nClaude Code continues on its own after the reset.` });
  });

  it('says Rate limited only for a harness throttle, and Usage limit for a quota', () => {
    const shown = (kind: 'usage' | 'throttle', status: 'running' | 'blocked', patch: object) => limitTexts(item(1, { status, sessions: [session({ state: 'failed', stateDetail: 'rate_limit', rateLimit: { ...limit, kind }, ...patch })] }), NOW)[0]!.text;

    expect(shown('throttle', 'running', { harnessRecord: heldRecord(true) })).toBe(`Rate limited · resumes ${time(RESET)}`);
    expect(shown('usage', 'running', { harnessRecord: heldRecord(true) })).toBe(`Usage limit · resumes ${time(RESET)}`);
    expect(shown('throttle', 'blocked', { kind: 'setup', state: 'ended' })).toBe(`Rate limited · resets ${time(RESET)}`);
    expect(shown('usage', 'blocked', { kind: 'setup', state: 'ended' })).toBe(`Usage limit · resets ${time(RESET)}`);
  });

  it('shows the reset of a blocked setup outside the holder until it passes, and nothing once a turn runs, without a limit, or when nothing can resume it', () => {
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ kind: 'setup', state: 'ended', released: true, rateLimit: limit })] }), NOW)[0]?.text).toBe(`Usage limit · resets ${time(RESET)}`);
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ kind: 'setup', state: 'ended', released: true, rateLimit: limit })] }), RESET)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ kind: 'setup', state: 'running', rateLimit: limit })] }), NOW)).toEqual([]);
    // Its title says to retry, so it shows only while Retry is offered: not before the session ends.
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ kind: 'setup', state: 'failed', rateLimit: limit })] }), NOW)).toEqual([]);
    // Sessions an earlier server ran outside the holder or as codex exec cannot be resumed, so they have nothing to continue.
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ state: 'ended', released: true, rateLimit: limit })] }), NOW)).toEqual([]);
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ harness: 'codex', state: 'ended', released: true, rateLimit: limit })] }), NOW)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ state: 'running', rateLimit: limit })] }), NOW)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ harnessRecord: heldRecord(true), state: 'running', rateLimit: limit })] }), NOW)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ harnessRecord: heldRecord(true), state: 'idle' })] }), NOW)).toEqual([]);
  });

  it("reads whether Volant Code holds the session from its view's held fact, not from whether it takes messages", () => {
    const shown = (held: boolean, noMessages: string | null) => {
      const stored = session({ harnessRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: limit });

      return item(1, { status: 'running', sessions: [session({ harnessRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: limit, view: { ...stored.view, held, noMessages } })] });
    };

    expect(limitTexts(shown(true, 'Not now.'), NOW)).toHaveLength(1);
    expect(limitTexts(shown(false, null), NOW)).toEqual([]);
  });

  it('tells the operator to retry a setup blocked at a limit after the reset', () => {
    const setup = item(1, { status: 'blocked', error: SETUP_AT_LIMIT, sessions: [session({ kind: 'setup', harness: 'codex', state: 'ended', released: true, rateLimit: limit })] });

    expect(limitTexts(setup, NOW)).toEqual([{ text: `Usage limit · resets ${time(RESET)}`, title: `${limit.message}\nRetry the worktree setup after the reset.` }]);
  });

  it('shows a setup blocked at a limit as a wait on the operator, in Blocked on you with a warning stripe, and offers Retry as its main control', () => {
    const setup = item(1, { status: 'blocked', error: SETUP_AT_LIMIT, sessions: [session({ kind: 'setup', state: 'ended', released: true, rateLimit: limit })] });

    expect(groupOf(setup)).toBe('blocked');
    expect(stripeOf(setup)).toBe('warning');
    expect(mainOf(setup)).toBe('Retry');
    expect(sends(rowOf(setup), 'retry')).toEqual({ type: 'retry', workItemId: 1 });
    // Resumed, the setup session goes on, so Retry would start a second one; blocked for another cause, the work item has nothing to retry.
    expect(labels({ ...setup, sessions: [session({ kind: 'setup', state: 'running', rateLimit: limit })] })).not.toContain('Retry');
    expect(labels(item(1, { status: 'blocked', error: null, sessions: [session({ state: 'ended' })] }))).not.toContain('Retry');
  });

  it('names another day by its weekday and date', () => {
    expect(limitTime(NOW + 26 * 3_600_000, NOW)).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/);
    expect(limitTime(NOW, NOW)).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
  });

  it("explains a queued start held by its harness's usage limit", () => {
    const [wait] = waitTexts(item(1, { status: 'queued', waits: [{ kind: 'limit', harness: 'codex', until: RESET }] }));

    expect(wait!.text).toBe(`Queued until the usage limit resets, ${limitTime(RESET, null)}`);
    expect(wait!.title).toContain('A Codex session stopped at a usage limit');
    // A harness no longer registered is named by its ID, never as Claude.
    expect(waitTexts(item(1, { status: 'queued', waits: [{ kind: 'limit', harness: 'gemini', until: RESET }] }))[0]!.title).toContain('A gemini session stopped at a usage limit, so Volant Code will not start new gemini sessions until');
  });
});

// Row controls may offer operator events, never events reported by a session.
const sessionEvent = { type: 'session-started', sessionId: 's1', nativeSessionId: null, shortId: 's1' } as const;
// @ts-expect-error An action cannot send a session event.
const invalidEvent: RowOperatorEvent = sessionEvent;
void invalidEvent;

/** Runs `run` as if on `platform`, which decides how folders compare and split. */
function onPlatform(platform: NodeJS.Platform, run: () => void): void {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')!;

  try {
    Object.defineProperty(process, 'platform', { value: platform });
    run();
  } finally {
    Object.defineProperty(process, 'platform', own);
  }
}
