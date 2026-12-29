import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { mount, unmount } from '../../shell/island.js';
import { MenuRow } from '../../shell/menu.js';
import { renderSideSwitch, TabButton } from '../strip.js';
import type { StripKind, TabFit, TabView } from '../tabs.js';

describe("a tab's menu", () => {
  let root: HTMLElement;
  const calls: unknown[] = [];

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    calls.length = 0;
  });
  afterEach(() => {
    unmount(root);
    root.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const view = (id: string, rules: Partial<TabView> = {}): TabView => ({
    id, fit: 0, selected: false, unread: false, closable: true, subject: id, label: id,
    choose: () => calls.push(['choose', id]),
    tab: () => TabButton({ selected: false, label: id, icon: 'file', attrs: {}, onClick: () => calls.push(['choose', id]) }),
    row: () => <MenuRow label={id} />,
    ...rules,
  });
  const draw = (tabs: TabView[], fit?: TabFit): void => {
    const kinds: StripKind[] = [{ tabs: () => tabs }];

    act(() => mount(root, renderSideSwitch('', { ...(fit === undefined ? {} : { fit }), row: 'item:1', kinds, pick: () => undefined, close: (closing, keep) => calls.push(['close', closing.map((one) => one.id), keep?.id ?? null]), browse: (url) => calls.push(['browse', url]), openWindow: (tab) => (tab.id === 'agent' ? null : () => calls.push(['window', tab.id])) })));
  };
  const strip = [view('files', { closable: false }), view('plan', { copy: { what: 'path', text: '/work/plan.md' } }), view('pr', { web: 'https://x/1', copy: { what: 'link', text: 'https://x/1' } })];
  const tab = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const send = (id: string, event: Event) => {
    act(() => void tab(id).dispatchEvent(event));
    return event;
  };
  const rightClick = (id: string) => send(id, new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.tab-point-menu .menu-row')].map((row) => `${row.textContent}${row.disabled ? ' (disabled)' : ''}`);
  const choose = (action: string) => act(() => root.querySelector<HTMLElement>(`.tab-point-menu [data-action="${action}"]`)!.click());

  it('offers what applies to the tab, a close row with nothing to close disabled, in place of the browser menu', () => {
    draw(strip);
    expect(rightClick('files').defaultPrevented).toBe(true);
    expect(rows()).toEqual(['Close others', 'Close to the right', 'Close all', 'Open in new window']);
    rightClick('plan');
    expect(rows()).toEqual(['Close', 'Close others', 'Close to the right', 'Close all', 'Open in new window', 'Copy path']);
    rightClick('pr');
    expect(rows()).toEqual(['Close', 'Close others', 'Close to the right (disabled)', 'Close all', 'Open in new window', 'Open in browser', 'Copy link']);
    draw([view('agent', { closable: false })]);
    rightClick('agent');
    expect(rows()).toEqual(['Close others (disabled)', 'Close to the right (disabled)', 'Close all (disabled)']);
  });

  it('closes only tabs with a close mark, naming the tab to show for Close others and Close to the right, and closes itself', () => {
    draw(strip);

    for (const [id, action] of [['plan', 'tab-close'], ['plan', 'tab-close-others'], ['files', 'tab-close-right'], ['files', 'tab-close-all']] as const) {
      rightClick(id);
      choose(action);
      expect(rows()).toEqual([]);
    }

    expect(calls).toEqual([['close', ['plan'], null], ['close', ['pr'], 'plan'], ['close', ['plan', 'pr'], 'files'], ['close', ['plan', 'pr'], null]]);
  });

  it('counts the tabs in More as to the right of those the strip shows', () => {
    draw([view('a'), view('b'), view('c', { selected: true })], { width: 150, more: 50, plain: 100, closable: 100, measured: {} });
    expect(root.querySelectorAll('[data-id]')).toHaveLength(1);
    rightClick('c');
    choose('tab-close-right');
    expect(calls).toEqual([['close', ['a', 'b'], 'c']]);
  });

  it('opens a tab in a window of its own', () => {
    draw(strip);
    rightClick('files');
    choose('tab-window');
    expect(calls).toEqual([['window', 'files']]);
  });

  it('opens a link in the browser and copies a full path', () => {
    const writeText = vi.fn(async () => undefined);

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    draw(strip);
    rightClick('pr');
    choose('tab-browse');
    expect(calls).toEqual([['browse', 'https://x/1']]);
    rightClick('plan');
    choose('tab-copy');
    expect(writeText).toHaveBeenCalledWith('/work/plan.md');
  });

  it('opens by the Menu key and Shift+F10, and gives the focus back to the tab on Escape', () => {
    draw(strip);

    for (const init of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
      tab('plan').focus();
      send('plan', new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
      expect(rows()).toHaveLength(6);
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })));
      expect(rows()).toEqual([]);
      expect(document.activeElement).toBe(tab('plan'));
    }
  });

  it('closes a tab by a middle click only where it has a close mark', () => {
    draw(strip);

    for (const id of ['files', 'plan']) {
      expect(send(id, new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 })).defaultPrevented).toBe(true);
      send(id, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    }

    expect(calls).toEqual([['close', ['plan'], null]]);
  });

  it("opens by a finger held on the tab, whose release chooses no tab, and not by one that moves or lifts", () => {
    vi.useFakeTimers();
    draw(strip);

    const finger = (type: string, clientX = 5) => send('plan', Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 5 }), { pointerType: 'touch' }));
    const wait = () => act(() => void vi.advanceTimersByTime(1_000));

    finger('pointerdown');
    finger('pointermove', 60);
    wait();
    expect(rows()).toEqual([]);
    finger('pointerdown');
    finger('pointerup');
    wait();
    expect(rows()).toEqual([]);
    finger('pointerdown');
    wait();
    expect(rows()).toHaveLength(6);
    finger('pointerup');
    expect(finger('mousedown').defaultPrevented).toBe(true);
    act(() => tab('plan').click());
    expect(rows()).toHaveLength(6);
    expect(calls).toEqual([]);
    act(() => tab('plan').click());
    expect(calls).toEqual([['choose', 'plan']]);
  });
});
