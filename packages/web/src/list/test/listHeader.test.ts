import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { act } from 'preact/test-utils';
import { startPage } from '../../main.js';
import { bareKey, filterGroups, isKey, rangeSince, SEARCH_DELAY_MS } from '../search.js';
import type { PageGroup, PageHeader, PageNotice, PageRow, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import { flatten } from '../../test/css.js';
import { rendered } from '../../test/rendered.js';
import { expectWorking } from '../../test/working.js';
import { GITHUB_ICON, HARNESSES, serverAnswer, ZOHO_ICON } from '../../test/pageFixtures.js';

import { menuRows, FakeSource, listRow, listGroup, github, zoho, header, notice, orphans, posts, answers, root, reloads, start, flush, click, review, hello } from './listHeaderFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

describe('the list header', () => {
  it("draws each source kind's logo, gray while off, with the server's tooltip, and a plug for a kind without a logo", async () => {
    const { page, source } = start();
    const host = root.querySelector<HTMLElement>('.side-head')!;

    await hello(source, { header: header({ sources: [github, { ...zoho, enabled: false }, { kind: 'jira', enabled: true, title: 'jira: polled', sources: [{ name: 'jira', enabled: true }] }] }) });

    const buttons = [...host.querySelectorAll<HTMLElement>('.source-toggle')];

    // The app's icon and name come first; page.css shows them only on a phone, where no window title names the app (the operator's decision).
    const title = host.querySelector('.list-header > .list-title:first-child');

    expect(title?.textContent).toBe('Volant Code');
    expect(title?.querySelector('img.list-title-icon')?.getAttribute('src')).toBe('icons/icon-32.png');
    // The drawing made for each density: 16 px at 1x, 32 at 2x, 48 at 3x.
    expect(title?.querySelector('img.list-title-icon')?.getAttribute('srcset')).toBe('icons/icon-72.png 2x, icons/icon-96.png 3x');
    expect(title?.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(buttons.map((one) => one.getAttribute('aria-label'))).toEqual(['gh', 'Zoho Desk', 'jira']);
    expect(buttons[0]!.dataset['tip']).toBe('gh: on\nClick to stop polling gh');
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1]!.getAttribute('aria-haspopup')).toBe('menu');
    // A logo is its kind's declared path, filled or outlined, in its color for each theme.
    const logo = (button: HTMLElement) => button.querySelector<SVGElement>('svg.source-logo')!;
    const paint = (button: HTMLElement) => ['fill', 'stroke', 'vector-effect'].map((name) => logo(button).querySelector('path')?.getAttribute(name) ?? null);

    expect(logo(buttons[0]!).querySelector('path')?.getAttribute('d')).toBe(GITHUB_ICON.path);
    expect(logo(buttons[0]!).getAttribute('viewBox')).toBe(GITHUB_ICON.viewBox);
    expect(logo(buttons[0]!).getAttribute('class')).toBe('source-logo source-color');
    expect(paint(buttons[0]!)).toEqual(['currentColor', null, null]);
    expect([logo(buttons[0]!).style.getPropertyValue('--source-dark'), logo(buttons[0]!).style.getPropertyValue('--source-light')]).toEqual(['#f0f6fc', '#1f2328']);
    expect(logo(buttons[1]!).querySelector('path')?.getAttribute('d')).toBe(ZOHO_ICON.path);
    expect(logo(buttons[1]!).getAttribute('class')).toBe('source-logo source-color off');
    expect(paint(buttons[1]!)).toEqual(['none', 'currentColor', 'non-scaling-stroke']);
    expect(buttons[2]!.querySelector('.codicon-plug.source-logo')).not.toBeNull();
    // No sources, no icons.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [] }) });
    await rendered();
    expect(host.querySelector('.header-sources')).toBeNull();
    page.close();
  });

  it('shows the bell without a dot and nothing above the groups without an action notice, and a dot and the count in its name with one', async () => {
    const { page, source } = start();
    const bell = () => root.querySelector<HTMLElement>('.notice-bell');

    await hello(source);
    expect(bell()?.querySelector('.unread-dot')).toBeNull();
    expect(bell()?.getAttribute('aria-label')).toBe('Notices');
    expect(root.querySelector('.list-header')?.nextElementSibling?.matches('.notice-panel, .list-note, .holder-notice')).not.toBe(true);
    // A transient notice alone is no reason for a dot.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('holder-restarting', { class: 'transient' })] }) });
    await rendered();
    expect(bell()?.querySelector('.unread-dot')).toBeNull();
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings'), notice('holder-restarting', { class: 'transient' }), orphans] }) });
    await rendered();
    // An unread dot, not a count, on the bell; its name carries the count.
    expect(bell()?.querySelector('.unread-dot')).not.toBeNull();
    expect(bell()?.textContent).toBe('');
    expect(bell()?.getAttribute('aria-label')).toBe('Notices: 2');
    expect(bell()?.getAttribute('aria-expanded')).toBe('false');
    // It sits before Search, and nothing is drawn between the header and the list.
    expect(bell()?.closest('.menu-anchor')?.nextElementSibling?.querySelector('.search-toggle') != null).toBe(true);
    expect(root.querySelector('.notice-panel')).toBeNull();
    page.close();
  });

  it("opens the bell's notices with each one's time, action and ×, and Dismiss all, and closes them with Escape", async () => {
    const { page, source } = start(true);
    const notices = [notice('settings', { text: 'Settings: bad JSON', action: { kind: 'settings', label: 'Open Settings' } }), orphans, notice('holder-restarting', { class: 'transient', text: 'Restarting…', at: 10_000 - 2 * 3_600_000 })];

    await hello(source, { header: header({ notices }) });
    await click('.notice-bell');
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-expanded')).toBe('true');
    expect([...root.querySelectorAll('.notice-panel .notice')].map((one) => [one.getAttribute('data-id'), one.querySelector('.notice-text')?.textContent, one.querySelector('time')?.textContent, one.querySelector('[data-action="list-notice-action"]')?.textContent ?? null, one.querySelector('[data-action="list-notice-dismiss"]') !== null])).toEqual([
      ['settings', 'Settings: bad JSON', '8 min ago', 'Open Settings', false],
      ['orphans:1', '1 open session has no work item.', '8 min ago', 'Review', true],
      ['holder-restarting', 'Restarting…', '2 h ago', null, false],
    ]);
    expect(root.querySelector('.notice-panel [data-action="list-notice-dismiss-all"]')?.textContent).toBe('Dismiss all');
    act(() => void root.querySelector('.notice-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('.notice-panel')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));
    // Open, then the server's next list has no action notice: the dot goes, and the panel stays open with what is left.
    await click('.notice-bell');
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('holder-restarting', { class: 'transient' })] }) });
    await rendered();
    expect(root.querySelector('.notice-bell .unread-dot')).toBeNull();
    expect(root.querySelectorAll('.notice-panel .notice')).toHaveLength(1);
    await click('.notice-bell');
    // With nothing dismissible, no Dismiss all.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings')] }) });
    await rendered();
    await click('.notice-bell');
    expect(root.querySelector('[data-action="list-notice-dismiss-all"]')).toBeNull();
    page.close();
  });

  it('posts × and Dismiss all to the server, which keeps them, and shows its refusal in the toast', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ notices: [notice('settings'), orphans] }) });
    await click('.notice-bell');
    await click('[data-action="list-notice-dismiss"][data-id="orphans:1"]');
    await flush();
    answers['/page-notice-dismiss'] = { status: 409, body: { error: 'This notice is no longer shown.' } };
    await click('[data-action="list-notice-dismiss-all"]');
    await flush();
    await flush();
    const sent = posts.filter((one) => one.url === '/v1/conversation/page-notice-dismiss').map((one) => one.body);

    expect(sent).toEqual([expect.objectContaining({ pageKey: 'pk', id: 'orphans:1' }), expect.objectContaining({ pageKey: 'pk', all: true })]);
    expect(sent[0]).not.toHaveProperty('all');
    expect(sent[1]).not.toHaveProperty('id');
    expect(root.querySelector('.toast')?.textContent).toContain('This notice is no longer shown.');
    // The page hides nothing itself: the notice goes with the server's next list.
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-label')).toBe('Notices: 2');
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings')] }) });
    await rendered();
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-label')).toBe('Notices: 1');
    page.close();
  });

  it('draws a plugin path with its color and width in the header and phone menu, and grays disabled icons', async () => {
    const icon = { viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z', color: '#357abc', width: 24, fillRule: 'evenodd' as const };
    const sources = [{ kind: 'forum', label: 'Community', icon, enabled: true, title: 'forum', sources: [{ name: 'forum', enabled: true }] }];
    const { page, source } = start();
    const host = root.querySelector<HTMLElement>('.side-head')!;
    const list = async (patch: Partial<PageHeader>) => {
      source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header(patch) });
      await rendered();
    };

    await hello(source, { header: header({ sources }) });
    const svg = host.querySelector<SVGElement>('svg.source-logo')!;
    expect(svg.getAttribute('viewBox')).toBe(icon.viewBox);
    expect(svg.querySelector('path')?.getAttribute('d')).toBe(icon.path);
    expect(svg.querySelector('path')?.getAttribute('fill-rule')).toBe('evenodd');
    // One color serves both themes.
    expect([svg.style.getPropertyValue('--source-dark'), svg.style.getPropertyValue('--source-light')]).toEqual([icon.color, icon.color]);
    expect(svg.getAttribute('class')).toBe('source-logo source-color wide');
    expect(svg.style.getPropertyValue('--source-icon-width')).toBe('24px');
    expect(svg.classList.contains('off')).toBe(false);

    await list({ sources: [{ ...sources[0]!, enabled: false }] });
    expect(host.querySelector('.source-toggle svg.source-logo.off path')?.getAttribute('d')).toBe(icon.path);

    await list({ sources: [{ ...sources[0]!, sources: [{ name: 'forum', enabled: false }] }] });
    await click('.more-actions');
    expect(host.querySelector('.more-menu svg.source-logo.off path')?.getAttribute('d')).toBe(icon.path);
    page.close();
  });

  it("turns a source to the other of what the list holds as it is pressed, not of what the header drew", async () => {
    const { page, source } = start();

    await hello(source);
    // Another device stopped gh, and the press comes before the header draws it.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [{ ...github, enabled: false, sources: [{ name: 'gh', enabled: false }] }, zoho] }) });
    root.querySelector<HTMLElement>('.source-toggle[data-kind="github"]')!.click();
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-source', body: { name: 'gh', enabled: true } });
    page.close();
  });

  it('shows a source and auto-start as pressed at once, taking no second press until the server has answered and the list agrees, in either order', async () => {
    const { page, source } = start();
    const off = { ...github, enabled: false, sources: [{ name: 'gh', enabled: false }] };
    const list = async (patch: Partial<PageHeader>) => {
      source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header(patch) });
      await rendered();
    };
    const sent = (path: string) => posts.filter((one) => one.url.endsWith(path)).length;
    const cases = [
      { path: '/page-source', button: '.source-toggle[data-kind="github"]', state: 'aria-pressed', confirmed: { sources: [off, zoho] } },
      { path: '/page-auto-start', button: '.list-header > button.auto-start', state: 'aria-checked', confirmed: { autoStart: false } },
    ];

    await hello(source);

    for (const { path, button, state, confirmed } of cases) {
      const shown = () => root.querySelector(button)!.getAttribute(state);

      for (const listFirst of [true, false]) {
        const before = sent(path);
        let release!: () => void;
        const answer = async () => {
          release();
          await flush();
          await flush();
        };

        answers[path] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
        await list({});
        expect([button, shown()]).toEqual([button, 'true']);
        await click(button);
        expect([button, shown()]).toEqual([button, 'false']);
        await (listFirst ? list(confirmed) : answer());
        await click(button);
        await flush();
        expect([button, listFirst, shown(), sent(path)]).toEqual([button, listFirst, 'false', before + 1]);
        await (listFirst ? answer() : list(confirmed));
        await rendered();
        expect([button, shown()]).toEqual([button, 'false']);
      }

      // Refused, it shows what the server has.
      answers[path] = { status: 409, body: { error: 'No.' } };
      await click(button);
      await flush();
      await flush();
      expect([button, shown()]).toEqual([button, 'false']);
    }

    page.close();
  });

  it('shows the auto-start switch after the source icons and before the separator, sets it for every device with a click, and shows a refusal in the toast', async () => {
    const { page, source } = start();
    const toggle = () => root.querySelector<HTMLButtonElement>('.list-header > button.auto-start')!;

    await hello(source);
    expect([...root.querySelectorAll('.list-header > *')].map((one) => one.className).slice(1, 4)).toEqual(['header-sources', 'icon auto-start', 'header-separator']);
    expect(toggle().getAttribute('role')).toBe('switch');
    expect(toggle().getAttribute('aria-label')).toBe('Auto-start');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(toggle().dataset['tip']).toBe('Auto-start is on: Volant Code starts new work automatically');
    expect(toggle().querySelector('.auto-start-knob')?.classList.contains('codicon-run-all')).toBe(true);

    await click('.list-header > button.auto-start');
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-auto-start', body: { pageKey: 'pk', enabled: false } });
    // The switch slides at once, before the server's next list header confirms it.
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ autoStart: false }) });
    await rendered();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(toggle().dataset['tip']).toBe('Auto-start is off: Volant Code does not start new work automatically');
    expect(toggle().querySelector('.auto-start-knob')?.classList.contains('codicon-debug-pause')).toBe(true);

    answers['/page-auto-start'] = { status: 409, body: { error: 'sessions.concurrency must be a whole number from 1 to 10.' } };
    await click('.list-header > button.auto-start');
    await flush();
    await flush();
    expect(posts.at(-1)?.body).toMatchObject({ enabled: true });
    expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('sessions.concurrency must be a whole number from 1 to 10.');
    // A refusal slides it back to the server's value.
    await rendered();
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    // Without sources it still shows, before the bell.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [] }) });
    await rendered();
    expect(root.querySelector('.header-separator')).toBeNull();
    expect(toggle().previousElementSibling?.className).toBe('list-title');
    page.close();
  });

  it("turns a kind's one source on or off with a click, opens a check menu for several that stays open, and shows a refusal in the toast", async () => {
    const { page, source } = start();

    await hello(source);
    await click('.source-toggle[data-kind="github"]');
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-source', body: { pageKey: 'pk', name: 'gh', enabled: false } });
    expect(root.querySelector('.source-menu')).toBeNull();

    await click('.source-toggle[data-kind="zoho"]');
    expect(root.querySelector('.source-menu')?.getAttribute('aria-label')).toBe('Zoho Desk sources');
    expect([...root.querySelectorAll('.source-menu .menu-row')].map((row) => [row.textContent, row.getAttribute('aria-checked')])).toEqual([['desk', 'true'], ['help', 'false']]);
    await click('.source-menu [data-source="help"]');
    await flush();
    expect(posts.at(-1)?.body).toMatchObject({ name: 'help', enabled: true });
    // The menu stays open, and its check follows the server's next list.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [github, { ...zoho, sources: [{ name: 'desk', enabled: true }, { name: 'help', enabled: true }] }] }) });
    await rendered();
    expect(root.querySelector('.source-menu [data-source="help"]')?.getAttribute('aria-checked')).toBe('true');

    answers['/page-source'] = { status: 409, body: { error: 'No source is named help.' } };
    await click('.source-menu [data-source="help"]');
    await flush();
    await flush();
    expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('No source is named help.');
    await click('[data-action="toast-dismiss"]');
    expect(root.querySelector('.toast')).toBeNull();

    // Escape closes the menu and gives the focus back to its icon; a press outside closes it too.
    root.querySelector<HTMLElement>('.source-menu .menu-row')!.focus();
    await rendered();
    act(() => void root.querySelector('.source-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('.source-menu')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.source-toggle[data-kind="zoho"]'));
    await click('.source-toggle[data-kind="zoho"]');
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('.source-menu')).toBeNull();
    page.close();
  });

  const input = async (text: string) => {
    const box = root.querySelector<HTMLInputElement>('.search-box')!;

    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
  };
  const range = () => root.querySelector<HTMLSelectElement>('[data-action="list-range"]')?.selectedOptions[0]?.textContent;
  const pickRange = async (at: number) => {
    const select = root.querySelector<HTMLSelectElement>('[data-action="list-range"]')!;

    select.value = String(at);
    act(() => void select.dispatchEvent(new Event('change', { bubbles: true })));
    await rendered();
  };
  // A request's answer takes a few more turns through the page's timeouts (request.ts).
  const settle = async () => {
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
    }

    await rendered();
  };
  const titles = () => [...root.querySelectorAll('#list .group')].map((group) => [group.getAttribute('data-group'), [...group.querySelectorAll('.row-title')].map((title) => title.textContent)]);
  const searchHello = (source: FakeSource) =>
    hello(source, {
      groups: [
        listGroup('progress', [listRow(1, { title: 'Fix the inbox', search: 'Fix the inbox · gh 1 · dev:build · In progress' }), listRow(2, { title: 'Quotes', search: 'Quotes · gh 2 · PR #19002 · dev:plan · In progress', links: [{ label: 'PR #19002', url: 'u', kind: 'pr', badge: '19002', glyph: '\u{ea64}', color: null, mentioned: false }] })]),
        listGroup('done', [listRow(3, { title: 'Old inbox fix', search: 'Old inbox fix · gh 3 · Done' })]),
      ],
    });

  it('reads keys and words, and searches Done rows from the server after the Done list, every group with a match shown and the rest left out', () => {
    expect(bareKey('gh 18941')).toBe('18941');
    expect(bareKey('PR #19002')).toBe('19002');
    expect(bareKey('#107')).toBe('107');
    const groups = [listGroup('progress', [listRow(1, { search: 'Fix the inbox · gh 1', links: [{ label: 'PR #5', url: 'u', kind: 'pr', badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }] })]), listGroup('done', [listRow(3, { search: 'Old · gh 3' })])];

    expect(isKey('#107', groups)).toBe(true);
    expect(isKey('pr #5', groups)).toBe(true);
    expect(isKey('gh x', groups)).toBe(false);
    expect(filterGroups(groups, '', [])).toEqual(groups);
    expect(filterGroups(groups, 'INBOX fix', []).map((group) => [group.key, group.rows.map((row) => row.workItemId)])).toEqual([['progress', [1]]]);
    // A row the server found is listed after Done's own, once.
    expect(filterGroups(groups, 'gh', [listRow(3, { search: 'Old · gh 3' }), listRow(9, { search: 'Older · gh 9' })]).map((group) => [group.key, group.rows.map((row) => row.workItemId)])).toEqual([['progress', [1]], ['done', [3, 9]]]);
    const now = new Date(2026, 10, 21, 12).getTime();

    expect(rangeSince(1, now)).toBe(new Date(2026, 9, 21, 12).getTime());
    expect(rangeSince(2, now)).toBe(new Date(2026, 7, 21, 12).getTime());
    expect(rangeSince(3, now)).toBe(0);
    // A day the month back lacks is its last day.
    expect(rangeSince(1, new Date(2026, 2, 31, 12).getTime())).toBe(new Date(2026, 1, 28, 12).getTime());
    expect(rangeSince(2, new Date(2026, 4, 31, 12).getTime())).toBe(new Date(2026, 1, 28, 12).getTime());
  });

  it('searches 250 ms after the last key from 3 characters and at once for a key, opening Done for a match and hiding groups without one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();

    await searchHello(source);
    expect(titles()).toEqual([['progress', ['Fix the inbox', 'Quotes']], ['done', []]]);
    const filter = root.querySelector<HTMLButtonElement>('.search-toggle')!;

    expect([filter.getAttribute('aria-label'), filter.getAttribute('aria-expanded'), filter.querySelector('.codicon-filter') !== null]).toEqual(['Filter', 'false', true]);
    await click('.search-toggle');
    expect(filter.getAttribute('aria-expanded')).toBe('true');
    // With one source and one project the panel has neither list.
    expect([range(), root.querySelectorAll('.filter-list').length]).toEqual(['Last 2 weeks', 0]);
    await input('in');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    await rendered();
    expect(titles()).toHaveLength(2);
    await input('inbox');
    vi.advanceTimersByTime(SEARCH_DELAY_MS - 1);
    await rendered();
    expect(titles()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    await rendered();
    expect(titles()).toEqual([['progress', ['Fix the inbox']], ['done', ['Old inbox fix']]]);
    // Two weeks is the list the page has: nothing is asked of the server.
    expect(posts.some((post) => post.url.endsWith('/page-search'))).toBe(false);
    // A key searches at once, a link's too.
    await input('PR #19002');
    expect(titles()).toEqual([['progress', ['Quotes']]]);
    await input('zzz');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    await rendered();
    expect(titles()).toEqual([]);
    expect(root.querySelector('.search-none')?.textContent).toBe('No matches for "zzz" in the last 2 weeks.');
    expect([...root.querySelectorAll('.search-links button')].map((button) => button.textContent)).toEqual(['Search further back', 'All time', 'Clear search']);
    await click('.search-links [data-action="list-search-clear"]');
    expect(root.querySelector<HTMLInputElement>('.search-box')!.value).toBe('');
    expect(titles()).toEqual([['progress', ['Fix the inbox', 'Quotes']], ['done', []]]);
    // Escape closes the panel; the search still applies, and the line names it.
    await input('#2');
    expect(titles()).toEqual([['progress', ['Quotes']]]);
    root.querySelector('.search-box')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await rendered();
    expect(root.querySelector('.search-box')).toBeNull();
    expect(titles()).toEqual([['progress', ['Quotes']]]);
    expect(root.querySelector('.filter-line-text')?.textContent).toBe('"#2"');
    expect(filter.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(filter);
    page.close();
  });

  it("takes a key at once of a row the list holds as it is typed, though the list has not drawn it yet", async () => {
    const { page, source } = start();

    await searchHello(source);
    await click('.search-toggle');
    // A row comes, and its key is typed before the list draws it.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix the inbox', search: 'Fix the inbox · gh 1' }), listRow(7, { title: 'Late row', ticket: 'zd 4077', search: 'Late row · zd 4077' })])] });
    await input('zd 4077');
    expect(titles()).toEqual([['progress', ['Late row']]]);
    page.close();
  });

  it('filters by source from its panel, leaving collapsed groups collapsed, and names the filter in a line that opens the panel or clears it', async () => {
    const { page, source } = start();
    const line = () => root.querySelector('.filter-line-text')?.textContent;
    const boxes = () => [...root.querySelectorAll<HTMLButtonElement>('.source-filter-menu [data-action="source-check"]')];
    const toggle = async (at: number) => {
      act(() => boxes()[at]!.click());
      await rendered();
    };

    await hello(source, {
      groups: [
        listGroup('progress', [listRow(1, { title: 'Fix the inbox', source: 'gh' }), listRow(2, { title: 'Refund', source: 'desk', sourceKind: 'zoho' })]),
        listGroup('done', [listRow(3, { title: 'Old fix', source: 'gh' })]),
      ],
    });
    await click('.search-toggle');
    expect(line()).toBeUndefined();
    expect(boxes().map((one) => [one.textContent, one.getAttribute('aria-checked')])).toEqual([['github', 'true'], ['Zoho Desk', 'true']]);
    await toggle(1);
    expect(titles()).toEqual([['progress', ['Fix the inbox']], ['done', []]]);
    expect(boxes().map((one) => [one.getAttribute('aria-checked'), one.getAttribute('aria-disabled')])).toEqual([['true', 'true'], ['false', 'false']]);
    // The only checked source shows by its name.
    expect(line()).toBe('github');
    expect(root.querySelector('[data-action="filter-show"]')?.textContent).toBe('Show 2 work items');
    await click('.search-toggle');
    expect(titles()).toEqual([['progress', ['Fix the inbox']], ['done', []]]);
    // Work of the hidden source that waits on the operator puts the amber dot on the button, and none on the line.
    source.emit('list', { groups: [listGroup('blocked', [listRow(2, { source: 'desk', sourceKind: 'zoho', stripe: 'warning' })]), listGroup('progress', [listRow(1, { source: 'gh' })])] });
    await rendered();
    expect(root.querySelector('.search-toggle:has(.project-waiting)')?.getAttribute('aria-label')).toBe('Filter: You have work to review or answer in a hidden source');
    expect(root.querySelector('.filter-line .project-waiting')).toBeNull();
    await click('[data-action="filter-line-open"]');
    expect(root.querySelector('.source-filter-menu [data-value$=" desk"] .project-waiting')).not.toBeNull();
    // The search text stays and is named too.
    await input('#1');
    await click('.search-toggle');
    expect(line()).toBe('"#1" · github');
    await click('[data-action="filter-line-clear"]');
    expect(root.querySelector('.filter-line, .search-toggle .project-waiting')).toBeNull();
    expect(titles()).toHaveLength(2);
    expect(document.activeElement).toBe(root.querySelector('.search-toggle'));
    // One source leaves nothing to choose.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { source: 'gh' })])] });
    await click('.search-toggle');
    expect(root.querySelector('.source-filter-menu')).toBeNull();
    page.close();
  });

  it('keeps a source unchecked when a refined search finds only its rows', async () => {
    answers['/page-search'] = { status: 200, body: { rows: [listRow(40, { title: 'Older refund', search: 'refund', source: 'desk', sourceKind: 'zoho' })], more: false, through: 0 } };
    const { page, source } = start();

    // The list has rows of one source; the other's come from further back.
    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Refund badge', search: 'refund badge', source: 'gh' })]), listGroup('done', [])] });
    await click('.search-toggle');
    await input('refund');
    await pickRange(1);
    await vi.waitFor(() => expect(titles()).toEqual([['progress', ['Refund badge']], ['done', ['Older refund']]]));
    act(() => root.querySelectorAll<HTMLElement>('[data-action="source-check"]')[0]!.click());
    await rendered();
    expect(titles()).toEqual([['done', ['Older refund']]]);
    answers['/page-search'] = { status: 200, body: { rows: [], more: false, through: 0 } };
    await input('refund badge');
    await vi.waitFor(() => expect(root.querySelector('.search-none')?.textContent).toBe('No matches for "refund badge" from the selected sources in the last month.'));
    expect(titles()).toEqual([]);
    expect(root.querySelector('.filter-line-text')?.textContent).toBe('"refund badge" · Last month · 0 of 1 sources');
    expect(root.querySelector('[data-action="filter-show"]')?.textContent).toBe('Show 0 work items');
    // Checking it shows its rows.
    act(() => root.querySelector<HTMLElement>('[data-action="source-check"]')!.click());
    await rendered();
    expect(titles()).toEqual([['progress', ['Refund badge']]]);
    page.close();
  });

  it('says how far back the list goes and offers more while only a hidden source has matches, and Clear all takes the first range', async () => {
    answers['/page-search'] = { status: 200, body: { rows: [listRow(40, { title: 'Older refund', search: 'refund', project: 'p', source: 'desk', sourceKind: 'zoho' })], more: true, through: new Date(2026, 9, 3).getTime() } };
    const { page, source } = start();

    await hello(source, { groups: [listGroup('progress', [listRow(1, { search: 'inbox', project: 'p', source: 'gh' }), listRow(2, { search: 'quotes', project: 'p', source: 'desk', sourceKind: 'zoho' })]), listGroup('done', [])], header: header({ project: { key: 'p', name: 'P', managedBy: null } }) });
    await click('.search-toggle');
    await input('refund');
    await pickRange(1);
    await vi.waitFor(() => expect(titles()).toEqual([['done', ['Older refund']]]));
    act(() => root.querySelectorAll<HTMLElement>('[data-action="source-check"]')[1]!.click());
    await rendered();
    expect(titles()).toEqual([]);
    expect(root.querySelector('.search-none')?.textContent).toBe('No matches for "refund" from the selected sources in the results returned.');
    expect(root.querySelector('.search-note')?.textContent).toBe('Showing finished work back to October 3, 2026');
    expect(root.querySelector('[data-action="filter-show"]')?.textContent).toBe('Show 0+ work items');
    // Show more finds only the hidden source's rows again: the date moves.
    answers['/page-search'] = { status: 200, body: { rows: [listRow(40, { search: 'refund', project: 'p', source: 'desk', sourceKind: 'zoho' })], more: false, through: 0 } };
    await click('[data-action="list-search-more"]');
    await vi.waitFor(() => expect(root.querySelector('.search-note')?.textContent).toBe('Showing all finished work'));
    expect(root.querySelector('[data-action="list-search-more"]')).toBeNull();
    await click('[data-action="filter-clear"]');
    expect([range(), root.querySelector('.filter-line'), root.querySelector('.search-end')]).toEqual(['Last 2 weeks', null, null]);
    page.close();
  });

  it('asks the server for older Done rows when the range reaches back, drops an answer a newer search replaced, and shows Searching… and refusals', async () => {
    const { page, source } = start();
    const releases: Array<() => void> = [];
    const replies: Array<{ status: number; body: unknown }> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: JSON.parse(init?.body ?? '{}') as Record<string, unknown> });
      const reply = url.endsWith('/page-search') ? await new Promise<{ status: number; body: unknown }>((resolve) => releases.push(() => resolve(replies.shift()!))) : { status: 200, body: serverAnswer(url, init) };

      return { status: reply.status, ok: reply.status === 200, json: async () => reply.body } as unknown as Response;
    });

    page.close();
    root.replaceChildren();

    const second = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => new Date(2026, 10, 21, 12).getTime() });
    const stream = FakeSource.last!;

    await searchHello(stream);
    await click('.search-toggle');
    await input('#3');
    expect([range(), [...root.querySelectorAll('[data-action="list-range"] option')].map((one) => one.textContent)]).toEqual(['Last 2 weeks', ['Last 2 weeks', 'Last month', 'Last 3 months', 'All time']]);
    await pickRange(1);
    expect(range()).toBe('Last month');
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-search', body: { pageKey: 'pk', text: '3', since: new Date(2026, 9, 21, 12).getTime() } });
    expect(root.querySelector('.search-note')?.textContent).toBe('Searching…');
    // No "No matches" while the server searches.
    await input('#4');
    expect(root.querySelector('.search-none')).toBeNull();
    replies.push({ status: 200, body: { rows: [listRow(30, { title: 'Late answer', search: 'gh 30' })], more: false, through: 5 } });
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', search: 'Older work · gh 4' })], more: true, through: 5 } });
    releases.shift()!();
    await settle();
    expect(root.textContent).not.toContain('Late answer');
    releases.shift()!();
    await settle();
    expect(titles()).toEqual([['done', ['Older work']]]);
    expect(root.querySelector('.search-note')?.textContent).toBe(`Showing finished work back to ${new Date(5).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`);
    // An older row's key is a key too: it searches at once.
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', ticket: 'zd 4077', search: 'Older work · zd 4077' })], more: false, through: 5 } });
    await input('older');
    // The search goes after its pause.
    await vi.waitFor(() => expect(posts.filter((post) => post.url.endsWith('/page-search')).at(-1)?.body['text']).toBe('older'));
    releases.shift()!();
    await settle();
    await input('zd 4077');
    expect(posts.filter((post) => post.url.endsWith('/page-search')).at(-1)?.body['text']).toBe('zd 4077');
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', ticket: 'zd 4077', search: 'Older work · zd 4077' })], more: false, through: 5 } });
    releases.shift()!();
    await settle();
    expect(titles()).toEqual([['done', ['Older work']]]);
    await input('#4');
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', search: 'Older work · gh 4' })], more: false, through: 5 } });
    releases.shift()!();
    await settle();
    // Search further back widens the range one step; All time is the last.
    await click('[data-action="list-search-further"]');
    expect(range()).toBe('Last 3 months');
    replies.push({ status: 500, body: { error: 'disk full' } });
    releases.shift()!();
    await settle();
    expect(root.querySelector('.search-note')?.textContent).toBe('Could not load older work: disk full');
    await click('[data-action="list-search-further"]');
    replies.push({ status: 200, body: { rows: [], more: false, through: 5 } });
    releases.shift()!();
    await settle();
    expect(root.querySelector('.search-none')?.textContent).toBe('No matches for "4".');
    expect([...root.querySelectorAll('.search-links button')].map((button) => button.textContent)).toEqual(['Clear search']);
    // Clear search keeps the range.
    await click('.search-links [data-action="list-search-clear"]');
    expect(range()).toBe('All time');
    expect(document.activeElement).toBe(root.querySelector('.search-toggle'));
    // Closing the filter's panel keeps it too.
    await click('.search-toggle');
    await click('.search-toggle');
    expect(range()).toBe('All time');
    // An answer whose rows the page cannot read shows as a failure, never as rows.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await pickRange(1);
    // The requests the range made without text stay unanswered.
    releases.splice(0);
    await input('#4');
    replies.push({ status: 200, body: { rows: [{ title: 'Unreadable row' }], more: false, through: 5 } });
    releases.shift()!();
    await settle();
    expect(root.textContent).not.toContain('Unreadable row');
    // Without the answer, nothing says that there are no matches.
    expect(root.querySelector('.search-none')).toBeNull();
    expect(root.querySelector('.search-note')?.textContent).toBe('Could not load older work: Could not complete the action. Try again.');
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^Volant Code: \/v1\/conversation\/page-search answered in another form: rows: \[0\] /)]]);
    second.close();
  });

  const change = async (selector: string, value: string | boolean) => {
    const field = root.querySelector<HTMLInputElement>(selector)!;

    if (typeof value === 'boolean') {
      field.checked = value;
    } else {
      field.value = value;
    }

    field.dispatchEvent(new Event(field.tagName === 'SELECT' || field.type === 'checkbox' ? 'change' : 'input', { bubbles: true }));
    await rendered();
  };


  it('says no source was checked while no project is known yet', async () => {
    const { page } = start();

    await click('.more-actions');
    await click('.more-menu [data-action="list-poll"]');
    await flush();
    expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('Could not check the sources: no project is connected yet.');
    expect(posts.filter((one) => one.url.endsWith('/page-poll'))).toEqual([]);
    page.close();
  });

  it("lists More Actions in its groups, the sources first for a phone", async () => {
    const { page, source } = start();

    await hello(source);
    await click('.more-actions');
    expect(root.querySelector('.more-actions')?.getAttribute('aria-expanded')).toBe('true');
    expect(menuRows()).toEqual(['gh', 'Zoho Desk: desk', 'Zoho Desk: help', '-', 'Show item numbers', '-', 'Check sources now', 'Your environments…']);
    // The source rows are for a phone and a header too narrow for the icons: page.css hides them outside the phone's layout while the icons are in the header.
    expect([...root.querySelectorAll('.more-menu .more-source')]).toHaveLength(4);
    expect(root.querySelector('.more-menu [data-source="help"]')?.getAttribute('aria-checked')).toBe('false');
    await click('.more-menu [data-source="help"]');
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-source', body: { name: 'help', enabled: true } });
    expect(root.querySelector('.more-menu')).not.toBeNull();

    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [] }) });
    await rendered();
    expect(menuRows()).toEqual(['Show item numbers', '-', 'Check sources now', 'Your environments…']);

    // Check sources now polls, its card showing until the server took it; chosen again meanwhile, it sends nothing.
    const icon = () => [root.querySelector('.toast-text')?.textContent, /codicon-(loading|check)/.exec(root.querySelector('.toast-icon')?.className ?? '')?.[1]];
    let release!: () => void;

    answers['/page-poll'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
    await click('.more-menu [data-action="list-poll"]');
    expect(icon()).toEqual(['Source check requested', 'loading']);
    await click('.more-actions');
    await click('.more-menu [data-action="list-poll"]');
    await flush();
    expect(posts.filter((one) => one.url.endsWith('/page-poll'))).toHaveLength(1);
    release();
    await flush();
    await flush();
    expect(icon()).toEqual(['Source check requested', 'check']);

    // The server's refusal shows in the toast.
    answers['/page-poll'] = { status: 409, body: { error: 'Every source is off.' } };
    await click('.more-actions');
    await click('.more-menu [data-action="list-poll"]');
    await flush();
    await flush();
    expect(posts.at(-1)?.url).toBe('/v1/conversation/page-poll');
    expect(root.querySelector('.more-menu')).toBeNull();
    expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('Every source is off.');

    page.close();
  });

  it("toggles Show item numbers in More actions, showing or hiding the ticket's reference and link numbers and persisting to device storage", async () => {
    const links: PageRow['links'] = [
      { label: 'PR #42', url: 'https://github.com/o/r/pull/42', kind: 'pr', badge: '42', glyph: '\u{ea64}', color: { dark: '#a371f7', light: '#8250df' }, mentioned: false },
    ];
    const groups = [listGroup('progress', [listRow(1, { ticket: 'gh 1', ref: '#1', url: 'https://github.com/o/r/issues/1', links })])];
    const ref = () => root.querySelector('[data-work-item="1"] .row-line > .row-link.ref .row-link-text')?.textContent ?? null;
    const logoLink = () => root.querySelector('[data-work-item="1"] .row-source')!.getAttribute('role');
    const first = start();

    await hello(first.source, { groups });
    // Default OFF: no reference, so line 1's logo is the ticket's link; the secondary link is icon-only with an accessible name.
    expect(ref()).toBeNull();
    expect(logoLink()).toBe('link');
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')).toBeNull();
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr')!.getAttribute('aria-label')).toBe('PR #42');

    await click('.more-actions');
    const toggle = () => root.querySelector<HTMLElement>('.more-menu [data-action="list-item-numbers"]')!;
    expect(toggle().getAttribute('role')).toBe('menuitemcheckbox');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    await click('.more-menu [data-action="list-item-numbers"]');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem('volant.showItemNumbers')).toBe('1');
    expect(ref()).toBe('#1');
    expect(logoLink()).toBeNull();
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')!.textContent).toBe('42');
    first.page.close();

    // Persists across reload.
    const second = start();
    await hello(second.source, { groups });
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')!.textContent).toBe('42');
    await click('.more-actions');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    await click('.more-menu [data-action="list-item-numbers"]');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem('volant.showItemNumbers')).toBeNull();
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')).toBeNull();
    expect(ref()).toBeNull();
    expect(logoLink()).toBe('link');
    second.page.close();
  });

  /** A key pressed where the focus is, as the keyboard sends it. */
  const key = async (name: string, target: Element = document.activeElement!) => {
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  await rendered();
};

  it('takes Escape, Up and Down in each of its menus, Escape giving the focus back to the button that opened it', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ notices: [orphans] }) });

    for (const [opener, menu] of [['.source-toggle[data-kind="zoho"]', '.source-menu'], ['.more-actions', '.more-menu']] as const) {
      await click(opener);
      root.querySelector<HTMLElement>(opener)!.focus();
      await rendered();

      const rows = [...root.querySelectorAll<HTMLElement>(`${menu} .menu-row`)];

      expect(rows.length).toBeGreaterThan(1);
      // Down from the button takes the first row, then the next; Up goes back and stops at the first; Down stops at the last.
      await key('ArrowDown');
      expect(document.activeElement).toBe(rows[0]);
      await key('ArrowDown');
      expect(document.activeElement).toBe(rows[1]);
      await key('ArrowUp');
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows[0]);
      await key('ArrowUp');
      for (const _ of rows) await key('ArrowDown');
      expect(document.activeElement).toBe(rows.at(-1));
      await key('Escape');
      expect(root.querySelector(menu)).toBeNull();
      expect(document.activeElement).toBe(root.querySelector(opener));
    }

    // Up from the button takes the last row.
    await click('.more-actions');
    await key('ArrowUp', root.querySelector('.more-actions')!);
    expect(document.activeElement).toBe([...root.querySelectorAll('.more-menu .menu-row')].at(-1));
    // An Escape with the focus fallen to the page's body closes the open menu too.
    (document.activeElement as HTMLElement).blur();
    await rendered();
    await key('Escape', document.body);
    expect(root.querySelector('.more-menu')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.more-actions'));

    // The bell's notices hold no menu rows: Escape closes them and gives the focus back to the bell.
    await click('.notice-bell');
    root.querySelector<HTMLElement>('[data-action="list-notice-dismiss-all"]')!.focus();
    await rendered();
    await key('Escape');
    expect(root.querySelector('.notice-panel')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));

    // An Escape a part already used closes nothing.
    await click('.more-actions');
    root.querySelector<HTMLElement>('.more-menu .menu-row')!.addEventListener('keydown', (event) => event.preventDefault());
    await key('Escape', root.querySelector('.more-menu .menu-row')!);
    expect(root.querySelector('.more-menu')).not.toBeNull();
    page.close();
  });

  it("moves Up and Down past More's source rows on a page wider than a phone's, whose stylesheet hides them there", async () => {
    const style = document.createElement('style');

    // Its nested rules written flat: jsdom's parser drops, with a warning, a nested rule whose selector does not start with &.
    style.textContent = flatten(PAGE_ASSETS['page.css']!.body);
    document.head.append(style);
    onTestFinished(() => style.remove());
    window.innerWidth = 1440;

    const { page, source } = start();

    await hello(source);
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    await click('.more-actions');
    await key('ArrowDown', root.querySelector('.more-actions')!);
    expect(document.activeElement).toBe(root.querySelector('.more-menu [data-action="list-item-numbers"]'));
    await key('ArrowUp');
    expect(document.activeElement).toBe(root.querySelector('.more-menu [data-action="list-item-numbers"]'));
    page.close();
  });

  it('gives the focus back to the bell when a dialog a notice opened closes', async () => {
    const { page, source } = start(true);
    const older = notice('holder-older:b1', {
      text: 'The terminal host that runs open sessions is out of date.',
      dismissible: true,
      action: { kind: 'holder-restart', label: 'Restart and resume', confirm: { question: 'Restart open sessions on the installed build?', detail: 'No session is interrupted.', action: 'Restart and resume' } },
    });
    const press = async (selector: string) => {
      act(() => void root.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      await rendered();
      await click(selector);
    };

    await hello(source, { header: header({ notices: [older] }) });
    await press('.notice-bell');
    await press('[data-action="list-notice-action"][data-kind="holder-restart"]');
    await flush();
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Restart open sessions on the installed build?');
    await press('#list-dialog [data-dismiss]');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));

    // Chosen by the keyboard too.
    await click('.notice-bell');
    root.querySelector<HTMLElement>('[data-action="list-notice-action"][data-kind="holder-restart"]')!.focus();
    await rendered();
    await key('Enter');
    await click('[data-action="list-notice-action"][data-kind="holder-restart"]');
    await flush();
    await key('Escape', root.querySelector('#list-dialog .dialog')!);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));
    page.close();
  });

  it("reads settings.json again on the server's settings-reloaded event: an untouched page shows the file, and unsaved edits stay under the changed-on-disk warning", async () => {
    const { page, source } = start();
    const read = (version: string, concurrency: number) => ({
      status: 200,
      body: { settings: { path: 'C:/s.json', version, value: { sessions: { concurrency } }, error: null }, harnesses: ['claude'], templateVariables: [], sourceKinds: ['github'], inUse: {}, enabled: {}, configDir: 'C:/c' },
    });
    const concurrency = () => root.querySelector<HTMLInputElement>('[data-path="sessions.concurrency"] input')!;

    answers['/page-settings-check'] = { status: 200, body: { issues: [] } };
    answers['/page-settings-read'] = read('v1', 2);
    await hello(source);
    await click('[data-action="icon-strip-settings"]');
    await flush();
    await flush();
    root.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="sessions"]')!.click();
    await rendered();
    await flush();
    expect(concurrency().value).toBe('2');

    answers['/page-settings-read'] = read('v2', 4);
    source.emit('settings-reloaded', {});
    await rendered();
    await flush();
    await flush();
    expect(concurrency().value).toBe('4');
    expect(root.querySelector('.settings-warning')).toBeNull();

    concurrency().value = '5';
    concurrency().dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    answers['/page-settings-read'] = read('v3', 6);
    source.emit('settings-reloaded', {});
    await rendered();
    await flush();
    await flush();
    expect(concurrency().value).toBe('5');
    expect(root.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard your changes to load the updated file.');
    expect(root.querySelector<HTMLButtonElement>('.settings-bar .dialog-button.primary')!.disabled).toBe(true);

    page.close();
  });

  it("closes Devices' pairing dialog on the server's device-paired event and shows the device with its name field focused", async () => {
    const { page, source } = start();
    const now = Date.now();
    const own = { id: '89abcdef', label: 'Windows · Edge', host: null, login: null, pageOrigin: null, via: null, createdAt: now, usedAt: now, current: true, name: null, enabled: true };
    const phone = { ...own, id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', current: false };

    answers['/page-settings-check'] = { status: 200, body: { issues: [] } };
    answers['/page-settings-read'] = { status: 200, body: { settings: { path: 'C:/s.json', version: 'v1', value: {}, error: null }, harnesses: ['claude'], templateVariables: [], sourceKinds: ['github'], inUse: {}, enabled: {}, configDir: 'C:/c' } };
    answers['/page-devices'] = { status: 200, body: { devices: [own] } };
    answers['/links'] = { status: 200, body: { grants: [], peers: [], paired: [] } };
    answers['/page-pair'] = { status: 200, body: { url: 'https://pc.tail.ts.net/page?t=' + 'a'.repeat(64), code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };
    await hello(source);
    await click('[data-action="icon-strip-settings"]');
    await flush();
    await flush();
    root.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="devices"]')!.click();
    await rendered();
    await flush();
    // Quiet buttons: a device's Rename is the default, its Sign out danger, and the one Pair a device… emphasis.
    const look = (one: Element) => ['primary', 'emphasis', 'danger'].filter((name) => one.classList.contains(name));

    expect([...root.querySelectorAll<HTMLButtonElement>('.settings-devices .dialog-button')].map((one) => [one.textContent, look(one)])).toEqual([
      ['Rename', []],
      ['Sign out', ['danger']],
      ['Pair a device…', ['emphasis']],
    ]);
    [...root.querySelectorAll<HTMLButtonElement>('.settings-devices button')].find((one) => one.textContent === 'Pair a device…')!.click();
    await flush();
    await rendered();
    expect(root.querySelector('#settings .dialog .pair-code')?.textContent).toBe('ABCD-EFGH');

    answers['/page-devices'] = { status: 200, body: { devices: [phone, own] } };
    source.emit('device-paired', { id: '0123abcd' });
    await flush();
    await rendered();
    await flush();
    await rendered();
    expect(root.querySelector('#settings .dialog')).toBeNull();
    expect(root.querySelector('[data-key="device-0123abcd"]')?.classList.contains('paired')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('[data-key="device-0123abcd"] .device-name-input'));
    page.close();
  });

  it("closes Pair an environment…'s panel on the server's environment-paired event, its code used up, and lists the new environment", async () => {
    const { page, source } = start();
    const now = Date.now();
    const laptop = { environment: 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', machine: 'laptop.tail.ts.net', pairedAt: now, usedAt: now, takesMessages: false, takesWork: false };

    answers['/page-settings-check'] = { status: 200, body: { issues: [] } };
    answers['/page-settings-read'] = { status: 200, body: { settings: { path: 'C:/s.json', version: 'v1', value: {}, error: null }, harnesses: ['claude'], templateVariables: [], sourceKinds: ['github'], inUse: {}, enabled: {}, configDir: 'C:/c' } };
    answers['/page-devices'] = { status: 200, body: { devices: [] } };
    answers['/links'] = { status: 200, body: { paired: [] } };
    answers['/link-code'] = { status: 200, body: { code: 'WXYZ-2345', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };
    await hello(source);
    await click('[data-action="icon-strip-settings"]');
    await flush();
    await flush();
    root.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="devices"]')!.click();
    await rendered();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-action="pair-environment"]')!.click();
    await flush();
    await rendered();
    expect(root.querySelector('[data-key="pair-panel"] .pair-code')?.textContent).toBe('WXYZ-2345');

    answers['/links'] = { status: 200, body: { paired: [laptop] } };
    source.emit('environment-paired', { id: laptop.environment });
    await flush();
    await rendered();
    await flush();
    await rendered();
    expect(root.querySelector('[data-key="pair-panel"]')).toBeNull();
    expect(root.querySelector(`[data-key="paired-${laptop.environment}"]`)?.classList.contains('paired')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('[data-action="pair-environment"]'));
    page.close();
  });

  it("shows the last work item that started needing the operator in the toast, neutral, opens it on a click, and hides it after 10 s off the pointer", async () => {
    vi.useFakeTimers();
    const { source } = start();

    await hello(source, { groups: [listGroup('blocked', [listRow(1), listRow(2)])] });
    source.emit('needs', { items: [{ workItemId: 1, message: 'gh 1 is waiting for your answer.' }, { workItemId: 2, message: 'gh 2 asks for permission.', icon: 'shield', tone: 'attention' }] });
    await rendered();
    expect(root.querySelector('.toast.toast-default .toast-text')?.textContent).toBe('gh 2 asks for permission.');
    expect(root.querySelector('.toast-icon')?.className).toBe('codicon codicon-shield toast-icon tone-attention');
    expect(root.querySelector('.toast')?.getAttribute('role')).toBe('status');
    // The pointer on it keeps it; off it, 10 s hide it.
    root.querySelector('.toast-text')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    await rendered();
    vi.advanceTimersByTime(15_000);
    await rendered();
    expect(root.querySelector('.toast')).not.toBeNull();
    root.querySelector('#toast')!.dispatchEvent(new Event('pointerleave'));
    await rendered();
    vi.advanceTimersByTime(9_000);
    await rendered();
    expect(root.querySelector('.toast')).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    await rendered();
    expect(root.querySelector('.toast')).toBeNull();

    // Open opens its work item and clears it; Dismiss only clears.
    source.emit('needs', { items: [{ workItemId: 1, message: 'gh 1 is waiting for your answer.' }] });
    await rendered();
    // An older environment sends no icon.
    expect(root.querySelector('.toast-icon')?.className).toBe('codicon codicon-briefcase toast-icon');
    await click('[data-action="toast-action"]');
    expect(root.querySelector('.toast')).toBeNull();
    expect(location.hash).toBe('#w=1');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(posts.filter((one) => one.url.endsWith('/select')).map((one) => one.body['workItemId'])).toEqual([1]);
    source.emit('needs', { items: [{ workItemId: 2, message: 'gh 2 asks for permission.' }] });
    await rendered();
    await click('[data-action="toast-dismiss"]');
    expect(root.querySelector('.toast')).toBeNull();
    expect(location.hash).toBe('#w=1');
  });

  it("runs a notice's action as More actions runs it: Review opens Server, Check again polls, on a paired device too", async () => {
    const { page, source } = start(false);

    await hello(source, { header: header({ notices: [orphans, notice('source:gh', { action: { kind: 'poll', label: 'Check again' } })] }) });
    await review();
    expect(root.querySelector('.notice-panel')).toBeNull();
    expect(root.querySelector('.side-head .settings-title')?.textContent).toBe('Server');
    await click('[data-action="bottom-bar-work"]');
    await click('.notice-bell');
    await click('[data-action="list-notice-action"][data-id="source:gh"]');
    await flush();
    expect(posts.some((one) => one.url === '/v1/conversation/page-poll')).toBe(true);
    page.close();
  });

  it("opens More with the sources on Turn on a source…, and Pair… at the unpaired project's General page, the IDs in the notice's tooltip", async () => {
    const { page, source } = start(true);
    const unpaired = notice('link:unpaired:acme:m1', { text: 'ACME is not paired with desk.', title: 'Environment m1 at https://desk.example.ts.net.', action: { kind: 'settings', label: 'Pair…', page: 'project:acme' } });

    await hello(source, { header: header({ notices: [notice('setup:sources', { text: 'No source is on.', action: { kind: 'sources', label: 'Turn on a source…' } }), unpaired] }) });
    await click('.notice-bell');
    expect(root.querySelector('[data-id="link:unpaired:acme:m1"] .notice-text')?.getAttribute('data-tip')).toBe('Environment m1 at https://desk.example.ts.net.');
    await click('[data-action="list-notice-action"][data-id="setup:sources"]');
    expect(root.querySelector('.notice-panel')).toBeNull();
    // The source rows show though the header is wide enough for the icons; More opened by hand lists them only where it folds them.
    expect(root.querySelector('.more-menu')?.classList.contains('folded')).toBe(true);
    expect(root.querySelectorAll('.more-menu .more-source').length).toBeGreaterThan(0);
    await click('.more-actions');
    await click('.more-actions');
    expect(root.querySelector('.more-menu')?.classList.contains('folded')).toBe(false);

    answers['/page-settings-check'] = { status: 200, body: { issues: [] } };
    answers['/page-settings-read'] = { status: 200, body: { settings: { path: 'C:/s.json', version: 'v1', value: { projects: { home: { name: 'Home' }, acme: { name: 'ACME', managedBy: { id: 'm1', address: 'https://desk.example.ts.net' } } } }, error: null }, harnesses: ['claude'], templateVariables: [], sourceKinds: ['github'], inUse: {}, enabled: {}, configDir: 'C:/c' } };
    answers['/links'] = { status: 200, body: { grants: [], peers: [], paired: [] } };
    await click('.notice-bell');
    await click('[data-action="list-notice-action"][data-id="link:unpaired:acme:m1"]');
    await flush();
    await flush();
    expect([root.querySelector('.settings-page-heading')?.textContent, root.querySelector('[data-action="settings-project"]')?.getAttribute('aria-label')]).toEqual(['General', 'Project: ACME']);
    page.close();
  });

  it("shows an answer of Held sessions' route the page cannot read as a failure, never as rows", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { page, source } = start();

    await hello(source, { header: header({ notices: [orphans] }) });
    answers['/held-list'] = { status: 200, body: { held: [{ session: 'orphan' }] } };
    await review();
    await flush();
    expect(root.querySelectorAll('.held-row')).toHaveLength(0);
    expect(root.querySelector('.dialog-error')?.textContent).toBe('Could not complete the action. Try again.');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^Volant Code: \/v1\/conversation\/held-list answered in another form: held: \[0\] item: /));
    page.close();
  });

  it("asks before the update notice's Update, keeps a failure in the dialog, and closes once it is installed", async () => {
    const { page, source } = start();
    const update = notice('update:1.3.0', { text: 'Volant Code 1.3.0 is available.', dismissible: true, action: { kind: 'update', label: 'Update…', version: '1.3.0' } });
    const go = async () => {
      await click('#list-dialog [data-action="list-dialog-go"]');
      await flush();
      await flush();
    };

    await hello(source, { header: header({ notices: [update] }) });
    await click('.notice-bell');
    await click('[data-action="list-notice-action"][data-kind="update"]');
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Update to Volant Code 1.3.0?');
    expect(posts.filter((one) => one.url.endsWith('/page-update-install'))).toEqual([]);

    answers['/page-update-install'] = { status: 409, body: { error: 'Could not install version 1.3.0: getaddrinfo ENOTFOUND' } };
    await go();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toContain('ENOTFOUND');
    answers['/page-update-install'] = { status: 200, body: { installed: '1.3.0' } };
    await go();
    expect(posts.filter((one) => one.url.endsWith('/page-update-install')).map((one) => one.body['version'])).toEqual(['1.3.0', '1.3.0']);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    page.close();
  });

  it('shows a notice dismissed, Update and Restart and resume as working while their answers are out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const { page, source } = start();
    const confirm = { question: 'Restart open sessions on the installed build?', detail: 'They resume.', action: 'Restart and resume' };
    const notices = [notice('update:1.3.0', { dismissible: true, action: { kind: 'update', label: 'Update…', version: '1.3.0' } }), notice('holder-older:b1', { action: { kind: 'holder-restart', label: 'Restart and resume', confirm } }), orphans];
    /** Holds the answer to `path` until the release this gives. */
    const hold = (path: string, body: unknown): (() => Promise<void>) => {
      let release!: () => void;

      answers[path] = { status: 200, body, wait: new Promise<void>((done) => (release = done)) };
      return async () => {
        release();
        await flush();
        await flush();
        expect(root.querySelector('button[aria-busy="true"]')).toBeNull();
      };
    };
    const fromBell = async (kind: string) => {
      await click('.notice-bell');
      await click(`[data-action="list-notice-action"][data-kind="${kind}"]`);
    };

    await hello(source, { header: header({ notices }) });

    let answered = hold('/page-notice-dismiss', { done: true });
    await click('.notice-bell');
    await expectWorking(root, '[data-action="list-notice-dismiss"][data-id="update:1.3.0"]');
    await answered();
    await click('.notice-bell');

    // Update's follows the install, not the press: closed and opened again it still shows.
    answered = hold('/page-update-install', { installed: '1.3.0' });
    await fromBell('update');
    await expectWorking(root, '#list-dialog [data-action="list-dialog-go"]');
    await click('#list-dialog [data-action="list-dialog-cancel"]');
    await fromBell('update');
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_050)));
    expect(root.querySelector('#list-dialog [data-action="list-dialog-go"]')?.ariaBusy).toBe('true');
    await answered();

    answered = hold('/page-holder-restart', { started: true });
    await fromBell('holder-restart');
    await expectWorking(root, '#list-dialog [data-action="list-dialog-go"]');
    await answered();
    page.close();
  });

  it("asks before the holder notice's Restart and resume, posts the detail it showed, and keeps a refusal in the sheet", async () => {
    const { page, source } = start();
    const confirm = { question: 'Restart open sessions on the installed build?', detail: 'This session is not idle, so the restart will interrupt its turn: Issue <8> (gh 108).', action: 'Restart and resume' };
    const older = notice('holder-older:b1', { text: 'The terminal host that runs open sessions is out of date.', dismissible: true, action: { kind: 'holder-restart', label: 'Restart and resume', confirm } });
    const restart = async () => {
      await click('.notice-bell');
      await click('[data-action="list-notice-action"][data-kind="holder-restart"]');
    };

    await hello(source, { header: header({ notices: [older] }) });
    await restart();
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Restart open sessions on the installed build?');
    expect(root.querySelector('#list-dialog .dialog-detail')?.textContent).toBe(confirm.detail);
    expect(document.activeElement?.textContent).toBe('Cancel');
    await click('#list-dialog [data-action="list-dialog-cancel"].dialog-button');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(posts.filter((one) => one.url.endsWith('/page-holder-restart'))).toEqual([]);

    // A refusal stays in the dialog; a start closes it.
    answers['/page-holder-restart'] = { status: 409, body: { error: 'The terminal host is already restarting.' } };
    await restart();
    await click('#list-dialog [data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('The terminal host is already restarting.');
    answers['/page-holder-restart'] = { status: 200, body: { started: true } };
    await click('#list-dialog [data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(posts.filter((one) => one.url === '/v1/conversation/page-holder-restart').map((one) => one.body['detail'])).toEqual([confirm.detail, confirm.detail]);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();

    // While it runs there is nothing to press: a restart begun meanwhile leaves the dialog nothing to confirm.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings'), notice('holder-restarting', { class: 'transient', text: 'Restarting open sessions on the installed build…' })] }) });
    await rendered();
    await click('.notice-bell');
    expect(root.querySelector('[data-action="list-notice-action"]')).toBeNull();
    page.close();
  });

  it('lists the holder notice on a paired device without Restart and resume', async () => {
    const { page, source } = start(false);
    const older = notice('holder-older:b1', { text: 'The terminal host that runs open sessions is out of date.', dismissible: true, action: { kind: 'holder-restart', label: 'Restart and resume', confirm: { question: 'Restart open sessions on the installed build?', detail: 'No session is interrupted.', action: 'Restart and resume' } } });

    await hello(source, { header: header({ notices: [older] }) });
    await click('.notice-bell');
    expect(root.querySelector('.notice[data-id="holder-older:b1"] .notice-text')?.textContent).toBe(older.text);
    expect(root.querySelector('[data-action="list-notice-action"]')).toBeNull();
    expect(root.querySelector('[data-action="list-notice-dismiss"][data-id="holder-older:b1"]')).not.toBeNull();
    page.close();
  });

  it('shows a one-time notice the server sends as a toast, and keeps it nowhere', async () => {
    const { page, source } = start();

    await hello(source);
    source.emit('notice', { notice: { id: 'holder-restarted:5', text: 'Open sessions restarted and 2 sessions resumed.', at: 5, icon: 'debug-restart' } });
    await rendered();
    expect(root.querySelector('.toast-icon')?.className).toBe('codicon codicon-debug-restart toast-icon');
    expect(root.querySelector('.toast.toast-default .toast-text')?.textContent).toBe('Open sessions restarted and 2 sessions resumed.');
    expect(root.querySelector('.notice-bell .unread-dot')).toBeNull();
    page.close();
  });

  it('draws its sheets at the page\'s root, over every column, with the list under them inert, and gives the focus back to the button that opened one', async () => {
    const { page, source } = start();
    const press = async (selector: string) => {
      root.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await rendered();
      await click(selector);
    };

    await hello(source, { header: header() });
    // Not inside the list's column, whose drawer and phone views would stack or hide it.
    expect(root.querySelector('#list-dialog')!.parentElement).toBe(root);
    await click('.more-actions');
    await press('[data-action="list-environments"]');
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Your environments');
    expect(root.querySelector('.side')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('#list-dialog')!.hasAttribute('inert')).toBe(false);
    await press('#list-dialog [data-action="list-dialog-cancel"].dialog-button');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(root.querySelector('[inert]')).toBeNull();
    // Back to More actions, which opened it.
    expect(document.activeElement).toBe(root.querySelector('.more-actions'));
    page.close();
  });
});
