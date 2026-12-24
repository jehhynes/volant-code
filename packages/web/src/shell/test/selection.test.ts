import { describe, expect, it, vi } from 'vitest';
import { Store } from '../store.js';
import { selection as selectionSlice } from '../selection.js';
import type { Target } from '../selection.js';
import { OTHER, pageKey } from '../../test/pageKeys.js';

describe('the selection across environments', () => {
  it("counts no answer of a select sent before the page left its environment, even after it came back to the same stream", async () => {
    const sent: Array<{ target: Target; answer(status: number): void }> = [];
    const answered: Array<[Target, string]> = [];
    const store = new Store();
    let shownEnvironment: string | null = null;
    // Each environment's stream keeps its page key, so coming back finds the same key object.
    const selection = selectionSlice(store, {
      key: () => (shownEnvironment === null ? pageKey('k') : pageKey('k', OTHER)),
      shown: () => null,
      kept: () => true,
      saving: () => null,
      send: (target) => new Promise((resolve) => sent.push({ target, answer: (status) => resolve({ status, error: status === 200 ? '' : 'No.' }) })),
      answered: (target, outcome) => void answered.push([target, outcome]),
    });
    const choose = (target: Target): void => {
      shownEnvironment = target.environment ?? null;
      selection.choose(target, true);
      selection.ask();
    };

    choose({ workItemId: 1, sessionId: null });
    choose({ workItemId: 1, sessionId: null, environment: OTHER.address });
    choose({ workItemId: 2, sessionId: null });
    // The page's own server shows the last select it takes: the second select to it waits for the first to answer.
    expect(sent.map((one) => [one.target.workItemId, one.target.environment ?? null])).toEqual([
      [1, null],
      [1, OTHER.address],
    ]);
    expect(selection.wantedEnvironment()).toBeNull();

    // The first visit's answer comes: it counts for nothing, and the third choice's select goes after it.
    sent[0]!.answer(200);
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]!.target).toEqual({ workItemId: 2, sessionId: null });
    sent[1]!.answer(200);
    sent[2]!.answer(200);
    await vi.waitFor(() => expect(answered).toEqual([[{ workItemId: 2, sessionId: null }, 'taken']]));
  });

  it('shows the failed open when a new stream refuses the work item shown, though the page chose it again while it showed', async () => {
    const sent: Array<(status: number) => void> = [];
    const answered: string[] = [];
    const shown: Target = { workItemId: 1, sessionId: null };
    let key = pageKey('k');
    const selection = selectionSlice(new Store(), {
      key: () => key,
      shown: () => shown,
      kept: () => true,
      saving: () => null,
      send: () => new Promise((resolve) => sent.push((status) => resolve({ status, error: status === 200 ? '' : 'Unknown work item 1.' }))),
      answered: (_target, outcome) => void answered.push(outcome),
    });

    selection.start(1);
    selection.ask();
    sent[0]!(200);
    await vi.waitFor(() => expect(answered).toEqual(['taken']));
    selection.hello(1);

    // The row shown, chosen again, needs no select.
    selection.choose(shown, false);
    selection.settle();
    expect(sent).toHaveLength(1);

    key = pageKey('k2');
    selection.rebind();
    selection.ask();
    sent[1]!(403);
    await vi.waitFor(() => expect(answered).toEqual(['taken', 'lost']));
    expect(selection.placeholder()).toEqual({ workItemId: 1, error: 'Unknown work item 1.' });
  });

  it('shows the failed open when a new stream that stays open gives no answer to the select of the work item shown, and opens it once a later stream takes it', async () => {
    const sent: Array<(status: number) => void> = [];
    const answered: string[] = [];
    const shown: Target = { workItemId: 1, sessionId: null };
    let key = pageKey('k');
    let kept = true;
    const selection = selectionSlice(new Store(), {
      key: () => key,
      shown: () => shown,
      kept: () => kept,
      saving: () => null,
      send: () => new Promise((resolve) => sent.push((status) => resolve({ status, error: status === 200 ? '' : 'The server did not answer.' }))),
      answered: (_target, outcome) => void answered.push(outcome),
    });
    const newStream = (name: string): void => {
      key = pageKey(name);
      selection.rebind();
      selection.ask();
    };

    selection.start(1);
    selection.ask();
    sent[0]!(200);
    await vi.waitFor(() => expect(answered).toEqual(['taken']));
    selection.hello(1);

    // The stream closed before the answer: the conversation stays for the next stream, which selects it again.
    newStream('k2');
    kept = false;
    sent[1]!(0);
    await vi.waitFor(() => expect(answered).toEqual(['taken', 'refused']));
    expect(selection.placeholder()).toBeNull();

    // The stream stays open: no later stream selects it, so the page no longer shows a work item the server does not show it.
    kept = true;
    newStream('k3');
    sent[2]!(0);
    await vi.waitFor(() => expect(answered).toEqual(['taken', 'refused', 'lost']));
    expect(selection.placeholder()).toEqual({ workItemId: 1, error: 'The server did not answer.' });
    expect(sent).toHaveLength(3);

    // A later stream asks again, the failed open waiting for it; the server sends its hello before the select's answer, which opens it.
    newStream('k4');
    expect(selection.placeholder()).toEqual({ workItemId: 1, error: null });
    selection.hello(1);
    expect(selection.placeholder()).toBeNull();
    sent[3]!(200);
    await vi.waitFor(() => expect(answered).toEqual(['taken', 'refused', 'lost', 'taken']));
    expect(selection.placeholder()).toBeNull();

    // A session of it chosen from the dropdown on a new stream that refuses it, while the conversation is kept from the stream before: the
    // server shows this key nothing, so the failed open shows in its place.
    selection.chooseSession({ workItemId: 1, sessionId: 's0' });
    newStream('k5');
    expect(sent).toHaveLength(5);
    sent[4]!(403);
    await vi.waitFor(() => expect(answered).toEqual(['taken', 'refused', 'lost', 'taken', 'lost']));
    expect(selection.placeholder()).toEqual({ workItemId: 1, error: 'The server did not answer.' });
  });
});
