import { describe, expect, it } from 'vitest';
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
    expect(sent.map((one) => [one.target.workItemId, one.target.environment ?? null])).toEqual([
      [1, null],
      [1, OTHER.address],
      [2, null],
    ]);
    expect(selection.wantedEnvironment()).toBeNull();

    // The first visit's answer comes last: the page asks for nothing again for it, and the third choice's select stays the one on its way.
    sent[0]!.answer(200);
    sent[1]!.answer(200);
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toEqual([]);
    sent[2]!.answer(200);
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toEqual([[{ workItemId: 2, sessionId: null }, 'taken']]);
    expect(sent).toHaveLength(3);
  });
});
