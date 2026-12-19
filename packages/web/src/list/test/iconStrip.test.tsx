import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { mount, unmount } from '../../shell/island.js';
import { GITHUB_ICON, listGroup, listRow, ROCKET } from '../../test/pageFixtures.js';
import type { MainView } from '../../shell/mainView.js';
import { PhoneNavBar, StatusIconStrip, STRIP_GROUPS } from '../iconStrip.js';

describe('the status icon strip', () => {
  const hosts: HTMLElement[] = [];

  afterEach(() => hosts.splice(0).forEach(unmount));

  const draw = (groups: Parameters<typeof StatusIconStrip>[0]['groups'], onOpen = vi.fn(), shown: MainView | null = null, onToggle?: (view: MainView) => void) => {
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, <StatusIconStrip groups={groups} onOpen={onOpen} shown={shown} onToggle={onToggle} />);
    return { host, onOpen };
  };

  it('renders all 5 non-Done status icons in sidebar order with fallbacks, uses server glyphs, and excludes Done', () => {
    const fallback = draw([]);
    const fallbackButtons = [...fallback.host.querySelectorAll<HTMLButtonElement>('.icon-strip-button')];

    expect(fallbackButtons.map((button) => button.dataset['group'])).toEqual(['review', 'blocked', 'progress', 'unstarted', 'snoozed']);
    expect(fallbackButtons.map((button) => button.querySelector('.codicon')?.textContent)).toEqual(STRIP_GROUPS.map((group) => group.glyph));

    // Keeps the sidebar order whichever groups the list sends, so a group left out while empty, such as Blocked on you, keeps its place.
    const { host } = draw([
      listGroup('done', [listRow(9)]),
      { ...listGroup('snoozed', [listRow(5)]), glyph: '\u{ec75}' },
      { ...listGroup('progress', [listRow(3)]), glyph: '\u{eba6}' },
      listGroup('review', [listRow(1)]),
    ]);
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.icon-strip-button')];

    expect(buttons.map((button) => button.dataset['group'])).toEqual(['review', 'blocked', 'progress', 'unstarted', 'snoozed']);
    expect(host.querySelector('[data-group="done"]')).toBeNull();

    // Uses server-provided glyph when present.
    const custom = draw([{ ...listGroup('review', [listRow(1)]), glyph: '\u{eb15}' }]);

    expect(custom.host.querySelector('[data-group="review"] .codicon')?.textContent).toBe('\u{eb15}');
  });

  it('shows the status groups, with no Work items button', () => {
    {
      const onOpen = vi.fn();
      const { host } = draw([listGroup('review', [listRow(1)])], onOpen, null, vi.fn());

      expect([...host.querySelectorAll<HTMLElement>('[data-group]')].map((one) => one.dataset['group'])).toEqual(['review', 'blocked', 'progress', 'unstarted', 'snoozed']);
      expect(host.querySelector('[data-group="review"] .icon-strip-badge')?.textContent).toBe('1');
      expect(host.querySelector('.codicon-briefcase')).toBeNull();
      host.querySelector<HTMLButtonElement>('[data-group="blocked"]')!.click();
      expect(onOpen.mock.calls).toEqual([['blocked']]);
    }
  });

  it('mutes empty groups with no count bubble and shows count bubbles for non-empty groups', () => {
    const { host } = draw([
      { ...listGroup('review', [listRow(1), listRow(2)]), title: 'Ready for review' },
      { ...listGroup('progress', []), title: 'In progress' },
      { ...listGroup('unstarted', [listRow(3)]), title: 'Not started' },
    ]);

    for (const [key, title] of [['blocked', 'Blocked on you'], ['progress', 'In progress'], ['snoozed', 'Snoozed']] as const) {
      const button = host.querySelector<HTMLButtonElement>(`[data-group="${key}"]`)!;

      expect(button.classList.contains('empty')).toBe(true);
      expect(button.querySelector('.icon-strip-badge')).toBeNull();
      expect(button.getAttribute('aria-label')).toBe(title);
      expect(button.dataset['tip']).toBe(title);
    }

    const review = host.querySelector<HTMLButtonElement>('[data-group="review"]')!;

    expect(review.classList.contains('empty')).toBe(false);
    expect(review.querySelector('.icon-strip-badge')?.textContent).toBe('2');
    expect(review.getAttribute('aria-label')).toBe('Ready for review (2)');
    expect(review.dataset['tip']).toBe('Ready for review (2)');

    const unstarted = host.querySelector<HTMLButtonElement>('[data-group="unstarted"]')!;

    expect(unstarted.classList.contains('empty')).toBe(false);
    expect(unstarted.querySelector('.icon-strip-badge')?.textContent).toBe('1');
  });

  it('uses attention tone for Blocked on you, error tone when it has an error row, review tone for Ready for review, and neutral tone for other groups', () => {
    const warning = draw([
      listGroup('blocked', [listRow(1, { stripe: 'warning' })]),
      listGroup('review', [listRow(2, { stripe: 'turn' })]),
      listGroup('progress', [listRow(3)]),
    ]);

    expect(warning.host.querySelector('[data-group="blocked"] .icon-strip-badge')?.className).toBe('icon-strip-badge attention');
    expect(warning.host.querySelector('[data-group="review"] .icon-strip-badge')?.className).toBe('icon-strip-badge review');
    expect(warning.host.querySelector('[data-group="progress"] .icon-strip-badge')?.className).toBe('icon-strip-badge');

    const failed = draw([
      listGroup('blocked', [listRow(1, { stripe: 'warning' }), listRow(2, { stripe: 'error' })]),
    ]);

    expect(failed.host.querySelector('[data-group="blocked"] .icon-strip-badge')?.className).toBe('icon-strip-badge error');
  });

  it('calls onOpen with the clicked group key', () => {
    const { host, onOpen } = draw([listGroup('snoozed', [listRow(1)])]);

    host.querySelector<HTMLButtonElement>('[data-group="snoozed"]')!.click();
    expect(onOpen).toHaveBeenCalledWith('snoozed');
  });

  it('draws the main views at the bottom, the one shown pressed, and toggles each', () => {
    const onToggle = vi.fn();
    const none = draw([], vi.fn());

    expect(none.host.querySelector('.icon-strip-bottom')).toBeNull();

    const closed = draw([], vi.fn(), null, onToggle);
    const buttons = [...closed.host.querySelectorAll<HTMLButtonElement>('.icon-strip-bottom > button')];

    expect(buttons.map((button) => [button.dataset['action'], button.dataset['tip'], button.getAttribute('aria-label'), button.getAttribute('aria-pressed'), button.querySelector('.codicon')!.className])).toEqual([
      ['icon-strip-worktrees', 'Worktrees', 'Worktrees', 'false', 'codicon codicon-repo'],
      ['icon-strip-task-manager', 'Server', 'Server', 'false', 'codicon codicon-pulse'],
      ['icon-strip-settings', 'Settings', 'Settings', 'false', 'codicon codicon-settings-gear'],
    ]);
    buttons.forEach((button) => button.click());
    expect(onToggle.mock.calls).toEqual([['worktrees'], ['task-manager'], ['settings']]);

    const open = draw([], vi.fn(), 'settings', onToggle);

    expect([...open.host.querySelectorAll<HTMLButtonElement>('.icon-strip-bottom > button')].map((button) => [button.getAttribute('aria-pressed'), button.classList.contains('active')])).toEqual([['false', false], ['false', false], ['true', true]]);
  });

  it('draws each gauge widget in the bottom group, a rule after each before the main views', () => {
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, <StatusIconStrip groups={[]} onOpen={vi.fn()} onToggle={vi.fn()} meters={[{ id: 'quotas', strip: <button type="button" data-action="quota-meter"></button> }, { id: 'load', strip: <button type="button" data-action="load-meter"></button> }]} />);
    expect([...host.querySelector('.icon-strip-bottom')!.children].map((one) => (one as HTMLElement).dataset['action'] ?? one.className)).toEqual(['icon-strip-gauge-group', 'icon-strip-gauge-group', 'icon-strip-worktrees', 'icon-strip-task-manager', 'icon-strip-settings']);
    expect([...host.querySelectorAll('.icon-strip-gauge-group')].map((group) => [group.querySelector<HTMLElement>('.icon-strip-gauge > button')?.dataset['action'], group.querySelector('.icon-strip-rule') !== null])).toEqual([
      ['quota-meter', true],
      ['load-meter', true],
    ]);
  });

  it("draws each plugin's app after a rule below the status groups, pressed while shown, and toggles it", () => {
    const onToggle = vi.fn();
    const host = document.createElement('div');
    const apps = [{ id: 'week-log', name: 'Week log', icon: { codicon: 'calendar' } }, { id: 'radar', name: 'Radar', icon: { viewBox: '0 0 16 16', path: 'M0 0H16V16H0Z' } }];

    hosts.push(host);
    mount(host, <StatusIconStrip groups={[]} onOpen={vi.fn()} shown="app:radar" onToggle={onToggle} apps={apps} />);
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-action="icon-strip-app"]')];

    expect(buttons.map((one) => [one.dataset['app'], one.dataset['tip'], one.getAttribute('aria-pressed'), one.querySelector('.codicon-calendar, svg.app-icon') !== null])).toEqual([['week-log', 'Week log', 'false', true], ['radar', 'Radar', 'true', true]]);
    expect(buttons[0]!.previousElementSibling?.className).toBe('icon-strip-rule');
    buttons[0]!.click();
    expect(onToggle.mock.calls).toEqual([['app:week-log']]);
  });

  it('renders PhoneNavBar with Work and the main views, labelled Work, Worktrees, Server and Settings, the one shown active', () => {
    const onWork = vi.fn();
    const onShow = vi.fn();
    const workHost = document.createElement('div');

    hosts.push(workHost);
    mount(workHost, <PhoneNavBar active="work" onWorkItems={onWork} onShow={onShow} />);
    expect([...workHost.querySelectorAll<HTMLButtonElement>('button')].map((one) => one.dataset['action'])).toEqual(['bottom-bar-work', 'bottom-bar-worktrees', 'bottom-bar-task-manager', 'bottom-bar-settings']);
    // The labels the operator chose (2026-12-14).
    expect([...workHost.querySelectorAll('.bottom-bar-label')].map((one) => one.textContent)).toEqual(['Work', 'Worktrees', 'Server', 'Settings']);
    expect(workHost.querySelector('[data-action="bottom-bar-work"]')?.classList.contains('active')).toBe(true);
    expect(workHost.querySelector('[data-action="bottom-bar-work"]')?.getAttribute('aria-current')).toBe('page');
    // Work takes the work item's briefcase, which stands for a work item everywhere.
    expect(workHost.querySelector('[data-action="bottom-bar-work"] .codicon')?.className).toBe('codicon codicon-briefcase');

    const settingsHost = document.createElement('div');

    hosts.push(settingsHost);
    mount(settingsHost, <PhoneNavBar active="settings" onWorkItems={onWork} onShow={onShow} />);
    expect(settingsHost.querySelector('[data-action="bottom-bar-settings"]')?.classList.contains('active')).toBe(true);
    expect(settingsHost.querySelector('[data-action="bottom-bar-settings"]')?.getAttribute('aria-current')).toBe('page');
    expect(settingsHost.querySelector('[data-action="bottom-bar-work"]')?.getAttribute('aria-current')).toBeNull();
    settingsHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-work"]')!.click();
    settingsHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-task-manager"]')!.click();
    settingsHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-settings"]')!.click();
    expect([onWork.mock.calls.length, onShow.mock.calls]).toEqual([1, [['task-manager'], ['settings']]]);

    // One plugin's app follows Work.
    const appHost = document.createElement('div');

    hosts.push(appHost);
    mount(appHost, <PhoneNavBar active="app:week-log" onWorkItems={onWork} onShow={onShow} app={{ id: 'week-log', name: 'Week log', icon: { codicon: 'calendar' } }} />);
    expect([...appHost.querySelectorAll<HTMLButtonElement>('button')].map((one) => one.dataset['action'])).toEqual(['bottom-bar-work', 'bottom-bar-app', 'bottom-bar-worktrees', 'bottom-bar-task-manager', 'bottom-bar-settings']);
    expect(appHost.querySelector('[data-action="bottom-bar-app"]')?.getAttribute('aria-current')).toBe('page');
    appHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-app"]')!.click();
    expect(onShow).toHaveBeenLastCalledWith('app:week-log');
  });

  it("draws the pinned work items between the brand and the group icons in the order pinned, each with its tile and needs-you dot", () => {
    const onOpenPinned = vi.fn();
    const onCustomize = vi.fn();
    const groups = [
      listGroup('blocked', [listRow(4, { title: 'Ask', pinnedAt: 30, questions: 2, tile: { icon: ROCKET, letter: null, color: 'teal' } }), listRow(5, { title: 'Failed', pinnedAt: 40, stripe: 'error', tile: { icon: null, letter: 'V2', color: 'purple' } })], { title: 'Blocked on you' }),
      listGroup('review', [listRow(6, { title: 'Look', pinnedAt: 20 }), listRow(10, { title: 'Check', pinnedAt: 60, questions: 1 })], { title: 'Ready for review' }),
      listGroup('progress', [listRow(7, { title: 'Busy', pinnedAt: 10, sourceKind: 'adhoc', tile: { icon: null, letter: null, color: 'amber' } }), listRow(8), listRow(11, { title: 'Pick', pinnedAt: 70, questions: 3 })], { title: 'In progress' }),
      listGroup('done', [listRow(9, { title: 'Shipped', pinnedAt: 50 })], { title: 'Done' }),
    ];
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, <StatusIconStrip groups={groups} icons={{ github: GITHUB_ICON }} openWorkItem="item:4" onOpenPinned={onOpenPinned} onCustomize={onCustomize} onOpen={vi.fn()} />);
    const pins = [...host.querySelectorAll<HTMLButtonElement>('.icon-strip-pinned')];

    expect(pins.map((one) => one.dataset['pinned'])).toEqual(['7', '6', '4', '5', '9', '10', '11']);
    // After the brand, before the group icons, with a rule after them.
    const kinds = [...host.children].map((one) => (one.classList.contains('icon-strip-pinned') ? 'pin' : one.classList.contains('icon-strip-rule') ? 'rule' : one.hasAttribute('data-group') ? 'group' : 'other'));

    expect(kinds.filter((kind) => kind !== 'other')).toEqual(['pin', 'pin', 'pin', 'pin', 'pin', 'pin', 'pin', 'rule', 'group', 'group', 'group', 'group', 'group']);
    expect(host.children[kinds.indexOf('pin') - 1]?.className).toContain('brand');
    // The tooltip says why it needs the operator, its group and whether questions wait, never how many.
    expect(pins.map((one) => one.dataset['tip'])).toEqual([
      'Busy · In progress',
      'Look · Ready for review',
      'Ask · Blocked on you · Questions waiting',
      'Failed · Blocked on you',
      'Shipped · Done',
      'Check · Ready for review · Questions waiting',
      'Pick · In progress · Questions waiting',
    ]);
    // The tile: its icon or letter in its colour, or its source's logo on its colour or grey; a source without a logo, such as ad-hoc, leaves
    // the tile empty.
    expect(pins.map((one) => [one.querySelector('.work-tile')!.className, one.querySelector('.work-tile svg.work-icon-svg') !== null, one.querySelector('.work-tile .source-logo') !== null])).toEqual([
      ['work-tile tile-amber strip-tile', false, false],
      ['work-tile tile-grey strip-tile', false, true],
      ['work-tile tile-teal strip-tile', true, false],
      ['work-tile tile-purple strip-tile', false, false],
      ['work-tile tile-grey strip-tile', false, true],
      ['work-tile tile-grey strip-tile', false, true],
      ['work-tile tile-grey strip-tile', false, true],
    ]);
    expect(pins.map((one) => one.querySelector('.work-tile-letter')?.outerHTML ?? null)).toEqual([null, null, null, '<span class="work-tile-letter two">V2</span>', null, null, null]);
    // The amber needs-you dot, with no count, in Blocked on you (failed too) or with a question waiting in any group; none for Ready for review
    // alone, and no other badge.
    expect(pins.map((one) => one.querySelector('.needs-you')?.className ?? null)).toEqual([null, null, 'needs-you needs-you-dot', 'needs-you needs-you-dot', null, 'needs-you needs-you-dot', 'needs-you needs-you-dot']);
    expect(pins.map((one) => one.querySelector('.needs-you')?.textContent ?? null)).toEqual([null, null, '', '', null, '', '']);
    expect(pins.filter((one) => one.querySelector('.icon-strip-badge') !== null)).toEqual([]);
    // The open work item's icon is marked.
    expect(pins.map((one) => [one.classList.contains('active'), one.getAttribute('aria-current')])).toEqual([[false, null], [false, null], [true, 'true'], [false, null], [false, null], [false, null], [false, null]]);
    // A status group's badge counts only the rows it lists, not its pinned work items', which their own icons count: Blocked on you's failed
    // pin gives it no error tone.
    expect([...host.querySelectorAll<HTMLElement>('.icon-strip-button[data-group]')].map((one) => [one.dataset['group'], one.dataset['tip'], one.querySelector('.icon-strip-badge')?.textContent ?? null])).toEqual([
      ['review', 'Ready for review', null],
      ['blocked', 'Blocked on you', null],
      ['progress', 'In progress (1)', '1'],
      ['unstarted', 'Not started', null],
      ['snoozed', 'Snoozed', null],
    ]);

    pins[0]!.click();
    expect(onOpenPinned).toHaveBeenLastCalledWith('item:7');
    pins[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onCustomize).toHaveBeenLastCalledWith('item:6');
    expect(onOpenPinned).toHaveBeenCalledTimes(1);
  });

  it('opens Customize from a pinned icon held for half a second by touch, and not the work item on its release', () => {
    vi.useFakeTimers();
    const onOpenPinned = vi.fn();
    const onCustomize = vi.fn();
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, <StatusIconStrip groups={[listGroup('progress', [listRow(3, { pinnedAt: 1 })])]} onOpenPinned={onOpenPinned} onCustomize={onCustomize} onOpen={vi.fn()} />);
    const pin = host.querySelector<HTMLButtonElement>('[data-pinned="3"]')!;
    const touch = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true });

      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      act(() => void pin.dispatchEvent(event));
    };

    try {
      // A short tap opens the work item.
      touch('pointerdown');
      vi.advanceTimersByTime(200);
      touch('pointerup');
      pin.click();
      expect([onOpenPinned.mock.calls, onCustomize.mock.calls]).toEqual([[['item:3']], []]);

      touch('pointerdown');
      vi.advanceTimersByTime(500);
      expect(onCustomize).toHaveBeenLastCalledWith('item:3');
      touch('pointerup');
      pin.click();
      expect(onOpenPinned).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws the pinned icons and their rule', () => {
    const groups = [listGroup('progress', [listRow(3, { pinnedAt: 1 }), listRow(4)])];
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, <StatusIconStrip groups={groups} onOpenPinned={vi.fn()} onOpen={vi.fn()} />);
    expect([[...host.querySelectorAll<HTMLElement>('.icon-strip-pinned')].map((one) => one.dataset['pinned']), host.querySelectorAll('.icon-strip-rule').length, host.querySelectorAll('[data-group]').length]).toEqual([['3'], 1, 5]);
  });

  it('draws no pinned icons and no rule while nothing is pinned', () => {
    const { host } = draw([listGroup('progress', [listRow(1)])]);

    expect(host.querySelector('.icon-strip-pinned, .icon-strip-rule')).toBeNull();
  });
});
