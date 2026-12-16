import { afterEach, describe, expect, it } from 'vitest';
import type { Store } from '../store.js';
import { migrated } from './migrated.js';
import { storeOwners } from './owners.js';

const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** A store with session s1 of work item 1 running under launch L1. */
function storeWith(): Store {
  const store = migrated.open();

  stores.push(store);
  storeOwners(store, [1], { s1: 1 });
  store.sessions.updateSession('s1', { launchId: 'L1', state: 'running' });
  return store;
}

describe('session credentials', () => {
  it('issues a pending credential only while the session runs under the expected launch, and leaves the current one alone', () => {
    const store = storeWith();
    const first = store.credentials.issue('s1', 'L1', 'L1')!;

    expect(first).toMatch(/^vsc_[A-Za-z0-9_-]{43}$/);
    store.credentials.promote('s1', 'L1');

    // A switch or restart issues for its next launch against the one the session still runs under.
    const next = store.credentials.issue('s1', 'L1', 'L2')!;

    expect(store.credentials.issue('s1', 'L0', 'L2')).toBeNull();
    expect(store.credentials.issue('gone', 'L1', 'L1')).toBeNull();
    expect(store.credentials.owner(first)).toEqual({ sessionId: 's1', pending: false, launchId: 'L1' });
    expect(store.credentials.owner(next)).toEqual({ sessionId: 's1', pending: true, launchId: null });
    expect(store.credentials.owner('vsc_unknown')).toBeNull();
  });

  it('promotes only a pending credential of the launch a transition confirms, so a late spawn for an older launch never becomes current', () => {
    const store = storeWith();
    const older = store.credentials.issue('s1', 'L1', 'L2')!;

    store.credentials.promote('s1', 'L3');
    expect(store.credentials.owner(older)?.pending).toBe(true);

    // A later issue replaces the pending one, which then belongs to no session.
    const newer = store.credentials.issue('s1', 'L1', 'L3')!;

    store.credentials.promote('s1', 'L3');
    expect(store.credentials.owner(older)).toBeNull();
    expect(store.credentials.owner(newer)).toEqual({ sessionId: 's1', pending: false, launchId: 'L3' });
  });

  it("promotes on a roster read only for a new launch, leaving a delivery in flight under the session's own launch to `settle`", () => {
    const store = storeWith();
    const first = store.credentials.issue('s1', 'L1', 'L1')!;

    store.credentials.promote('s1', 'L1');

    const reload = store.credentials.issue('s1', 'L1', 'L1')!;

    store.credentials.promote('s1', 'L1', true);
    expect(store.credentials.owner(reload)?.pending).toBe(true);

    store.credentials.settle('s1', 'vsc_other');
    expect(store.credentials.owner(reload)?.pending).toBe(true);
    store.credentials.settle('s1', reload);
    expect(store.credentials.owner(reload)).toEqual({ sessionId: 's1', pending: false, launchId: 'L1' });
    expect(store.credentials.owner(first)).toBeNull();
  });

  it("settles only while the pending credential is for the launch the session runs under, and gives an earlier value again on request", () => {
    const store = storeWith();
    const value = store.credentials.issue('s1', 'L1', 'L2')!;

    store.credentials.settle('s1', value);
    expect(store.credentials.owner(value)?.pending).toBe(true);
    expect(store.credentials.issue('s1', 'L1', 'L1', value)).toBe(value);
    store.credentials.settle('s1', value);
    expect(store.credentials.owner(value)).toEqual({ sessionId: 's1', pending: false, launchId: 'L1' });
  });

  it("goes with its session's row", () => {
    const store = storeWith();
    const value = store.credentials.issue('s1', 'L1', 'L1')!;

    store.work.deleteWorkItem(1);
    expect(store.credentials.owner(value)).toBeNull();
  });
});
