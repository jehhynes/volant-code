import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { answers, click, flush, hello, listGroup, listRow, posts, root, start } from '../../list/test/listHeaderFixtures.js';
import { conversationEntry, LIST_HASH, SETTINGS_HASH, viewEntry } from '../../shell/route.js';
import { scope, session } from '../../test/pageFixtures.js';
import { rendered } from '../../test/rendered.js';
import { config } from './settingsConfig.js';
import { HOLD_KEPT, TOUCH_QUERY } from '../../conversation/holdToTalk.js';
import { FakeDictation, importFakeDictation } from '../../test/fakeDictation.js';

describe('Settings in app panes', () => {
  const withSettings = () => {
    answers['/page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }) };
    answers['/page-settings-check'] = { status: 200, body: { issues: [] } };
    answers['/page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    answers['/page-devices'] = { status: 200, body: { devices: [] } };
    answers['/held-list'] = { status: 200, body: { held: [] } };
  };

  const editConcurrency = async (value: string) => {
    const input = root.querySelector<HTMLInputElement>('[data-path="sessions.concurrency"] input')!;

    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await rendered();
  };

  /** Escape from the Settings index, as the keyboard closes Settings. */
  const escape = async () => {
    await act(() => {
      root.querySelector<HTMLElement>('.settings-nav-entry')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await rendered();
  };

  it('renders Settings nav in .side and page in .main, hides #detail, and toggles from the icon strip gear on local and paired devices', async () => {
    window.innerWidth = 1600;
    withSettings();

    // Paired/remote page shows Settings gear and bottom-bar tab, hiding Devices and Advanced in navigation.
    const remote = start(false);

    await hello(remote.source, { groups: [listGroup('progress', [listRow(1)])], scope });
    expect(root.querySelector('[data-action="icon-strip-settings"]')).not.toBeNull();
    expect(root.querySelector('[data-action="bottom-bar-settings"]')).not.toBeNull();
    await click('[data-action="icon-strip-settings"]');
    await flush();
    expect(root.classList.contains('settings-open')).toBe(true);
    expect([...root.querySelectorAll('.side .settings-nav-entry .settings-nav-label')].map((one) => one.textContent)).toEqual([
      'General',
      'Repositories',
      'Sources',
      'Playbooks',
      'Schedules',
      'Sessions',
      'Models and harnesses',
      'Triage',
      'Plugins',
      'Display',
      'Appearance',
      'Embedded browser',
    ]);
    remote.page.close();

    // Local page shows the Settings gear icon below Server.
    const { page, source } = start(true);

    await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
    expect(root.classList.contains('wide')).toBe(true);

    const gear = () => root.querySelector<HTMLButtonElement>('[data-action="icon-strip-settings"]')!;

    expect(gear().getAttribute('aria-pressed')).toBe('false');
    expect(gear().classList.contains('active')).toBe(false);

    await click('[data-action="icon-strip-settings"]');
    await flush();
    expect(root.classList.contains('settings-open')).toBe(true);
    expect(root.classList.contains('wide')).toBe(false);
    expect(root.classList.contains('off-conversation')).toBe(true);
    expect(gear().getAttribute('aria-pressed')).toBe('true');
    expect(gear().classList.contains('active')).toBe(true);
    expect([...root.querySelectorAll('.side .settings-nav-heading')].map((one) => one.textContent)).toEqual(['This environment', 'Project', 'All projects', 'App']);
    expect([...root.querySelectorAll('.side .settings-nav-entry .settings-nav-label')].map((one) => one.textContent)).toEqual([
      'General',
      'Devices',
      'Advanced',
      '+ New project',
      'Repositories',
      'Sources',
      'Playbooks',
      'Schedules',
      'Sessions',
      'Models and harnesses',
      'Triage',
      'Plugins',
      'Display',
      'Appearance',
      'Embedded browser',
    ]);
    expect(root.querySelector('.main .settings-page-heading')?.textContent).toBe('Sessions');
    // No Back to the work items in either head: the icon strip leads back.
    expect(root.querySelector('.settings-main-head > .settings-title')).not.toBeNull();
    expect(root.querySelector('.settings-main-head .settings-close')).toBeNull();
    expect(root.querySelector('.settings-side-head .settings-back')).toBeNull();
    expect(root.querySelector('.settings-main-head .codicon-close')).toBeNull();
    expect(root.querySelector('.settings-side-head .codicon-close')).toBeNull();
    // No modal inert state while editing in panes.
    expect(root.querySelector('[inert]')).toBeNull();

    // Editing shows the Save/Discard bar inside .settings-page-inner in .main and syncs --settings-bar-height on .settings-page.
    const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('settings-bar') ? 84 : 0;
    });

    try {
      await editConcurrency('4');
      expect(root.querySelector('.main .settings-page-inner > .settings-bar')).not.toBeNull();
      expect(root.querySelector<HTMLElement>('.main .settings-page')?.style.getPropertyValue('--settings-bar-height')).toBe('84px');
      // Update ready keeps above it (connection.css).
      expect(document.documentElement.style.getPropertyValue('--vc-settings-bar-height')).toBe('84px');

      // Reverting the edit hides the bar and clears --settings-bar-height.
      await editConcurrency('');
      expect(root.querySelector('.main .settings-bar')).toBeNull();
      expect(root.querySelector<HTMLElement>('.main .settings-page')?.style.getPropertyValue('--settings-bar-height')).toBe('');
      expect(document.documentElement.style.getPropertyValue('--vc-settings-bar-height')).toBe('');

      // Re-editing with a taller bar updates --settings-bar-height.
      offsetHeight.mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('settings-bar') ? 112 : 0;
      });
      await editConcurrency('4');
      expect(root.querySelector<HTMLElement>('.main .settings-page')?.style.getPropertyValue('--settings-bar-height')).toBe('112px');
    } finally {
      offsetHeight.mockRestore();
    }

    // Discard drops the edit and keeps Settings open; the gear closes it, restores #detail, and restores focus to the gear icon.
    await click('.main .settings-bar .dialog-button.danger');
    await rendered();
    expect(root.classList.contains('settings-open')).toBe(true);
    expect(root.querySelector('.main .settings-bar')).toBeNull();
    await click('[data-action="icon-strip-settings"]');
    await rendered();
    expect(root.classList.contains('settings-open')).toBe(false);
    expect(root.classList.contains('wide')).toBe(true);
    expect(gear().getAttribute('aria-pressed')).toBe('false');
    expect(gear().classList.contains('active')).toBe(false);
    expect(document.activeElement).toBe(gear());
    page.close();
  });

  it("opens Settings once the page's own environment answers on a page started at #settings, as the tray's Open settings does, keeping no route for it", async () => {
    window.innerWidth = 1600;
    history.replaceState(null, '', SETTINGS_HASH);
    withSettings();
    const { page, source } = start(true);

    expect(location.hash).toBe('');
    // Settings reads settings.json from the page's own environment, so it opens once that answers.
    expect(root.classList.contains('settings-open')).toBe(false);
    await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
    await flush();
    expect(root.classList.contains('settings-open')).toBe(true);
    expect(root.querySelector('.side .settings-nav-entry')).not.toBeNull();
    expect(posts.filter((one) => one.url.endsWith('/page-settings-read'))).toHaveLength(1);
    page.close();
  });

  it('switches immediately from clean Settings to Server or a status group, and prompts before switching when dirty', async () => {
    window.innerWidth = 1440;
    withSettings();
    const { page, source } = start(true);

    await hello(source, {
      groups: [listGroup('blocked', [listRow(1, { title: 'Blocked item' })]), listGroup('review', [listRow(2, { title: 'Review item' })])],
      scope,
    });

    // Clean Settings -> click Server opens Server immediately.
    await click('[data-action="icon-strip-settings"]');
    await flush();
    expect(root.classList.contains('settings-open')).toBe(true);
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.classList.contains('settings-open')).toBe(false);
    expect(root.querySelector('.task-manager')).not.toBeNull();

    // Server -> click Settings gear closes Server and opens Settings.
    await click('[data-action="icon-strip-settings"]');
    await flush();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(root.classList.contains('settings-open')).toBe(true);

    // Dirty Settings -> click Server prompts; Keep editing stays in Settings.
    await editConcurrency('3');
    await click('[data-action="icon-strip-task-manager"]');
    expect(root.querySelector('#settings .settings-ask')).not.toBeNull();
    expect(root.querySelector('.main')?.hasAttribute('inert')).toBe(true);
    expect(root.querySelector('.side')?.hasAttribute('inert')).toBe(true);
    await click('#settings .settings-ask [data-dismiss]');
    await rendered();
    expect(root.querySelector('#settings .settings-ask')).toBeNull();
    expect(root.querySelector('[inert]')).toBeNull();
    expect(root.classList.contains('settings-open')).toBe(true);
    expect(root.querySelector('.task-manager')).toBeNull();

    // Dirty Settings -> click Server -> Discard closes Settings and opens Server.
    await click('[data-action="icon-strip-task-manager"]');
    const discardButton = [...root.querySelectorAll<HTMLButtonElement>('#settings .settings-ask button')].find((one) => one.textContent === 'Discard')!;

    await act(() => discardButton.click());
    await flush();
    expect(root.classList.contains('settings-open')).toBe(false);
    expect(root.querySelector('.task-manager')).not.toBeNull();

    // Dirty Settings -> click a status group -> Save saves and returns to the work items.
    await click('[data-action="icon-strip-settings"]');
    await flush();
    await editConcurrency('5');
    await click('.icon-strip [data-group="review"]');
    expect(root.querySelector('#settings .settings-ask')).not.toBeNull();
    const saveButton = [...root.querySelectorAll<HTMLButtonElement>('#settings .settings-ask button')].find((one) => one.textContent === 'Save')!;

    await act(() => saveButton.click());
    await flush();
    expect(posts.some((one) => one.url.endsWith('/page-settings-save'))).toBe(true);
    expect(root.classList.contains('settings-open')).toBe(false);
    expect(document.activeElement).toBe(root.querySelector('.group[data-group="review"] .group-head'));
    page.close();
  });

  it('restores unpinned drawer state after closing Settings and opens the drawer when clicking a status icon from Settings', async () => {
    localStorage.setItem('volant.listUnpinned', '1');
    window.innerWidth = 1024;
    history.replaceState(null, '', '#w=1');
    withSettings();
    const { page, source } = start(true);

    await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
    expect(root.classList.contains('drawers')).toBe(true);

    // Open the unpinned drawer first, then open Settings via the gear icon.
    await click('.icon-strip [data-group="progress"]');
    expect(root.classList.contains('drawer-open')).toBe(true);

    await click('[data-action="icon-strip-settings"]');
    await flush();
    expect(root.classList.contains('drawer-open')).toBe(false);
    expect(root.classList.contains('settings-open')).toBe(true);
    expect(root.classList.contains('drawers')).toBe(true);
    expect(root.querySelector('.side .settings-nav')).not.toBeNull();

    // Closing Settings restores the unpinned drawer state (drawer stays closed, drawers class preserved).
    await click('[data-action="icon-strip-settings"]');
    await rendered();
    expect(root.classList.contains('settings-open')).toBe(false);
    expect(root.classList.contains('drawers')).toBe(true);
    expect(root.classList.contains('drawer-open')).toBe(false);

    // Clicking a status icon while Settings is open closes Settings and opens the unpinned drawer at that group.
    await click('[data-action="icon-strip-settings"]');
    await flush();
    await click('.icon-strip [data-group="progress"]');
    await rendered();
    expect(root.classList.contains('settings-open')).toBe(false);
    expect(root.classList.contains('drawer-open')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('.group[data-group="progress"] .group-head'));
    page.close();
  });

  it('supports the phone sticky bottom bar, Settings drill-down, phone Back, and dirty-settings guard on tab switch', async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    withSettings();

    try {
      const { page, source } = start(true);

      await hello(source, { groups: [listGroup('progress', [listRow(1)])] });
      expect(document.documentElement.classList.contains('phone')).toBe(true);
      expect(root.querySelector('[data-action="bottom-bar-work"]')?.classList.contains('active')).toBe(true);

      // Tap Settings in the phone bottom bar: opens Settings on nav list (.listing true).
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      expect(root.classList.contains('settings-open')).toBe(true);
      expect(root.classList.contains('listing')).toBe(true);
      expect(root.querySelector('[data-action="bottom-bar-settings"]')?.classList.contains('active')).toBe(true);
      expect(root.querySelector('.side .settings-nav')).not.toBeNull();

      // Tap Sessions to drill into the page view (.listing false -> .main shown).
      await click('.side .settings-nav-entry[data-key="sessions"]');
      await rendered();
      expect(root.classList.contains('listing')).toBe(false);
      expect(root.querySelector('.main .settings-page-heading')?.textContent).toBe('Sessions');

      // Browser Back (popstate) drills back up to the Settings nav list without closing Settings.
      await act(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      });
      await rendered();
      expect(root.classList.contains('settings-open')).toBe(true);
      expect(root.classList.contains('listing')).toBe(true);

      // Drill back into Sessions, make an edit, then tap Server in the bottom bar -> prompts before leaving!
      await click('.side .settings-nav-entry[data-key="sessions"]');
      await rendered();
      await editConcurrency('6');
      await click('[data-action="bottom-bar-task-manager"]');
      expect(root.querySelector('#settings .settings-ask')).not.toBeNull();

      // Discard completes switching to Server.
      const discardButton = [...root.querySelectorAll<HTMLButtonElement>('#settings .settings-ask button')].find((one) => one.textContent === 'Discard')!;

      await act(() => discardButton.click());
      await flush();
      expect(root.classList.contains('settings-open')).toBe(false);
      expect(root.querySelector('.task-manager')).not.toBeNull();
      expect(root.querySelector('[data-action="bottom-bar-task-manager"]')?.classList.contains('active')).toBe(true);

      // Tap Work in the bottom bar to return to the work items.
      await click('[data-action="bottom-bar-work"]');
      await rendered();
      expect(root.querySelector('.task-manager')).toBeNull();
      expect(root.querySelector('[data-action="bottom-bar-work"]')?.classList.contains('active')).toBe(true);
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it("shows hold-to-talk only while a work item is in view, holding the composer's mic while the composer shows, and ends a hold when Settings, Server or the worktree browser takes its place", async () => {
    window.innerWidth = 1600;
    withSettings();
    FakeDictation.on = true;

    // A touch screen.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === TOUCH_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));

    try {
      const { page, source } = start(true);
      const shown = (): [boolean, boolean] => [root.querySelector('#hold-talk button.hold-talk') !== null, root.classList.contains('mobile-alerts')];
      const pointer = (type: string): void => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });

        Object.defineProperty(event, 'pointerId', { value: 1 });
        act(() => void root.querySelector('#hold-talk button.hold-talk')!.dispatchEvent(event));
      };

      await hello(source, { groups: [listGroup('progress', [listRow(1)])], settings: { holdToTalk: true } });
      // No work item shown: no button, but the setting on a touch screen shows the toast as on a phone.
      expect(shown()).toEqual([false, true]);
      await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [], settings: { holdToTalk: true } });
      // The composer shows beside the column, so the button holds the composer's mic.
      expect(shown()).toEqual([true, true]);
      expect(root.classList.contains('hold-talk-box')).toBe(true);
      // Maximized, the column covers the composer.
      await click('#detail .detail-head .panel-max');
      await flush();
      expect([...shown(), root.classList.contains('hold-talk-box')]).toEqual([true, true, false]);

      for (const [view, open] of [
        ['Settings', '[data-action="icon-strip-settings"]'],
        ['Server', '[data-action="icon-strip-task-manager"]'],
        ['the worktree browser', '[data-action="icon-strip-worktrees"]'],
      ] as const) {
        // A hold on its way when the view changes ends as when the conversation changes: nothing sent, its words below the draft with why.
        pointer('pointerdown');
        act(() => FakeDictation.last!.hear(['check the logs', false]));
        await click(open);
        await flush();
        expect(shown(), view).toEqual([false, true]);
        expect(FakeDictation.last!.aborted, view).toBe(true);
        expect(root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value, view).toBe('check the logs');
        expect(root.querySelector('#toast')!.textContent, view).toContain(HOLD_KEPT);
        expect(posts.filter((one) => one.url.endsWith('/send')), view).toEqual([]);
        await click(open);
        await flush();
        expect(shown(), view).toEqual([true, true]);
        act(() => {
          const box = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;

          box.value = '';
          box.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await rendered();
      }

      page.close();
    } finally {
      FakeDictation.on = false;
      vi.unstubAllGlobals();
    }
  });

  it("gives the focus to the Settings index's title while it reads, and Keep editing to a phone page's Back when the focus was outside Settings", async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    withSettings();

    try {
      const { page, source } = start(true);
      const read = answers['/page-settings-read']!;
      let release: () => void = () => {};

      answers['/page-settings-read'] = { ...read, wait: new Promise<void>((resolve) => (release = resolve)) };
      await hello(source, { groups: [listGroup('progress', [listRow(1)])] });
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      expect(root.querySelector('.settings-nav-entry')).toBeNull();
      expect(document.activeElement).toBe(root.querySelector('.settings-side-head .settings-title'));

      // Escape from the title closes Settings as from any control in it.
      await act(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      await rendered();
      expect(root.classList.contains('settings-open')).toBe(false);
      release();
      await flush();

      answers['/page-settings-read'] = read;
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      await click('.side .settings-nav-entry[data-key="sessions"]');
      await rendered();
      await editConcurrency('5');
      (document.activeElement as HTMLElement | null)?.blur();
      await click('[data-action="bottom-bar-work"]');
      expect(root.querySelector('#settings .settings-ask')).not.toBeNull();
      await click('#settings .settings-ask [data-dismiss]');
      await rendered();
      expect(root.querySelector('#settings .settings-ask')).toBeNull();
      expect(document.activeElement).toBe(root.querySelector('.settings-main-head .settings-back'));
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it("hides the phone's bottom bar while a work item is open, and shows it on the list, Server and Settings", async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    history.replaceState(null, '', LIST_HASH);
    withSettings();

    try {
      const { page, source } = start(true);
      const inWorkItem = (): boolean => root.classList.contains('work-item-open');

      await hello(source, { groups: [listGroup('progress', [listRow(1)])] });
      expect([root.classList.contains('listing'), inWorkItem()]).toEqual([true, false]);
      await click('.side [data-work-item="1"]');
      await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
      expect([root.classList.contains('listing'), inWorkItem()]).toEqual([false, true]);
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      expect([root.classList.contains('settings-open'), inWorkItem()]).toEqual([true, false]);
      // The Settings index has no Back; the browser's back closes it.
      expect(root.querySelector('.settings-side-head .settings-back')).toBeNull();
      history.back();
      await vi.waitFor(() => expect(inWorkItem()).toBe(true));
      await click('[data-action="bottom-bar-task-manager"]');
      await flush();
      expect([root.querySelector('.task-manager') !== null, inWorkItem()]).toEqual([true, false]);
      await click('[data-action="bottom-bar-work"]');
      await flush();
      expect([root.classList.contains('listing'), inWorkItem()]).toEqual([true, false]);
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it('reconciles phone history on direct and deferred Settings close so one history.back() leaves the conversation', async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    history.replaceState(null, '', '#w=1');
    withSettings();

    try {
      const { page, source } = start(true);

      await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
      expect(root.classList.contains('listing')).toBe(false);
      expect(conversationEntry(history.state)).toBe(true);

      // Direct close with Escape from an open conversation pops Settings' entry so one history.back() reaches the list.
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      expect(viewEntry(history.state)).toBe('settings');
      await escape();
      await vi.waitFor(() => expect(conversationEntry(history.state)).toBe(true));
      expect(root.classList.contains('settings-open')).toBe(false);
      expect(root.classList.contains('listing')).toBe(false);

      // A single real history.back() returns directly to the work items list.
      history.back();
      await vi.waitFor(() => expect(root.classList.contains('listing')).toBe(true));
      expect(location.hash).toBe(LIST_HASH);

      // Re-open the conversation, open Settings, edit, then drill back to root nav and close via Escape -> Discard (deferred close) and verify one history.back() reaches the list.
      await click('.side [data-work-item="1"]');
      await flush();
      expect(root.classList.contains('listing')).toBe(false);
      expect(conversationEntry(history.state)).toBe(true);

      await click('[data-action="bottom-bar-settings"]');
      await flush();
      await click('.side .settings-nav-entry[data-key="sessions"]');
      await rendered();
      await editConcurrency('4');
      expect(root.querySelector('.main .settings-page-inner > .settings-bar')).not.toBeNull();
      expect(root.querySelector('.side .settings-bar')).toBeNull();
      const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('settings-bar') ? 60 : 0;
      });

      await click('.settings-main-head .settings-back');
      await rendered();
      expect(root.classList.contains('settings-open')).toBe(true);
      expect(root.classList.contains('listing')).toBe(true);
      expect(root.querySelector('.side .settings-nav-pane > .settings-bar')).not.toBeNull();
      expect(root.querySelector('.main .settings-bar')).toBeNull();
      // On the phone's navigation too, the bar's height lifts Update ready (connection.css).
      expect(document.documentElement.style.getPropertyValue('--vc-settings-bar-height')).toBe('60px');
      offsetHeight.mockRestore();
      await escape();
      expect(root.querySelector('#settings .settings-ask')).not.toBeNull();
      const discardButton = [...root.querySelectorAll<HTMLButtonElement>('#settings .settings-ask button')].find((one) => one.textContent === 'Discard')!;

      await act(() => discardButton.click());
      await vi.waitFor(() => expect(conversationEntry(history.state)).toBe(true));
      expect(root.classList.contains('settings-open')).toBe(false);
      expect(root.classList.contains('listing')).toBe(false);

      history.back();
      await vi.waitFor(() => expect(root.classList.contains('listing')).toBe(true));
      expect(location.hash).toBe(LIST_HASH);
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it('shows the work items list when tapping Work in the phone bottom bar from Settings or Server over a conversation', async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    history.replaceState(null, '', '#w=1');
    withSettings();

    try {
      const { page, source } = start(true);

      await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
      expect(root.classList.contains('listing')).toBe(false);

      // Conversation -> Settings (clean) -> tap Work -> shows work items list, not conversation.
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      await click('[data-action="bottom-bar-work"]');
      await vi.waitFor(() => expect(location.hash).toBe(LIST_HASH));
      expect(root.classList.contains('settings-open')).toBe(false);
      expect(root.classList.contains('listing')).toBe(true);
      expect(conversationEntry(history.state)).toBe(false);

      // Conversation -> Settings (dirty) -> tap Work -> Discard -> shows work items list.
      await click('.side [data-work-item="1"]');
      await flush();
      expect(root.classList.contains('listing')).toBe(false);
      await click('[data-action="bottom-bar-settings"]');
      await flush();
      await click('.side .settings-nav-entry[data-key="sessions"]');
      await rendered();
      await editConcurrency('5');
      await click('[data-action="bottom-bar-work"]');
      expect(root.querySelector('#settings .settings-ask')).not.toBeNull();
      const discardButton = [...root.querySelectorAll<HTMLButtonElement>('#settings .settings-ask button')].find((one) => one.textContent === 'Discard')!;

      await act(() => discardButton.click());
      await vi.waitFor(() => expect(location.hash).toBe(LIST_HASH));
      expect(root.classList.contains('settings-open')).toBe(false);
      expect(root.classList.contains('listing')).toBe(true);
      expect(conversationEntry(history.state)).toBe(false);

      // Conversation -> Server -> tap Work -> closes Server and shows work items list.
      await click('.side [data-work-item="1"]');
      await flush();
      expect(root.classList.contains('listing')).toBe(false);
      await click('[data-action="bottom-bar-task-manager"]');
      await flush();
      expect(root.querySelector('.task-manager')).not.toBeNull();
      await click('[data-action="bottom-bar-work"]');
      await vi.waitFor(() => expect(location.hash).toBe(LIST_HASH));
      expect(root.querySelector('.task-manager')).toBeNull();
      expect(root.classList.contains('listing')).toBe(true);
      expect(conversationEntry(history.state)).toBe(false);
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });
});
