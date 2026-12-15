import { createRef } from 'preact';
import type { Shown } from '../../test/pageFixtures.js';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { NOTHING, scope, session } from '../../test/pageFixtures.js';
import { contextMenu } from '../contextMenu.js';
import { keyOf } from '../../test/pageKeys.js';

const details = { harness: 'claude', parts: null, windows: null, limit: null };
let closing = new AbortController();

afterEach(() => {
  closing.abort();
  closing = new AbortController();
});

/** The meter's menu over the session shown, the details' answer held until the test gives it. */
function start() {
  const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session() } as Shown };
  let answer!: () => void;
  const menu = contextMenu(
    new Store(),
    { callRoute: (() => new Promise((resolve) => (answer = () => resolve({ value: { details } })))) as never, newOp: () => 'op' },
    { scope: () => page.state.scope, session: () => page.state.session },
    { key: () => keyOf(page.state.key), connected: () => page.state.connected },
    createRef(),
    closing.signal,
  );
  const meter = () => menu.meter(true, () => {})!;

  return { menu, meter, page, answer: () => answer() };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the context meter's menu", () => {
  it('reads the details as the menu opens, for the scope and session the page shows', async () => {
    const { meter, answer } = start();

    meter().actions.toggle();
    expect(meter().details).toEqual({ state: 'loading' });
    answer();
    await flush();
    expect(meter().details).toEqual({ state: 'shown', details });
  });

  it('shows no details asked for another scope of the work item, whether they came before or after the page moved to it, and reads them again on the next draw', async () => {
    const { menu, meter, page, answer } = start();

    meter().actions.toggle();
    // A reconnect: the same work item and session at a new scope generation, before the details come.
    page.state = { ...page.state, scope: { ...scope, scopeGen: 4 } };
    answer();
    await flush();
    expect(meter().details).toEqual({ state: 'none' });

    // The page draws the new scope: they are read again for it, and show; at the next scope they do not, with no draw of the page between.
    menu.follow(true);
    expect(meter().details).toEqual({ state: 'loading' });
    answer();
    await flush();
    expect(meter().details).toEqual({ state: 'shown', details });
    page.state = { ...page.state, scope: { ...scope, scopeGen: 5 } };
    expect(meter().details).toEqual({ state: 'none' });
    expect(meter().menu).toBe('open');
  });
});
