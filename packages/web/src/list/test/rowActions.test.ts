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
import type { RemoteStart } from '../remoteStarts.js';

const comment: PageAction = { id: 'comment', label: 'Add comment…', icon: 'comment', group: 'notes', form: pageForm('Add a comment', 'Add comment', { fields: [mainText()] }) };
const retry: PageAction = { id: 'retry', label: 'Retry', icon: 'refresh', group: 'main', form: null };
const done: PageAction = { id: 'done', label: 'Mark done', icon: 'check', group: 'state', form: null };
/** The row controls over rows 1, the selected work item's, and 2; each call to the server waits until the test answers it. */
const setup = () => {
  const rows: PageRow[] = [listRow(1, { actions: [comment, done, retry] }), listRow(2, { actions: [comment, done] })];
  const calls: Array<{ path: string; input: Record<string, unknown>; answer(value: unknown): void }> = [];
  /** Whether a phone's list covers the conversation. */
  const listing = { now: false };
  const shown: string[] = [];
  const tones: Array<string | undefined> = [];
  const ports: RowActionPorts = {
    callRoute: (route, input) => new Promise((resolve) => calls.push({ path: route.path, input, answer: (value) => resolve(value as never) })),
    newOp: () => 'op',
    now: () => 0,
  };
  const actions = rowActions(new Store(), ports, { row: () => rows[0]!, rowByKey: (key) => rows.find((row) => rowKey(row) === key) ?? null }, { scope: () => scope }, { show: (text, tone) => void (shown.push(text), tones.push(tone)), clear: () => void shown.push('clear'), working: (text) => (shown.push(`${text}…`), { done: () => void shown.push(`${text} ✓`), failed: (why, tone) => void (shown.push(why), tones.push(tone)), close: () => void shown.push(`${text} ×`) }) }, () => listing.now);

  return { listing, actions, calls, shown, tones };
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

  it("shows a control the conversation does not in a card from the press, its check once answered, and one that ran from a dialog only then", async () => {
    const { actions, calls, shown } = setup();
    const settled = async () => { for (let turn = 0; turn < 3; turn++) await Promise.resolve(); };
    const title = listRow(1).title;

    // The card a menu showed before its work item was selected is the one that ends.
    const card = actions.card('item:1', 'done');

    expect([shown, actions.card('item:1', 'comment')]).toEqual([[`Mark done · ${title}…`], null]);
    actions.choose('item:1', 'done', card);
    expect(actions.card('item:1', 'done')).toBeNull();
    calls[0]!.answer({ value: {} });
    await settled();
    expect(shown.splice(0)).toEqual([`Mark done · ${title}…`, 'clear', `Mark done · ${title} ✓`]);

    // One that no longer runs takes its card back.
    actions.choose('item:2', 'done', actions.card('item:2', 'done'));
    expect(shown.splice(0)).toEqual([`Mark done · ${listRow(2).title}…`, `Mark done · ${listRow(2).title} ×`]);

    actions.choose('item:1', 'comment');
    actions.go({ text: 'Asked Ana' });
    expect(shown).toEqual([]);
    calls[1]!.answer({ value: {} });
    await settled();
    expect(shown.splice(0)).toEqual([`Add comment · ${title}…`, 'clear', `Add comment · ${title} ✓`]);

    // Open in VS Code, from the menu or History.
    void actions.runCommand();
    void actions.runCommand();
    expect([shown, calls.length]).toEqual([[`Open in VS Code · ${title}…`], 3]);
    calls[2]!.answer({ failed: { status: 409, body: { error: 'VS Code was not found.' } } });
    await settled();
    expect(shown).toEqual([`Open in VS Code · ${title}…`, 'VS Code was not found.']);
  });

  it("shows a card for the row's main control and its work only while a phone's list covers the conversation", () => {
    const { actions, shown, listing } = setup();

    expect([actions.card('item:1', 'retry'), shown]).toEqual([null, []]);
    listing.now = true;
    actions.card('item:1', 'retry');
    expect(shown).toEqual([`Retry · ${listRow(1).title}…`]);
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

  it('shows a refusal that says only "not now" as a plain card, and any other as a failure', async () => {
    const { actions, calls, shown, tones } = setup();

    for (const body of [{ error: 'At most 5 work items can be pinned. First unpin a work item.', code: 'not-now' }, { error: 'It is done already.' }]) {
      actions.choose('item:1', 'done');
      calls.at(-1)!.answer({ failed: { status: 409, body } });
      await Promise.resolve();
      await Promise.resolve();
    }

    expect([shown, tones]).toEqual([['At most 5 work items can be pinned. First unpin a work item.', 'It is done already.'], ['default', 'danger']]);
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
    expect([actions.dialog(), actions.acting(), shown.at(-1)]).toEqual([null, false, `Add comment · ${listRow(1).title} ✓`]);
  });
  it("sends a pool ticket's control to the environment that holds its row", async () => {
    const start: PageAction = { id: 'start', label: 'Start', icon: 'play', group: 'main', form: null };
    const laptopRow = { ...listRow(0, { workItemId: null, ticketId: 5, actions: [start] }), environment: 'https://laptop.example.ts.net', environmentId: 'env-b' };
    const sentTo: string[] = [];
    const client = (name: string): Pick<RowActionPorts, 'callRoute' | 'newOp'> => ({ callRoute: async (route) => (sentTo.push(`${name} ${route.path}`), { value: { done: true } } as never), newOp: () => 'op' });
    const ports: RowActionPorts = { ...client('shown'), now: () => 0, clientOf: (address) => client(address ?? 'own') };
    const actions = rowActions(new Store(), ports, { row: () => null, rowByKey: (key) => (key === rowKey(laptopRow) ? laptopRow : null) }, { scope: () => scope }, { show: () => {}, clear: () => {}, working: () => { throw new Error('Start has no card.'); } }, () => false);

    actions.choose(rowKey(laptopRow), 'start');
    await new Promise((resolve) => setImmediate(resolve));
    expect(sentTo).toEqual(['https://laptop.example.ts.net /v1/conversation/pool-action']);
  });
});
