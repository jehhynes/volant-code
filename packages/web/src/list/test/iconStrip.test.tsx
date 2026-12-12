import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { mount, unmount } from '../../shell/island.js';
import { listGroup, listRow, ROCKET } from '../../test/pageFixtures.js';
import { PhoneNavBar, StatusIconStrip, STRIP_GROUPS } from '../iconStrip.js';

describe('the status icon strip', () => {
  const hosts: HTMLElement[] = [];

  afterEach(() => hosts.splice(0).forEach(unmount));

  const draw = (
    groups: Parameters<typeof StatusIconStrip>[0]['groups'],
    onOpen = vi.fn(),
    taskManagerOpen?: boolean,
    onToggleTaskManager?: () => void,
    settingsOpen?: boolean,
    onToggleSettings?: () => void,
    listBeside?: boolean,
  ) => {
    const host = document.createElement('div');

    hosts.push(host);
    mount(
      host,
      <StatusIconStrip
        groups={groups}
        listBeside={listBeside}
        onOpen={onOpen}
        taskManagerOpen={taskManagerOpen}
        onToggleTaskManager={onToggleTaskManager}
        settingsOpen={settingsOpen}
        onToggleSettings={onToggleSettings}
      />,
    );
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

  it('shows the status groups whether the list is beside the page or not, with no Work items button', () => {
    for (const listBeside of [true, false]) {
      const onOpen = vi.fn();
      const { host } = draw([listGroup('review', [listRow(1)])], onOpen, false, vi.fn(), false, vi.fn(), listBeside);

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
      expect(button.title).toBe(title);
    }

    const review = host.querySelector<HTMLButtonElement>('[data-group="review"]')!;

    expect(review.classList.contains('empty')).toBe(false);
    expect(review.querySelector('.icon-strip-badge')?.textContent).toBe('2');
    expect(review.getAttribute('aria-label')).toBe('Ready for review (2)');
    expect(review.title).toBe('Ready for review (2)');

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

  it('renders Task Manager pinned to the bottom with active state and calls onToggleTaskManager', () => {
    const onToggle = vi.fn();
    const closed = draw([], vi.fn(), false, onToggle);
    const closedButton = closed.host.querySelector<HTMLButtonElement>('.icon-strip-bottom [data-action="icon-strip-task-manager"]')!;

    expect(closedButton).not.toBeNull();
    expect(closedButton.getAttribute('aria-label')).toBe('Task Manager');
    expect(closedButton.title).toBe('Task Manager');
    expect(closedButton.getAttribute('aria-pressed')).toBe('false');
    expect(closedButton.classList.contains('active')).toBe(false);
    closedButton.click();
    expect(onToggle).toHaveBeenCalledTimes(1);

    const open = draw([], vi.fn(), true, onToggle);
    const openButton = open.host.querySelector<HTMLButtonElement>('[data-action="icon-strip-task-manager"]')!;

    expect(openButton.getAttribute('aria-pressed')).toBe('true');
    expect(openButton.classList.contains('active')).toBe(true);
  });

  it('renders Settings gear below Task Manager in the bottom group with active state and hides it when omitted', () => {
    const onTask = vi.fn();
    const onSettings = vi.fn();
    const withoutSettings = draw([], vi.fn(), false, onTask);

    expect(withoutSettings.host.querySelector('[data-action="icon-strip-settings"]')).toBeNull();

    const closed = draw([], vi.fn(), false, onTask, false, onSettings);
    const bottomButtons = [...closed.host.querySelectorAll<HTMLButtonElement>('.icon-strip-bottom > button')];

    expect(bottomButtons.map((button) => button.dataset['action'])).toEqual(['icon-strip-task-manager', 'icon-strip-settings']);

    const gear = bottomButtons[1]!;

    expect(gear.getAttribute('aria-label')).toBe('Settings');
    expect(gear.title).toBe('Settings');
    expect(gear.getAttribute('aria-pressed')).toBe('false');
    expect(gear.classList.contains('active')).toBe(false);
    expect(gear.querySelector('.codicon-settings-gear')).not.toBeNull();
    gear.click();
    expect(onSettings).toHaveBeenCalledTimes(1);

    const open = draw([], vi.fn(), false, onTask, true, onSettings);
    const openGear = open.host.querySelector<HTMLButtonElement>('[data-action="icon-strip-settings"]')!;

    expect(openGear.getAttribute('aria-pressed')).toBe('true');
    expect(openGear.classList.contains('active')).toBe(true);
  });

  it('renders PhoneNavBar with Work items, Task Manager, and Settings with active state', () => {
    const onWork = vi.fn();
    const onTask = vi.fn();
    const onSettings = vi.fn();
    const workHost = document.createElement('div');

    hosts.push(workHost);
    mount(workHost, <PhoneNavBar active="work" onWorkItems={onWork} onWorktrees={vi.fn()} onTaskManager={onTask} onSettings={onSettings} />);
    expect([...workHost.querySelectorAll<HTMLButtonElement>('button')].map((one) => one.dataset['action'])).toEqual(['bottom-bar-work', 'bottom-bar-worktrees', 'bottom-bar-task-manager', 'bottom-bar-settings']);
    expect(workHost.querySelector('[data-action="bottom-bar-work"]')?.classList.contains('active')).toBe(true);
    expect(workHost.querySelector('[data-action="bottom-bar-work"]')?.getAttribute('aria-current')).toBe('page');
    // Work items takes the work item's briefcase, which stands for a work item everywhere.
    expect(workHost.querySelector('[data-action="bottom-bar-work"] .codicon')?.className).toBe('codicon codicon-briefcase');

    const settingsHost = document.createElement('div');

    hosts.push(settingsHost);
    mount(settingsHost, <PhoneNavBar active="settings" onWorkItems={onWork} onWorktrees={vi.fn()} onTaskManager={onTask} onSettings={onSettings} />);
    expect([...settingsHost.querySelectorAll<HTMLButtonElement>('button')].map((one) => one.dataset['action'])).toEqual(['bottom-bar-work', 'bottom-bar-worktrees', 'bottom-bar-task-manager', 'bottom-bar-settings']);
    expect(settingsHost.querySelector('[data-action="bottom-bar-settings"]')?.classList.contains('active')).toBe(true);
    expect(settingsHost.querySelector('[data-action="bottom-bar-settings"]')?.getAttribute('aria-current')).toBe('page');
    settingsHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-work"]')!.click();
    settingsHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-task-manager"]')!.click();
    settingsHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-settings"]')!.click();
    expect(onWork).toHaveBeenCalledTimes(1);
    expect(onTask).toHaveBeenCalledTimes(1);
    expect(onSettings).toHaveBeenCalledTimes(1);
  });

  it("draws the pinned work items between the brand and the group icons in the order pinned, each with its tile and needs-you dot", () => {
    const onOpenPinned = vi.fn();
    const onCustomize = vi.fn();
    const groups = [
      listGroup('blocked', [listRow(4, { title: 'Ask', pinnedAt: 30, questions: 2, tile: { icon: ROCKET, letter: null, color: 'teal' } }), listRow(5, { title: 'Failed', pinnedAt: 40, stripe: 'error', tile: { icon: null, letter: 'V2', color: 'purple' } })], { title: 'Blocked on you' }),
      listGroup('review', [listRow(6, { title: 'Look', pinnedAt: 20 }), listRow(10, { title: 'Check', pinnedAt: 60, questions: 1 })], { title: 'Ready for review' }),
      listGroup('progress', [listRow(7, { title: 'Busy', pinnedAt: 10, tile: { icon: null, letter: null, color: 'amber' } }), listRow(8), listRow(11, { title: 'Pick', pinnedAt: 70, questions: 3 })], { title: 'In progress' }),
      listGroup('done', [listRow(9, { title: 'Shipped', pinnedAt: 50 })], { title: 'Done' }),
    ];
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, <StatusIconStrip groups={groups} icons={{}} openWorkItem="item:4" onOpenPinned={onOpenPinned} onCustomize={onCustomize} onOpen={vi.fn()} />);
    const pins = [...host.querySelectorAll<HTMLButtonElement>('.icon-strip-pinned')];

    expect(pins.map((one) => one.dataset['pinned'])).toEqual(['7', '6', '4', '5', '9', '10', '11']);
    // After the brand, before the group icons, with a rule after them.
    const kinds = [...host.children].map((one) => (one.classList.contains('icon-strip-pinned') ? 'pin' : one.classList.contains('icon-strip-rule') ? 'rule' : one.hasAttribute('data-group') ? 'group' : 'other'));

    expect(kinds.filter((kind) => kind !== 'other')).toEqual(['pin', 'pin', 'pin', 'pin', 'pin', 'pin', 'pin', 'rule', 'group', 'group', 'group', 'group', 'group']);
    expect(host.children[kinds.indexOf('pin') - 1]?.className).toContain('brand');
    // The tooltip says why it needs the operator, its group and whether questions wait, never how many.
    expect(pins.map((one) => one.title)).toEqual([
      'Busy · In progress',
      'Look · Ready for review',
      'Ask · Blocked on you · Questions waiting',
      'Failed · Blocked on you',
      'Shipped · Done',
      'Check · Ready for review · Questions waiting',
      'Pick · In progress · Questions waiting',
    ]);
    // The tile: its icon or letter in its colour, or its source's logo on its colour or grey.
    expect(pins.map((one) => [one.querySelector('.work-tile')!.className, one.querySelector('.work-tile svg.work-icon-svg') !== null, one.querySelector('.work-tile .source-logo') !== null])).toEqual([
      ['work-tile tile-amber strip-tile', false, true],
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
    expect([...host.querySelectorAll<HTMLElement>('.icon-strip-button[data-group]')].map((one) => [one.dataset['group'], one.title, one.querySelector('.icon-strip-badge')?.textContent ?? null])).toEqual([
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

  it('draws the pinned icons and their rule only while the list is not beside the page, and switches with it', () => {
    const groups = [listGroup('progress', [listRow(3, { pinnedAt: 1 }), listRow(4)])];
    const host = document.createElement('div');
    const drawStrip = (listBeside: boolean): void => mount(host, <StatusIconStrip groups={groups} listBeside={listBeside} onOpenPinned={vi.fn()} onOpen={vi.fn()} />);
    const shown = () => [[...host.querySelectorAll<HTMLElement>('.icon-strip-pinned')].map((one) => one.dataset['pinned']), host.querySelectorAll('.icon-strip-rule').length, host.querySelectorAll('[data-group]').length];

    hosts.push(host);
    drawStrip(true);
    expect(shown()).toEqual([[], 0, 5]);
    drawStrip(false);
    expect(shown()).toEqual([['3'], 1, 5]);
    drawStrip(true);
    expect(shown()).toEqual([[], 0, 5]);
  });

  it('draws no pinned icons and no rule while nothing is pinned', () => {
    const { host } = draw([listGroup('progress', [listRow(1)])]);

    expect(host.querySelector('.icon-strip-pinned, .icon-strip-rule')).toBeNull();
  });
});
