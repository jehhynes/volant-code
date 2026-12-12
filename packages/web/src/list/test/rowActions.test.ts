import { describe, expect, it } from 'vitest';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import { rowActions } from '../rowActions.js';
import type { RowActionPorts } from '../rowActions.js';
import { rowKey } from '../listState.js';
import { Store } from '../../shell/store.js';
import { listRow, mainText, pageForm, scope } from '../../test/pageFixtures.js';
import { formSent } from '../../dialogs/dialogModel.js';
import { withStarts } from '../startTargets.js';
import type { PendingStart } from '../pendingStarts.js';

const comment: PageAction = { id: 'comment', label: 'Add comment…', icon: 'comment', group: 'notes', form: pageForm('Add a comment', 'Add comment', { fields: [mainText()] }) };
const done: PageAction = { id: 'done', label: 'Mark done', icon: 'check', group: 'state', form: null };
const handoff: PageAction = {
  id: 'continue',
  label: 'Continue in another harness…',
  icon: 'arrow-swap',
  group: 'work',
  form: pageForm('Continue in another harness', 'Continue', { fields: [{ kind: 'handoff', key: 'choice', label: 'Continue on' }, { kind: 'text', key: 'text', text: null, label: 'Note' }] }),
};
const target = (model: string, fits: boolean) => ({ id: `beta ${model}`, harness: 'beta', harnessLabel: 'Beta', model, modelLabel: model, fits, text: fits ? 'fits' : 'too big' });

/** The row controls over rows 1, the selected work item's, and 2; each call to the server waits until the test answers it. */
const setup = () => {
  const rows: PageRow[] = [listRow(1, { actions: [comment, done, handoff] }), listRow(2, { actions: [comment, done] })];
  const calls: Array<{ path: string; input: Record<string, unknown>; answer(value: unknown): void }> = [];
  const shown: string[] = [];
  const ports: RowActionPorts = {
    callRoute: (route, input) => new Promise((resolve) => calls.push({ path: route.path, input, answer: (value) => resolve(value as never) })),
    callRetrying: (route, build) => new Promise((resolve) => calls.push({ path: route.path, input: build(), answer: (value) => resolve(value as never) })),
    newOp: () => 'op',
    now: () => 0,
  };
  const actions = rowActions(new Store(), ports, { row: () => rows[0]!, rowByKey: (key) => rows.find((row) => rowKey(row) === key) ?? null }, { scope: () => scope }, { show: (text) => void shown.push(text), clear: () => void shown.push('clear') });

  return { actions, calls, shown };
};

describe("a row's controls (rowActions.ts)", () => {
  it("opens the selected work item's form, keeps what is entered, refuses another row's, and closes it on Cancel", () => {
    const { actions, calls } = setup();
    const changes: string[] = [];

    actions.subscribe((next) => void changes.push(next.dialog === null ? 'closed' : next.dialog.values.join()));
    actions.choose('item:2', 'comment');
    expect(actions.dialog()).toBeNull();

    actions.choose('item:1', 'comment');
    actions.enter(0, 'Asked Ana');
    expect(actions.dialog()).toMatchObject({ row: 'item:1', action: { id: 'comment' }, values: ['Asked Ana'] });
    // A field the form does not have changes nothing.
    actions.enter(4, 'x');
    actions.cancel();
    actions.cancel();
    expect(actions.dialog()).toBeNull();
    expect(changes).toEqual(['', 'Asked Ana', 'closed']);
    expect(calls).toEqual([]);
  });

  it('runs a control without a form at once, makes the others wait while it runs, and shows why the server refused it', async () => {
    const { actions, calls, shown } = setup();

    actions.choose('item:1', 'done');
    expect(actions.acting()).toBe(true);
    expect(calls.map((call) => call.input)).toEqual([{ scopeGen: 3, opId: 'op', workItemId: 1, id: 'done' }]);
    actions.choose('item:1', 'comment');
    expect(actions.dialog()).toBeNull();

    calls[0]!.answer({ failed: { status: 409, body: { error: 'It is done already.' } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(actions.acting()).toBe(false);
    expect(shown).toEqual(['It is done already.']);
  });

  it("sends the form's entries with its control and closes it once the server answers", async () => {
    const { actions, calls, shown } = setup();

    actions.choose('item:1', 'comment');
    actions.go({ text: 'Asked Ana' });
    expect(calls.map((call) => call.input)).toEqual([{ scopeGen: 3, opId: 'op', workItemId: 1, id: 'comment', text: 'Asked Ana' }]);
    // A second go while the first runs sends nothing.
    actions.go({ text: 'again' });
    expect(calls).toHaveLength(1);

    calls[0]!.answer({ value: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect([actions.dialog(), actions.acting(), shown]).toEqual([null, false, ['clear']]);
  });
  it("Continue in another harness… asks for the targets, chooses the server's, and sends the chosen target and the note under one operation", async () => {
    const { actions, calls, shown } = setup();
    const settle = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    actions.choose('item:1', 'continue');
    expect(actions.dialog()).toMatchObject({ handoff: 'loading', values: ['', ''] });
    expect(calls.map((call) => [call.path, call.input])).toEqual([['/v1/conversation/handoff-preview', { scopeGen: 3 }]]);

    calls[0]!.answer({ value: { messages: 3, tokens: 900, targets: [target('b-1', false), target('b-2', true)], chosen: 'beta b-2' } });
    await settle();
    expect(actions.dialog()).toMatchObject({ handoff: { chosen: 'beta b-2' }, values: ['beta b-2', ''] });

    actions.enter(1, ' Finish the tests. ');
    actions.go({ choice: 'beta b-2', text: ' Finish the tests. ' });
    expect(actions.acting()).toBe(true);
    expect(calls[1]).toMatchObject({ path: '/v1/conversation/handoff', input: { scopeGen: 3, opId: 'op', harness: 'beta', model: 'b-2', note: 'Finish the tests.' } });

    // Refused, the dialog stays open with why; sent again, it closes once the server answers.
    calls[1]!.answer({ failed: { status: 409, body: { error: 'A session of this work item runs again.' } } });
    await settle();
    expect([actions.dialog() !== null, actions.acting(), shown]).toEqual([true, false, ['A session of this work item runs again.']]);

    actions.go({ choice: 'beta b-2' });
    expect(calls[2]!.input).toMatchObject({ harness: 'beta', model: 'b-2', note: null });
    calls[2]!.answer({ value: { workItemId: 1, sessionId: 's2' } });
    await settle();
    expect([actions.dialog(), actions.acting(), shown.at(-1)]).toEqual([null, false, 'clear']);
  });

  it('shows why the targets could not be read, and drops an answer for a dialog that closed', async () => {
    const { actions, calls } = setup();

    actions.choose('item:1', 'continue');
    actions.cancel();
    calls[0]!.answer({ value: { messages: 1, tokens: 9, targets: [target('b-1', true)], chosen: 'beta b-1' } });
    await Promise.resolve();
    expect(actions.dialog()).toBeNull();

    actions.choose('item:1', 'continue');
    calls[1]!.answer({ failed: { status: 409, body: { error: 'The work item has no session to continue from.' } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(actions.dialog()).toMatchObject({ handoff: { error: 'The work item has no session to continue from.' }, values: ['', ''] });
  });

  it("sends a pool ticket's control to the environment that holds its row", async () => {
    const start: PageAction = { id: 'start', label: 'Start', icon: 'play', group: 'main', form: null };
    const laptopRow = { ...listRow(0, { workItemId: null, ticketId: 5, actions: [start] }), environment: 'https://laptop.example.ts.net', environmentId: 'env-b' };
    const sentTo: string[] = [];
    const client = (name: string): Pick<RowActionPorts, 'callRoute' | 'newOp'> => ({ callRoute: async (route) => (sentTo.push(`${name} ${route.path}`), { value: { done: true } } as never), newOp: () => 'op' });
    const ports: RowActionPorts = { ...client('shown'), callRetrying: async () => ({ value: {} }) as never, now: () => 0, clientOf: (address) => client(address ?? 'own') };
    const actions = rowActions(new Store(), ports, { row: () => null, rowByKey: (key) => (key === rowKey(laptopRow) ? laptopRow : null) }, { scope: () => scope }, { show: () => {}, clear: () => {} });

    actions.choose(rowKey(laptopRow), 'start');
    await new Promise((resolve) => setImmediate(resolve));
    expect(sentTo).toEqual(['https://laptop.example.ts.net /v1/conversation/pool-action']);
  });

  describe('on a row whose ticket may start in another environment', () => {
    const guided: PageAction = { id: 'start-with-guidance', label: 'Start with guidance…', icon: 'comment', group: 'work', form: pageForm('Start with guidance', 'Start', { fields: [{ kind: 'choice', key: 'choice', label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, mainText()] }) };
    const start: PageAction = { id: 'start', label: 'Start', icon: 'play', group: 'main', form: null };
    const desk = { address: 'https://desk.example.ts.net', id: 'env-a', name: 'desk', managing: true };
    const laptop = { address: 'https://laptop.example.ts.net', id: 'env-b', name: 'laptop', managing: false };
    const elsewhere = { source: 'board', kind: 'github', sourceKey: '7', url: 'https://github.com/acme/app/issues/7', shown: 'dev:build' };
    /** Row 1, waiting for Start, whose ticket starts on the laptop or on this computer by default; `move` changes where. */
    const choose = (place: 'laptop' | 'desk') => {
      const started: Array<Omit<PendingStart, 'state'>> = [];
      const shown: string[] = [];
      const at = (one: 'laptop' | 'desk') => withStarts(listRow(1, { ref: '#7', title: 'Fix the cache', actions: [start, guided], startElsewhere: elsewhere }), { project: 'acme', default: one === 'laptop' ? laptop : desk }, null);
      let row = at(place);
      const calls: Array<{ path: string; input: Record<string, unknown> }> = [];
      const ports: RowActionPorts = { callRoute: (route, input) => (calls.push({ path: route.path, input }), new Promise(() => {})), callRetrying: () => new Promise(() => {}), newOp: () => 'op', now: () => 0 };
      const actions = rowActions(new Store(), ports, { row: () => row, rowByKey: (key) => (key === rowKey(row) ? row : null) }, { scope: () => scope }, { show: (text) => void shown.push(text), clear: () => {} }, { start: (one) => void started.push(one) });
      const go = () => actions.go(formSent(actions.dialog()!)!);
      const move = (one: 'laptop' | 'desk') => void (row = at(one));

      return { actions, started, calls, shown, go, move };
    };
    const sent = (patch: Record<string, unknown>) => ({ destination: 'env-b', address: laptop.address, machine: 'laptop', ref: '#7', title: 'Fix the cache', input: { opId: 'op', project: 'acme', ...elsewhere, playbook: null, guidance: null, ...patch } });

    it('sends Start where it starts by default, and Start with guidance… with the playbook left to triage there or chosen', () => {
      const { actions, started, calls, go } = choose('laptop');

      actions.choose('item:1', 'start');
      actions.choose('item:1', 'start-in:env-b');
      actions.enter(1, 'Mind the cache');
      go();
      actions.choose('item:1', 'start-in:env-b');
      actions.enter(0, 'dev:fix');
      go();
      expect(started).toEqual([sent({}), sent({ guidance: 'Mind the cache' }), sent({ playbook: 'dev:fix' })]);
      expect([calls, actions.dialog()]).toEqual([[], null]);
    });

    it("keeps Start and Start with guidance… with the row's own environment where it is the default, and refuses a form whose place went", () => {
      // Each run waits for an answer that never comes, so each control gets its own row.
      const own = choose('desk');
      const guidedOwn = choose('desk');

      own.actions.choose('item:1', 'start');
      guidedOwn.actions.choose('item:1', 'start-with-guidance');
      guidedOwn.actions.enter(1, 'Mind the cache');
      guidedOwn.go();
      expect([own.calls.map((call) => call.input['id']), guidedOwn.calls.map((call) => [call.input['id'], call.input['text']]), own.started, guidedOwn.started]).toEqual([['start'], [['start-with-guidance', 'Mind the cache']], [], []]);
      // A form opened for the laptop, sent once the row starts the ticket on this computer, starts it nowhere and says why.
      const stale = choose('laptop');

      stale.actions.choose('item:1', 'start-in:env-b');
      stale.move('desk');
      stale.actions.enter(1, 'Mind the cache');
      stale.go();
      expect([stale.actions.dialog(), stale.calls, stale.started, stale.shown]).toEqual([null, [], [], ['This ticket can no longer start there.']]);
    });
  });
});
