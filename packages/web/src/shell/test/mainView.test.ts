import { describe, expect, it, vi } from 'vitest';
import { mainViews } from '../mainView.js';

/** Three features whose open flags the test sets; Settings' close waits while it has unsaved changes. */
function features(dirty = false) {
  const open = { settings: false, held: false, worktrees: false, app: null as string | null };
  let pending: (() => void) | null = null;
  const settings = {
    isOpen: () => open.settings,
    open: vi.fn(() => void (open.settings = true)),
    requestClose: vi.fn((after?: () => void) => {
      const close = () => {
        open.settings = false;
        after?.();
      };

      if (dirty) pending = close;
      else close();
      return !dirty;
    }),
  };
  const held = { isOpen: () => open.held, open: vi.fn(() => void (open.held = true)), close: vi.fn(() => void (open.held = false)) };
  const worktrees = { isOpen: () => open.worktrees, open: vi.fn(() => void (open.worktrees = true)), close: vi.fn(() => void (open.worktrees = false)) };

  const apps = { shown: () => open.app, open: vi.fn((id: string) => void (open.app = id)), close: vi.fn(() => void (open.app = null)) };

  return { open, settings, held, worktrees, apps, discard: () => pending?.() };
}

describe('the main view', () => {
  it('shows one view at a time, closing the one before', () => {
    const one = features();
    const views = mainViews(one);

    views.show('worktrees');
    views.show('task-manager');
    expect([views.shown(), one.open]).toEqual(['task-manager', { settings: false, held: true, worktrees: false, app: null }]);
    views.toggle('task-manager');
    expect([views.shown(), one.held.close.mock.lastCall]).toEqual([null, [true]]);
  });

  it('leaves what lies under a view shown again', () => {
    const one = features();
    const views = mainViews(one);
    const then = vi.fn();

    // The worktree browser under Settings, as after Add repository….
    one.open.worktrees = true;
    one.open.settings = true;
    views.show('settings', then);
    expect([one.open, one.settings.open.mock.calls.length, then.mock.calls.length]).toEqual([{ settings: true, held: false, worktrees: true, app: null }, 0, 1]);
  });

  it("opens a view its caller's way in place of its own, only once Settings let it, and also while it shows", () => {
    const one = features(true);
    const views = mainViews(one);
    const open = vi.fn(() => void (one.open.held = true));

    // Settings' unsaved changes not answered: nothing of the view's opening runs.
    one.open.settings = true;
    views.show('task-manager', undefined, open);
    expect([open.mock.calls.length, one.held.open.mock.calls.length]).toEqual([0, 0]);
    one.discard();
    expect([views.shown(), open.mock.calls.length, one.held.open.mock.calls.length]).toEqual(['task-manager', 1, 0]);
    // Shown already, as Server on Server log: the caller's opening runs again.
    views.show('task-manager', undefined, open);
    expect(open.mock.calls.length).toBe(2);
  });

  it('leaves Settings only once its unsaved changes are answered, then shows the view asked for', () => {
    const one = features(true);
    const views = mainViews(one);
    const then = vi.fn();

    one.open.settings = true;
    views.show('task-manager', then);
    expect([views.shown(), then.mock.calls.length]).toEqual(['settings', 0]);
    one.discard();
    expect([views.shown(), then.mock.calls.length]).toEqual(['task-manager', 1]);
  });

  it("shows a plugin's app as one more view, and leaves it for another", () => {
    const one = features();
    const views = mainViews(one);

    views.show('task-manager');
    views.toggle('app:week-log');
    expect([views.shown(), one.open]).toEqual(['app:week-log', { settings: false, held: false, worktrees: false, app: 'week-log' }]);
    views.show('settings');
    expect([views.shown(), one.open.app]).toEqual(['settings', null]);
    views.show('app:week-log');
    views.toggle('app:week-log');
    expect(views.shown()).toBeNull();
  });
});
