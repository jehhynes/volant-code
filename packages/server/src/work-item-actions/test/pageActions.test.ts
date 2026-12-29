import { t } from '@volant/shared/language/serverTexts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readModel, actionRowOf, listedRow } from '../../read-model/readModel.js';
import type { ReadModel } from '../../read-model/readModel.js';
import { approvalOf, item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import type { RowOperatorEvent } from '../../read-model/rows.js';
import { BUILT_IN_ACTIONS } from '../builtInActions.js';
import { runAction, workAction, workActionRegistry } from '../workActions.js';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { WorkActions } from '../workActions.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { heldRecord } from '@volant/claude';

describe('pageActions', () => {
  const WINDOWS = 'C:/vc/windows';
  const rowOf = (one: ReturnType<typeof item>) => listedRow(readModel(snapshot([one]), NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { workItemId: one.id })!;
  /** What the action `id` sends to the flow on work item `workItemId`'s row in `list`: `{ event }`, or why not. */
  const sends = (view: ReturnType<typeof snapshot>, list: ReadModel, workItemId: number, id: string, extra: RowControl, actions: WorkActions = WORK_ACTIONS) => {
    let sent: RowOperatorEvent | null = null;
    const why = runAction(actions, actionRowOf(list, view, { workItemId })!, id, extra, { send: (event) => ((sent = event), null) });

    return why === null ? { event: sent } : typeof why === 'string' ? { refused: why } : { refused: why.error, code: why.code };
  };
  /** What the action `id` sends on the row of the one work item `one`. */
  const sendsOn = (one: ReturnType<typeof item>, id: string, extra: RowControl) => {
    const view = snapshot([one]);

    return sends(view, readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), one.id, id, extra);
  };

  it("offers the row's Start, Approve, Retry, state controls and Delete in menu order, its main control, and asks before Stop session and Delete", () => {
    const unstarted = rowOf(item(1, { status: 'unstarted' }));

    expect(unstarted.actions.map((one) => one.label)).toEqual(['Start', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    expect(unstarted.actions.find((one) => one.id === 'delete')?.form).toEqual({ question: 'Delete gh 101?', subtitle: null, detail: expect.stringContaining('Deletes the work item') as string, action: 'Delete', danger: true, clear: null, fields: [] });
    expect(unstarted.actions.map((one) => one.group)).toEqual(['main', 'state', 'state', 'notes', 'notes', 'notes', 'asking']);
    expect((rowOf(item(2, { status: 'in-review', approval: approvalOf(2) }))).actions[0]).toEqual({ id: 'approve', label: 'Approve', icon: 'check', group: 'main', form: null });
    expect((rowOf(item(3, { status: 'failed' }))).actions.map((one) => one.id)).toContain('retry');

    const running = rowOf(item(4, { status: 'running', sessions: [session({ id: 's4', workItemId: 4, harnessRecord: heldRecord(true), state: 'running' })] }));
    const stop = running.actions.find((one) => one.id === 'stop');

    expect(stop?.form).toMatchObject({ action: 'Stop session', question: `Stop the session for ${running.ticket}?`, danger: true, clear: null, fields: [] });
    expect(running.actions.map((one) => one.id).at(-1)).toBe('delete');
  });

  it('keeps Approve and Open report in place, Approve waiting, while the agent works on a message, and drops both once Approve used the review', () => {
    const review = { draft: '@7', caption: 'ship' };
    const at = (status: 'running' | 'in-review', change: Partial<ReturnType<typeof approvalOf>>) => item(1, { status, readyAt: NOW, approval: approvalOf(1, { ...review, ...change }), sessions: [session({ state: status === 'running' ? 'running' : 'idle' })] });
    const shown = (one: ReturnType<typeof item>) => [rowOf(one).actions.find(({ id }) => id === 'approve'), rowOf(one).opens.some(({ label }) => label === 'Open report')];
    const ship = { id: 'approve', label: 'Ship', icon: 'check', group: 'main', form: null };

    expect(shown(at('in-review', {}))).toEqual([ship, true]);
    expect(shown(at('running', { state: 'pending' }))).toEqual([{ ...ship, disabled: t('row.approveWaits.tip') }, true]);
    expect(sendsOn(at('running', { state: 'pending' }), 'approve', {})).toMatchObject({ refused: t('row.approveWaits.tip') });
    expect(shown(at('running', { sending: 'm-1' }))).toEqual([undefined, false]);
  });

  it("builds the action from the row's own offer, adds only Snooze's wake time to an action that takes no draft, and refuses one the row does not offer", () => {
    const workItem = item(1, { status: 'unstarted' });

    const none = { refused: 'This action is no longer available for the work item.', code: 'not-offered' };

    expect(sendsOn(workItem, 'start', { until: 5 })).toEqual({ event: { type: 'start', workItemId: 1 } });
    expect(sendsOn(workItem, 'snooze', { until: 5 })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: 5 } });
    expect(sendsOn(workItem, 'approve', { until: null })).toEqual(none);
    expect(sendsOn(workItem, 'reopen', { until: null })).toEqual(none);
    // A review's caption names the button only: it is still Approve.
    const shipped = item(2, { status: 'in-review', approval: approvalOf(2, { caption: 'ship' }) });

    expect(rowOf(shipped).actions[0]).toEqual({ id: 'approve', label: 'Ship', icon: 'check', group: 'main', form: null });
    expect(sendsOn(shipped, 'approve', { until: null })).toEqual({ event: { type: 'approve', workItemId: 2 } });
    // A letter outside the Basic Multilingual Plane is capitalized whole.
    expect(rowOf(item(3, { status: 'in-review', approval: approvalOf(3, { caption: '\u{10428}x' }) })).actions[0]?.label).toBe('\u{10400}x');
    expect(sendsOn(workItem, 'acme-archive', { until: null })).toEqual(none);
  });

  it("asks for Snooze's wake time over the ticket's title, and takes no text", () => {
    const workItem = item(1, { status: 'unstarted' });
    const snooze = rowOf(workItem).actions.find((one) => one.id === 'snooze')!;

    expect(snooze.form).toEqual({ question: 'Snooze', subtitle: workItem.ticket.title, detail: null, action: 'Snooze', danger: false, clear: null, fields: [{ kind: 'wake', key: 'until', label: 'Snooze until' }] });
    expect(sendsOn(workItem, 'snooze', { until: null, text: 'not a field' })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: null } });
  });

  it('runs the same action by its ID after its label is reworded', () => {
    const workItem = item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] });
    const reworded = workActionRegistry(
      BUILT_IN_ACTIONS.map(({ id, action }) =>
        workAction(id, {
          ...action,
          offer: (row) => {
            const offer = action.offer(row);

            return offer === null ? null : { ...offer, label: `${offer.label} now` };
          },
        }),
      ),
    );
    const view = snapshot([workItem]);
    const list = readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const renamed = readModel(view, NOW, WINDOWS, LINK_KINDS, reworded);
    const extra = { until: 5, text: 'Use staging' };

    expect((listedRow(renamed, { workItemId: 1 })!).actions.map((one) => one.label)).toContain('Start now');
    expect((listedRow(renamed, { workItemId: 1 })!).actions.map((one) => [one.id, one.group])).toEqual((listedRow(list, { workItemId: 1 })!).actions.map((one) => [one.id, one.group]));

    for (const { id } of (listedRow(list, { workItemId: 1 })!).actions) {
      const before = sends(view, list, 1, id, extra);

      expect(before).toHaveProperty('event');
      expect(sends(view, renamed, 1, id, extra, reworded)).toEqual(before);
    }
  });

  it("offers Reopen with the state controls, and a Ready for review row its state and notes controls, with no Move controls", () => {
    const done = rowOf(item(1, { status: 'done', doneAt: NOW, reopenable: true }));

    expect(done.actions.map((one) => [one.label, one.group, one.icon])).toEqual([['Reopen', 'state', 'issue-reopened'], ['Customize…', 'notes', 'edit'], ['Pin…', 'notes', 'pin'], ['Add comment…', 'notes', 'comment'], ['Delete', 'asking', 'trash']]);
    expect(sendsOn(item(1, { status: 'done', doneAt: NOW, reopenable: true }), 'reopen', { until: null })).toEqual({ event: { type: 'reopen', workItemId: 1 } });

    const reviewed = snapshot([item(1, { status: 'in-review', readyAt: NOW - 3 }), item(2, { status: 'in-review', readyAt: NOW, approval: approvalOf(2) }), item(3, { status: 'in-review', readyAt: NOW - 1 })]);
    const middle = listedRow(readModel(reviewed, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { workItemId: 2 })!;

    expect([...new Set(middle.actions.map((one) => one.group))]).toEqual(['main', 'state', 'notes', 'asking']);
  });

  it("takes a start draft's guidance, edited prompt, playbook and model on Start, and sets a form's text and changed choice as the server's own fields", () => {
    const workItem = item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] });

    // Start has no form: the page's start draft sends the box and its choices with it; a blank box sends no guidance.
    expect(rowOf(workItem).actions.find((one) => one.id === 'start')?.form).toBeNull();
    expect(sendsOn(workItem, 'start', { until: null, text: '  Use the staging DB ', choice: 'dev:fix' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: '  Use the staging DB ', playbook: 'dev:fix' } });
    expect(sendsOn(workItem, 'start', { until: null, text: '   ' })).toEqual({ event: { type: 'start', workItemId: 1 } });
    expect(sendsOn(workItem, 'start', { until: null, prompt: 'Build it small.' })).toEqual({ event: { type: 'start', workItemId: 1, prompt: 'Build it small.' } });
    // A start takes the page's harness, model and mode for its task session; another action ignores them.
    const model = { harness: 'codex', model: { follow: 'gpt' }, permission: { harness: 'codex', mode: 'auto' } } as const;
    expect(sendsOn(workItem, 'start', { until: null, model })).toEqual({ event: { type: 'start', workItemId: 1, choice: model } });
    expect(sendsOn(workItem, 'start', { until: null, model: { harness: 'codex' } })).toEqual({ refused: t('row.chooseStartMode.error') });
    expect(sendsOn(workItem, 'start', { until: null, mode: 'structured' })).toEqual({ event: { type: 'start', workItemId: 1, mode: 'structured' } });
    expect(sendsOn(workItem, 'comment', { until: null, text: 'Noted', model, mode: 'structured' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Noted' } });
    expect(sendsOn(workItem, 'comment', { until: null, text: 'Asked Ana' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Asked Ana' } });
    expect(sendsOn(workItem, 'comment', { until: null })).toEqual({ refused: 'Type the comment first.' });

    const adhocItem = item(2, { status: 'unstarted', playbook: null, taskPrompt: 'Fix the build', ticket: { ...item(2).ticket, source: 'adhoc', sourceKey: '9', url: '' } });

    // An ad-hoc work item's Start is its main action, and its box's prompt goes with it.
    expect(rowOf(adhocItem).actions.find((one) => one.group === 'main')?.id).toBe('start');
    expect(rowOf(adhocItem).actions.map((one) => one.id)).not.toContain('start-with-prompt');
    expect(sendsOn(adhocItem, 'start', { until: null, prompt: 'Fix the tests' })).toEqual({ event: { type: 'start', workItemId: 2, prompt: 'Fix the tests' } });
  });

  it("offers Customize… on every work item with its name, icon, color and pin, Reset and the ticket's title only while customized, and sends each field it is given", () => {
    const open = item(1, { status: 'unstarted' });
    const customize = (one: ReturnType<typeof item>) => rowOf(one).actions.find((action) => action.id === 'customize');

    expect(customize(open)).toEqual({
      id: 'customize',
      label: 'Customize…',
      icon: 'edit',
      group: 'notes',
      form: {
        question: 'Customize work item',
        subtitle: null,
        detail: null,
        action: 'Save',
        danger: false,
        clear: null,
        fields: [
          { kind: 'line', key: 'text', label: 'Name', text: 'Issue <1>', max: 120 },
          { kind: 'icon', key: 'icon', label: 'Tile', value: null, shapes: null, required: false },
          { kind: 'letter', key: 'letter', value: null },
          { kind: 'color', key: 'color', label: 'Color', value: null },
          { kind: 'check', key: 'pinned', label: 'Pin to the side bar', value: false },
        ],
      },
    });

    const customized = customize(item(2, { status: 'done', doneAt: NOW, name: 'Badge', icon: 'rocket', color: 'green', pinnedAt: NOW }))!.form!;

    expect(customized).toMatchObject({ clear: 'Reset', fields: [{ kind: 'line', text: 'Badge', note: 'Ticket title: Issue <2>' }, { kind: 'icon', value: 'rocket' }, { kind: 'letter', value: null }, { kind: 'color', value: 'green' }, { kind: 'check', value: true }] });
    expect(customized.fields[1]).toMatchObject({ shapes: expect.arrayContaining([['path', expect.objectContaining({ d: expect.any(String) as unknown })]]) as unknown });
    // An icon alone, or a color alone, offers Reset too.
    expect(customize(item(3, { status: 'unstarted', color: 'teal' }))?.form?.clear).toBe('Reset');
    expect(customize(item(3, { status: 'unstarted', letter: 'R' }))?.form?.fields[2]).toEqual({ kind: 'letter', key: 'letter', value: 'R' });
    expect(customize(item(3, { status: 'unstarted', letter: 'R' }))?.form?.clear).toBe('Reset');
    // A pinned work item's Reset keeps its pin and tile, so it is offered only with a tile and a name or color to clear.
    expect(customize(item(3, { status: 'unstarted', icon: 'rocket', pinnedAt: NOW }))?.form?.clear).toBeNull();
    expect(customize(item(3, { status: 'unstarted', letter: 'R', color: 'teal', pinnedAt: NOW }))?.form?.clear).toBe('Reset');
    expect(customize(item(3, { status: 'unstarted', color: 'teal', pinnedAt: NOW }))?.form?.clear).toBeNull();

    expect(sendsOn(open, 'customize', { text: '  Inbox badge ', icon: 'rocket', color: 'green', pinned: true })).toEqual({ event: { type: 'customize', workItemId: 1, name: 'Inbox badge', icon: 'rocket', color: 'green', pinned: true } });
    expect(sendsOn(open, 'customize', { icon: null, letter: 'R' })).toEqual({ event: { type: 'customize', workItemId: 1, icon: null, letter: 'R' } });
    // Reset sends the box empty and no icon, letter or color, and leaves the pin out; a field not sent stays as it is.
    expect(sendsOn(open, 'customize', { text: '', icon: null, letter: null, color: null })).toEqual({ event: { type: 'customize', workItemId: 1, name: null, icon: null, letter: null, color: null } });
    expect(sendsOn(open, 'customize', {})).toEqual({ event: { type: 'customize', workItemId: 1 } });

    // A pool ticket has no work item to customize or pin.
    const view = snapshot([], { pool: [pool(4)] });
    const poolRow = listedRow(readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { ticketId: 4 })!;

    expect(poolRow.actions.map((one) => one.id)).not.toContain('customize');
    expect(poolRow.actions.map((one) => one.id)).not.toContain('pin');
  });

  it('offers Pin… asking for a tile and a color on a work item without a tile, Pin on one with a tile, and Unpin on a pinned one', () => {
    const loose = item(1, { status: 'unstarted', color: 'teal' });
    const iconed = item(3, { status: 'unstarted', icon: 'rocket' });
    const lettered = item(4, { status: 'unstarted', letter: 'R' });
    const pinned = item(2, { status: 'unstarted', pinnedAt: NOW });
    const pins = (one: ReturnType<typeof item>) => rowOf(one).actions.filter((action) => action.id === 'pin' || action.id === 'unpin');

    expect(pins(loose)).toEqual([
      {
        id: 'pin',
        label: 'Pin…',
        icon: 'pin',
        group: 'notes',
        form: {
          question: 'Pin work item',
          subtitle: 'Issue <1>',
          detail: null,
          action: 'Pin',
          danger: false,
          clear: null,
          fields: [
            { kind: 'icon', key: 'icon', label: 'Tile', value: null, shapes: null, required: true },
            { kind: 'letter', key: 'letter', value: null },
            { kind: 'color', key: 'color', label: 'Color', value: 'teal' },
          ],
        },
      },
    ]);
    // Pin… sends the tile and color with the pin, and nothing else it is sent.
    expect(sendsOn(loose, 'pin', { icon: 'bug', color: 'green' })).toEqual({ event: { type: 'customize', workItemId: 1, icon: 'bug', color: 'green', pinned: true } });
    expect(sendsOn(loose, 'pin', { letter: 'FX', text: 'Renamed', pinned: false })).toEqual({ event: { type: 'customize', workItemId: 1, letter: 'FX', pinned: true } });
    expect(pins(iconed)).toEqual([{ id: 'pin', label: 'Pin', icon: 'pin', group: 'notes', form: null }]);
    expect(pins(lettered)).toEqual([{ id: 'pin', label: 'Pin', icon: 'pin', group: 'notes', form: null }]);
    expect(sendsOn(iconed, 'pin', {})).toEqual({ event: { type: 'customize', workItemId: 3, pinned: true } });
    // A Pin… form sent after another device gave the work item a tile keeps the tile and color chosen in it.
    expect(sendsOn(lettered, 'pin', { icon: 'bug', color: 'green' })).toEqual({ event: { type: 'customize', workItemId: 4, icon: 'bug', color: 'green', pinned: true } });
    expect(pins(pinned)).toEqual([{ id: 'unpin', label: 'Unpin', icon: 'pinned', group: 'notes', form: null }]);
    expect(sendsOn(pinned, 'unpin', {})).toEqual({ event: { type: 'customize', workItemId: 2, pinned: false } });
    // Unpin takes nothing else.
    expect(sendsOn(pinned, 'unpin', { icon: null, letter: null, color: null })).toEqual({ event: { type: 'customize', workItemId: 2, pinned: false } });
    expect(sendsOn(pinned, 'pin', {})).toEqual({ refused: 'This action is no longer available for the work item.', code: 'not-offered' });
  });

  it("offers Mark done and no Retry on a done report's blocked check, whether its session is open or ended", () => {
    for (const state of ['idle', 'ended'] as const) {
      const blocked = item(1, { status: 'blocked', error: 'The session reported done, but Volant Code could not check whether the ticket is still assigned to you.', sessions: [session({ id: 's1', workItemId: 1, kind: 'task', state, outcome: 'done' })] });
      const row = rowOf(blocked);
      const ids = row.actions.map((one) => one.id);

      expect(row.main).toBeNull();
      expect(ids).toContain('mark-done');
      expect(ids).not.toContain('retry');
      expect(ids).not.toContain('retry-in');
    }
  });

  it('offers Retry, and Retry setup in another harness… by harness label, for a blocked setup whose session ended with no worktree linked', () => {
    const setup = (patch: Parameters<typeof session>[0] = {}) => session({ id: 's1', workItemId: 1, kind: 'setup', state: 'ended', ...patch });
    const blocked = item(1, { status: 'blocked', error: 'Stopped by you.', sessions: [setup()] });
    const row = rowOf(blocked);

    expect(row.actions.slice(0, 2).map((one) => [one.id, one.label, one.group])).toEqual([['retry', 'Retry', 'main'], ['retry-in', 'Retry setup in another harness…', 'work']]);
    expect(row.actions.find((one) => one.id === 'retry-in')!.form).toEqual({
      question: 'Retry worktree setup in another harness',
      subtitle: null,
      detail: "Worktree setup will start now in the harness you select. Your selection applies only to worktree setup, not to the work after setup.",
      action: 'Retry',
      danger: false,
      clear: null,
      fields: [{ kind: 'choice', key: 'choice', label: 'Harness', value: 'Claude', values: ['Claude', 'Codex'] }],
    });
    expect(sendsOn(blocked, 'retry-in', { until: null, choice: 'Codex' })).toEqual({ event: { type: 'retry', workItemId: 1, harness: 'codex' } });
    expect(sendsOn(blocked, 'retry-in', { until: null, choice: 'Claude' })).toEqual({ refused: 'Choose another harness.' });
    expect(sendsOn(blocked, 'retry', { until: null })).toEqual({ event: { type: 'retry', workItemId: 1 } });

    // Not while the session runs, after a worktree is linked, or for a task.
    const ids = (one: ReturnType<typeof item>) => rowOf(one).actions.map((action) => action.id);

    expect(ids(item(1, { status: 'blocked', sessions: [setup({ state: 'idle' })] }))).not.toContain('retry-in');
    const linked = (path: string) => item(1, { status: 'blocked', sessions: [setup()], worktrees: [{ id: 1, ticketId: 1, path, branch: null, linkedBy: 'report', linkedAt: 0 }] });
    const folder = mkdtempSync(join(tmpdir(), 'volant-wt-'));

    try {
      // A folder with no .git is no worktree.
      expect(ids(linked(folder))).toEqual(expect.arrayContaining(['retry', 'retry-in']));
      writeFileSync(join(folder, '.git'), 'gitdir: elsewhere\n');
      expect(ids(linked(folder))).toEqual(expect.arrayContaining(['retry']));
      expect(ids(linked(folder))).not.toContain('retry-in');
      // A linked worktree whose folder is gone counts as none, as the setup that Retry runs again does.
      expect(ids(linked(join(folder, 'gone')))).toEqual(expect.arrayContaining(['retry', 'retry-in']));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    expect(ids(item(1, { status: 'failed', sessions: [setup({ kind: 'task' })] }))).not.toContain('retry-in');
    expect(ids(item(1, { status: 'blocked', sessions: [setup({ kind: 'task' })] }))).not.toContain('retry');
  });
});
