import { describe, expect, it, vi } from 'vitest';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { scope } from '../../test/pageFixtures.js';
import { pageLayout } from '../pageLayout.js';
import { selectCommands } from '../selectCommands.js';
import { selection as selectionSlice } from '../selection.js';
import type { Target } from '../selection.js';
import { conversationEntry, viewEntry, viewState } from '../route.js';
import { Store } from '../store.js';
import { pageKey } from '../../test/pageKeys.js';

/**
 * The commands over the real selection and layout slices: `shown` is the scope the page shows, `phone` and `wide` its layout, `wanted` the work
 * item asked for before (1 unless given), `list` the operator's choice of the list over it, `flushing` the comments still waiting, and `asks`
 * whether the composer asks before a choice discards its draft's message, with the choices it holds meanwhile. `done`
 * records what the parts did, with the work item the selection asked for when the page kept its places and tabs and when it drew.
 */
const setup = (options: { shown?: ScopeView | null; phone?: boolean; wide?: boolean; list?: boolean; wanted?: number | null; flushing?: Promise<unknown> | null; asks?: { on: boolean; held: Array<() => void> } } = {}) => {
  const store = new Store();
  const sent: Target[] = [];
  const shown = options.shown === undefined ? scope : options.shown;
  const selection = selectionSlice(store, {
    key: () => pageKey('k'),
    shown: () => (shown?.workItemId == null ? null : { workItemId: shown.workItemId, sessionId: null }),
    kept: () => true,
    saving: () => options.flushing ?? null,
    send: (target) => {
      sent.push(target);
      return new Promise(() => undefined);
    },
    answered: () => undefined,
  });
  const layout = pageLayout(store, document.createElement('div'), selection, () => options.phone === true);
  const wanted = options.wanted === undefined ? 1 : options.wanted;

  if (wanted !== null) selection.choose({ workItemId: wanted, sessionId: null }, false);
  layout.chooseList(options.list ?? false);
  const done: string[] = [];
  const entries: Array<{ how: string; state: unknown; url: string }> = [];
  const history = {
    state: null as unknown,
    replaceState: (state: unknown, _unused: string, url?: string | URL | null) => {
      history.state = state;
      entries.push({ how: 'replace', state, url: String(url) });
    },
    pushState: (state: unknown, _unused: string, url?: string | URL | null) => {
      history.state = state;
      entries.push({ how: 'push', state, url: String(url) });
    },
  };
  const commands = selectCommands(
    { history, toast: { clear: (tone) => void done.push(`clear ${tone}`) }, routeId: () => null },
    {
      selection,
      session: { scope: () => shown },
      rowControl: { drop: () => (done.push('drop'), false) },
      tabs: { fold: () => void done.push('fold'), clearChoices: () => void done.push('chosen') },
      layout: { listing: layout.listing, chooseList: layout.chooseList, wide: () => options.wide === true, maximize: layout.maximize },
      cover: { end: () => void done.push('endCover') },
      parts: () => ({
        list: {
          focusRow: (key) => void done.push(`focusRow ${key}`),
          waitsForFocus: () => false,
          closeRowMenus: () => void done.push('closeRowMenus'),
          cancelDialog: () => void done.push('cancelDialog'),
          drawer: { close: () => void done.push('closeDrawer') },
        },
        links: { selected: (workItemId) => void done.push(`selected ${workItemId}`) },
        // With `asks`, the composer asks before the choice discards its draft's message, keeping the choice to make again.
        composer: { leave: () => void done.push('leave'), mayLeave: (go) => (options.asks?.on === true ? (options.asks.held.push(go), false) : true) },
        interactions: { leave: () => options.flushing ?? null },
        cardMic: { finish: () => undefined },
        cards: { drop: () => void done.push('drop') },
        workTabs: { remember: () => void done.push(`rememberTabs ${selection.wanted()}`) },
      }),
    },
  );

  return { commands, selection, layout, done, entries, sent, history };
};

describe('the selection commands', () => {
  it("keep the work item left's tabs before the selection takes another, and open it under its own head with the row control's form closed last", () => {
    const other = setup({ wide: true });

    other.commands.select(2);
    // The tabs kept are the work item left's.
    expect(other.done.filter((one) => one.startsWith('rememberTabs'))).toEqual(['rememberTabs 1']);
    expect([other.selection.wanted(), other.selection.placeholder(), other.sent]).toEqual([2, { workItemId: 2, error: null }, [{ workItemId: 2, sessionId: null }]]);
    expect(other.done.at(-1)).toBe('cancelDialog');
    // The row takes the focus, the pool ticket and the drawer give way, the composer leaves its draft and a refusal shown goes.
    expect(other.done).toEqual(expect.arrayContaining(['focusRow item:2', 'endCover', 'closeDrawer', 'leave', 'clear danger']));
    expect(other.layout.listChosen()).toBe(false);
    expect(other.entries).toEqual([{ how: 'replace', state: null, url: '#w=2' }]);
  });

  it('show the shown work item under its own head, on its Agent tab again where the tabs fold', () => {
    const same = setup({ wanted: 3 });

    same.commands.select(1);
    expect([same.selection.wanted(), same.selection.placeholder()]).toEqual([1, null]);
    expect(same.done).toContain('fold');

    const wide = setup({ wanted: 3, wide: true });

    wide.commands.select(1);
    expect(wide.done).not.toContain('fold');
  });

  it("adds a phone's conversation as a history entry over the list's, and keeps a control's select behind the phone's list there", () => {
    const phone = setup({ phone: true, list: true });

    phone.commands.select(2);
    expect(phone.entries).toEqual([
      { how: 'replace', state: null, url: '#list' },
      { how: 'push', state: { volantConversation: true }, url: '#w=2' },
    ]);
    expect([phone.layout.listChosen(), phone.layout.listing()]).toEqual([false, false]);

    const behind = setup({ phone: true, list: true });

    behind.commands.select(2, null, true);
    expect(behind.entries).toEqual([]);
    expect([behind.layout.listChosen(), behind.layout.listing(), behind.selection.wanted()]).toEqual([true, true, 2]);
    // In place: the drawer stays and the placeholder does not cover the list.
    expect(behind.done).not.toContain('closeDrawer');
    expect(behind.selection.placeholder()).toBeNull();

    // A phone's list shown before any work item was asked for gives way the same way.
    const first = setup({ phone: true, wanted: null });

    first.commands.select(2);
    expect(first.entries.map((one) => one.how)).toEqual(['replace', 'push']);
  });

  it('choose at once while the comments are on their way, and ask the server only then, for the last choice alone', async () => {
    let sent = (): void => undefined;
    const waiting: { flushing: Promise<void> | null } = { flushing: null };

    waiting.flushing = new Promise<void>((resolve) => (sent = resolve)).then(() => void (waiting.flushing = null));

    const waited = setup(waiting);

    expect(waited.commands.select(2)).toBe(true);
    expect([waited.selection.wanted(), waited.selection.placeholder(), waited.entries.at(-1)?.url]).toEqual([2, { workItemId: 2, error: null }, '#w=2']);
    waited.commands.select(3);
    expect(waited.done.filter((one) => one.startsWith('selected'))).toEqual(['selected 2', 'selected 3']);
    expect(waited.sent).toEqual([]);

    sent();
    await vi.waitFor(() => expect(waited.sent).toEqual([{ workItemId: 3, sessionId: null }]));
  });

  it("wait while the composer asks whether to discard its draft's message, and make the choice once it is discarded", () => {
    const asks = { on: true, held: [] as Array<() => void> };
    const asked = setup({ asks });

    expect(asked.commands.select(2)).toBe(false);
    asked.commands.openSession(1, 's0');
    // A row's control waiting for the choice is dropped.
    expect([asked.selection.wanted(), asked.sent, asked.done]).toEqual([1, [], ['drop']]);
    expect(asks.held).toHaveLength(2);

    // Discard leaves the draft and makes the choice again, which goes now that nothing is asked.
    asks.on = false;
    asks.held[0]!();
    expect(asked.selection.wanted()).toBe(2);
    expect(asked.done).toContain('leave');
  });

  it('show a session of the shown work item under its head, keeping its tabs and places', () => {
    const { commands, selection, done, sent } = setup();

    commands.openSession(1, 's0');
    expect([selection.wanted(), selection.pending(), selection.placeholder(), sent]).toEqual([1, 1, null, [{ workItemId: 1, sessionId: 's0' }]]);
    expect(done).toEqual(expect.arrayContaining(['endCover', 'leave', 'clear danger']));
  });

  it("open another work item's session as that work item opens, under its own head", () => {
    const { commands, selection, sent, entries } = setup();

    commands.openSession(2, 's9');
    expect([selection.placeholder(), sent, entries.at(-1)?.url]).toEqual([{ workItemId: 2, error: null }, [{ workItemId: 2, sessionId: 's9' }], '#w=2']);
  });

  it("replaces Settings' entry on a phone as a work item started from it opens, so closing Settings goes back over nothing", () => {
    const { commands, history, entries } = setup({ phone: true });

    history.state = viewState('settings');
    commands.select(9, null, false, null);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.how).toBe('replace');
    expect([viewEntry(history.state), conversationEntry(history.state)]).toEqual([null, true]);
  });
});
