import { describe, expect, it } from 'vitest';
import { NOTHING } from '../../test/pageFixtures.js';
import { drawSideSwitch, drawTabs } from './strips.js';
import { artifactUrl } from '../../files/artifactFiles.js';
import { ARCHIVE_KEEP, archivedArtifacts, closedArtifacts, openArtifactsSeen, parseArtifactsSeen, unreadArtifacts } from '../../files/artifactState.js';
import type { TabFit } from '../tabs.js';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import { html } from '../../test/html.js';
import { frameLink } from '../linkTab.js';
import { changesTab, newChanges } from '../../changes/changes.js';
import { PAGE_ASSETS } from '@volant/web';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { stylesheet } from '../../test/css.js';
import { pageKey } from '../../test/pageKeys.js';

const artifact = (index: number): ArtifactView => ({ path: `chat/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: 1_000 + index });
const eight = [0, 1, 2, 3, 4, 5, 6, 7].map(artifact);
const paths = (markup: string, attribute: string) => [...markup.matchAll(new RegExp(`${attribute}="([^"]+)"`, 'g'))].map((match) => match[1]);
/** Room for `n` tabs of 100 px beside a 50 px More. */
const room = (n: number): TabFit => ({ width: n * 100 + 50, more: 50, plain: 100, closable: 100, measured: {} });
/** The artifact tabs' paths, from each tab's cell. */
const tabPaths = (markup: string) => [...markup.matchAll(/role="presentation" data-action="artifact" data-path="([^"]+)"/g)].map((match) => match[1]);

const css = stylesheet(PAGE_ASSETS['page.css']!.body);

describe('the artifact tabs', () => {
  const state = { ...NOTHING, connected: true, artifacts: eight };
  const parse = (markup: string): Document => new DOMParser().parseFromString(markup, 'text/html');

  it('puts only the chosen tab and its close mark in the tab order, a link tab, an artifact tab or History alike', () => {
    const links = [1, 2].map((n) => ({ url: `https://x/${n}`, label: `Link ${n}`, name: `Link ${n}`, icon: null }));
    const stops = (markup: string) => [...parse(markup).querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')].map((button) => button.getAttribute('aria-label') ?? button.dataset['url'] ?? button.textContent);
    const strip = (side: 'browser' | 'artifacts' | 'history', link?: string, open: string | null = null) => html(drawSideSwitch(side, { ...state, artifacts: eight.slice(0, 2) }, true, { links, history: true, ...(link === undefined ? {} : { link }), openArtifactPath: open, now: 2_000 }, false));

    // The chosen link's tab and close mark, the other link's neither; the artifacts' close marks are out of the order too; History's close mark is in the order with its tab, as the chosen tab's.
    // More, which lists the artifacts, follows.
    expect(stops(strip('browser', 'https://x/2'))).toEqual(['https://x/2', 'Close Link 2', 'More']);
    expect(stops(strip('artifacts', undefined, 'chat/a1.md'))).toEqual(['Note 1', 'Close Note 1', 'More']);
    expect(stops(strip('history'))).toEqual(['History', 'Close History', 'More']);
  });

  it('follow Status and Browser in the column, the open one chosen with a close mark, and More with the rest, Console among them', () => {
    // Room for four: the open one, History, then Browser and the newest artifact in strip order.
    const markup = html(drawSideSwitch('artifacts', state, true, { history: true, openArtifactPath: 'chat/a2.md', fit: room(4), now: 2_000 }));

    expect(paths(markup, 'data-side')).toEqual(['history', 'browser']);
    expect(tabPaths(markup)).toEqual(['chat/a7.md', 'chat/a2.md']);
    expect(markup).toMatch(/class="tab file-tab artifact-tab selected"[^>]*data-path="chat\/a2.md"/);
    // Each artifact tab has its own close button beside the tab's, so each takes the keyboard; the open one's is in the tab order.
    expect(markup.match(/<button class="tab-close" type="button" data-action="close-artifact"/g)).toHaveLength(2);
    expect(markup).toContain('data-path="chat/a2.md" aria-label="Close Note 2" data-tip="Close" tabindex="0"');
    expect(markup.match(/role="tab"/g)).toHaveLength(4);
    // More shows its icon alone and counts the tabs it holds, the six other artifacts and Console, in its name and tooltip.
    expect(parse(markup).querySelector('.tab-more-button')!.textContent).toBe('');
    expect(parse(markup).querySelector('.tab-more-button')!.getAttribute('aria-label')).toBe('7 more tabs');
    expect(parse(markup).querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('7 more tabs');
    expect(markup).not.toContain('tab-menu" role="menu"');
  });

  it('list in the open More menu the other tabs the strip does not show first, Console too, then every artifact', () => {
    // Console follows the artifact tabs in the strip, yet its row leads More, apart from the artifacts'; a7 and a6 have tabs, and rows too.
    const menu = parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: 'chat/a2.md', fit: room(3), now: 2_000 }), '.tab-more-button')).querySelector('.tab-menu')!;

    expect([...menu.children].map((row) => (row as HTMLElement).dataset['path'] ?? (row as HTMLElement).dataset['side'] ?? row.className)).toEqual(['console', 'menu-separator', 'chat/a7.md', 'chat/a6.md', 'chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a2.md', 'chat/a1.md', 'chat/a0.md']);
    // Console's row is drawn as its tab, by its icon and label, and chooses it as the tab does.
    expect(menu.querySelector('[data-side="console"] .codicon-terminal')).not.toBeNull();
    expect(menu.querySelector('[data-side="console"]')!.textContent).toBe('Console');
    // With only artifact tabs hidden, no separator.
    const artifactsOnly = parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(3), now: 2_000 }, false), '.tab-more-button')).querySelector('.tab-menu')!;

    expect([...artifactsOnly.children].map((row) => (row as HTMLElement).dataset['path'] ?? row.className)).toEqual(eight.map((one) => one.path).reverse());
  });

  it('shows an artifact\'s title, type and age instead of its kind in its menu row and tab', () => {
    const typed = [{ ...artifact(1), kind: 'plan', title: 'Rollout steps' }, { ...artifact(2), path: 'chat/a2.pdf', ext: 'pdf', type: 'file' as const, kind: 'report', title: 'Load test', updatedAt: 1_001 }, ...eight.slice(3)];
    const markup = html(drawSideSwitch('history', { ...state, artifacts: typed }, false, { openArtifactPath: null, fit: room(2), now: 1_001 + 3 * 60_000 }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;
    const row = menu.querySelector('[data-path="chat/a1.md"]')!;
    const pdf = menu.querySelector('[data-path="chat/a2.pdf"]')!;

    expect([...row.children].map((cell) => cell.className)).toEqual(['menu-gutter', 'title', 'menu-note']);
    expect(row.querySelector('.menu-gutter .codicon-markdown')).toBeNull();
    expect(row.querySelector('.title')!.textContent).toBe('Rollout steps');
    expect(row.querySelector('.menu-note')!.textContent).toBe('3 min ago');
    expect(row.getAttribute('aria-label')).toBe('Rollout steps, Markdown document, 3 min ago');
    expect(pdf.getAttribute('aria-label')).toBe('Load test, PDF, 3 min ago');
    expect(menu.textContent).not.toMatch(/plan|report/);
    expect(markup).not.toContain('menu-kind');
    // The tab: a tooltip naming its title, type and age; its icon is the file type icon of the file tabs (fileIcons.test.tsx).
    expect(markup).toContain('data-tip="Note 7 · Markdown document · 2 min ago"');
  });

  it('names a More menu link row as a link only for screen readers', () => {
    const links = [frameLink(LINK_KINDS, 'https://example.com/spec', 'Spec')];
    const menu = parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(0), now: 2_000, links }), '.tab-more-button')).querySelector('.tab-menu')!;
    const linkRow = menu.querySelector('[data-action="iframe-open"]')!;

    expect([...linkRow.children].map((cell) => cell.className)).toEqual(['menu-gutter', 'title', 'menu-note']);
    expect(linkRow.getAttribute('aria-label')).toBe('Spec, link');
    expect(linkRow.textContent).toBe('Spec');
  });

  it("list an external artifact as any other, its menu row's tooltip its real path, and fetch it by its name", () => {
    const outside = { ...artifact(9), path: '@3/summary.md', owner: 'external', kind: 'research', title: 'Speech engines', file: 'D:/git/research/topic/summary.md' };
    const markup = html(drawSideSwitch('history', { ...state, artifacts: [outside, ...eight] }, false, { history: true, openArtifactPath: null, fit: room(2), now: 2_000 }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;

    expect(tabPaths(markup)).toEqual(['@3/summary.md']);
    expect(menu.querySelector('[data-path="chat/a7.md"]')!.getAttribute('data-tip')).toBe('chat/a7.md');
    expect(artifactUrl(pageKey('k'), outside.path)).toBe('/v1/conversation/artifact/k/%403/summary.md');
    // In More, its row's tooltip is its real path.
    const hidden = parse(html(drawSideSwitch('history', { ...state, artifacts: [...eight, { ...outside, updatedAt: 0 }] }, false, { history: true, openArtifactPath: null, fit: room(2), now: 2_000 }), '.tab-more-button')).querySelector('.tab-menu')!;

    expect(hidden.querySelector('[data-path="@3/summary.md"]')!.getAttribute('data-tip')).toBe('D:/git/research/topic/summary.md');
  });

  it('leave out the closed artifacts but the open one, and list them among the other artifacts by latest change', () => {
    const closed = new Set(['chat/a7.md', 'chat/a5.md', 'chat/a3.md']);
    const markup = html(drawSideSwitch('artifacts', state, false, { history: true, openArtifactPath: 'chat/a5.md', fit: room(4), now: 2_000, closedArtifactPaths: closed }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;

    // The open one keeps its tab; the tabs stay newest first.
    expect(tabPaths(markup)).toEqual(['chat/a6.md', 'chat/a5.md', 'chat/a4.md']);
    expect([...menu.children].map((row) => (row as HTMLElement).dataset['path'] ?? (row as HTMLElement).dataset['side'] ?? row.className)).toEqual(['console', 'menu-separator', ...eight.map((one) => one.path).reverse()]);
    expect(menu.querySelector('[data-path="chat/a7.md"] .menu-note')!.textContent).toBe('just now');
    // With every tab in the strip, More counts only the closed one, with no separator.
    const all = parse(html(drawSideSwitch('history', { ...state, artifacts: eight.slice(6) }, false, { history: true, openArtifactPath: null, now: 2_000, closedArtifactPaths: closed }), '.tab-more-button'));

    expect([...all.querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'])).toEqual(['chat/a7.md', 'chat/a6.md']);
    expect(all.querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('1 more tab');
  });

  it('order the tabs and More by latest change or announcement, never by an opening, closed and archived artifacts in their places', () => {
    const MIN = 60_000;
    const announced = eight.map((one) => (one.path === 'chat/a3.md' ? { ...one, announcedAt: 1_007 + 15 * MIN } : one));
    const options = { history: true, openArtifactPath: null, now: 1_007 + 21 * MIN, closedArtifactPaths: new Set(['chat/a6.md']), archivedArtifactPaths: new Set(['chat/a0.md', 'chat/a2.md']) };
    const rows = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'] ?? row.dataset['side'] ?? row.className);

    // Unmeasured, every tab shows: the announced a3, then by change.
    expect(tabPaths(html(drawSideSwitch('history', { ...state, artifacts: announced }, false, options)))).toEqual(['chat/a3.md', 'chat/a7.md', 'chat/a5.md', 'chat/a4.md', 'chat/a1.md']);
    const markup = html(drawSideSwitch('history', { ...state, artifacts: announced }, false, { ...options, fit: room(3) }), ['.tab-more-button', '[data-action="archived-artifacts"]']);
    const menu = parse(markup);

    expect(tabPaths(markup)).toEqual(['chat/a3.md', 'chat/a7.md']);
    // The closed a6 lists in its place; the archived ones follow Show more in the same order.
    expect(rows(menu)).toEqual(['console', 'menu-separator', 'chat/a3.md', 'chat/a7.md', 'chat/a6.md', 'chat/a5.md', 'chat/a4.md', 'chat/a1.md', 'menu-separator', 'menu-row archived-toggle', 'chat/a2.md', 'chat/a0.md']);
    // Each row's age is its last change or announcement, so the ages run down the list.
    expect([...menu.querySelectorAll('.tab-menu [data-path] .menu-note')].map((note) => note.textContent)).toEqual(['6 min ago', ...Array<string>(7).fill('21 min ago')]);
    expect(menu.querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('5 more tabs, 2 archived');
  });

  it('list every artifact not archived in More, those with a tab too, the same at any width, the selected one marked', () => {
    const options = { history: true, openArtifactPath: 'chat/a5.md', now: 2_000, closedArtifactPaths: new Set(['chat/a6.md']), archivedArtifactPaths: new Set(['chat/a1.md', 'chat/a0.md']) };
    const menu = (fit: TabFit) => parse(html(drawSideSwitch('artifacts', state, false, { ...options, fit }, false), '.tab-more-button'));
    const rows = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'] ?? row.className);
    const wide = menu(room(8));
    const narrow = menu(room(2));

    // Wide, every artifact tab shows; narrow, beside History, only the selected a5.
    expect(tabPaths(html(drawSideSwitch('artifacts', state, false, { ...options, fit: room(8) }, false)))).toEqual(['chat/a7.md', 'chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a2.md']);
    expect(tabPaths(html(drawSideSwitch('artifacts', state, false, { ...options, fit: room(2) }, false)))).toEqual(['chat/a5.md']);
    expect(rows(wide)).toEqual(['chat/a7.md', 'chat/a6.md', 'chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a2.md', 'menu-separator', 'menu-row archived-toggle']);
    expect(rows(narrow)).toEqual(rows(wide));
    // Only the selected artifact's row is marked; a row with a tab in the strip looks like any other.
    for (const doc of [wide, narrow]) {
      expect([...doc.querySelectorAll<HTMLElement>('.tab-menu .menu-row.selected')].map((row) => row.dataset['path'])).toEqual(['chat/a5.md']);
      expect(doc.querySelector('[data-path="chat/a5.md"].menu-row')!.getAttribute('aria-current')).toBe('true');
      expect(doc.querySelector('[data-path="chat/a7.md"].menu-row')!.hasAttribute('aria-current')).toBe(false);
    }
    // More counts only the rows without a tab in the strip.
    expect(wide.querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('1 more tab, 2 archived');
    expect(narrow.querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('5 more tabs, 2 archived');
    // Focused or hovered, the selected row shows as any row does, so the keyboard's place stays visible.
    expect(css).toContain('.tab-menu .menu-row.selected:not(:focus) { background: var(--vc-selected-background); }');
    expect(css).toContain('@media (hover: hover) { .tab-menu .menu-row.selected:not(:focus):hover { background: var(--vc-menu-selection); } }');
  });

  it(`list above Show more the ${ARCHIVE_KEEP} most recent artifacts and every unread one, those with a tab in the strip too, closed ones in their places`, () => {
    // Twenty artifacts, a19 the newest; a17 and a16 closed, a2 unread; three artifact tabs fit beside History and More.
    const twenty = Array.from({ length: 20 }, (_, index) => artifact(index));
    const unread = new Set(['chat/a2.md']);
    const archived = archivedArtifacts(twenty, unread, null, undefined);
    const markup = html(drawSideSwitch('history', { ...state, artifacts: twenty }, false, { history: true, openArtifactPath: null, fit: room(4), now: 2_000, closedArtifactPaths: new Set(['chat/a17.md', 'chat/a16.md']), unreadArtifactPaths: unread, archivedArtifactPaths: archived }, false), '.tab-more-button');
    const rows = [...parse(markup).querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'] ?? row.className);

    expect(tabPaths(markup)).toEqual(['chat/a19.md', 'chat/a18.md', 'chat/a15.md']);
    expect(rows).toEqual(['chat/a19.md', 'chat/a18.md', 'chat/a17.md', 'chat/a16.md', 'chat/a15.md', 'chat/a14.md', 'chat/a13.md', 'chat/a12.md', 'chat/a11.md', 'chat/a10.md', 'chat/a2.md', 'menu-separator', 'menu-row archived-toggle']);
    expect(parse(markup).querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('8 more tabs, 9 archived');
  });

  it('mark unread rows with the dot after the title, named in the row, and More with the dot while a row without a tab in the strip is unread', () => {
    const unread = new Set(['chat/a7.md', 'chat/a0.md']);
    const markup = html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(2), now: 1_001 + 3 * 60_000, unreadArtifactPaths: unread }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;
    const row = menu.querySelector('[data-path="chat/a0.md"]')!;

    // Both unread rows are marked, a7's though it has its tab; More counts only a0, among the seven other artifacts and Console.
    expect([...menu.querySelectorAll('.unread-dot')].map((dot) => dot.closest<HTMLElement>('.menu-row')!.dataset['path'])).toEqual(['chat/a7.md', 'chat/a0.md']);
    expect([...row.querySelector('.title')!.children].map((cell) => cell.className)).toEqual(['title-text', 'unread-dot']);
    expect(row.getAttribute('aria-label')).toBe('Note 0, unread, Markdown document, 3 min ago');
    expect(menu.querySelector('[data-path="chat/a1.md"]')!.getAttribute('aria-label')).toBe('Note 1, Markdown document, 3 min ago');
    const strip = parse(markup);

    // Right after its chevron, so page.css draws it on the icon's corner, as a tab's; its menu is named by aria-haspopup and its tooltip.
    expect(strip.querySelectorAll('.tab-more-button > .codicon-chevron-down + .unread-dot')).toHaveLength(1);
    expect(strip.querySelector('.tab-more-button')!.textContent).toBe('');
    expect(strip.querySelector('.tab-more-button')!.getAttribute('aria-haspopup')).toBe('menu');
    expect(css).toContain('.tab :is(.codicon, .file-icon) + .unread-dot { flex: none; position: relative; top: -7px; margin: 0 -4px 0 calc(4px - 6px - var(--vc-unread-dot)); box-shadow: 0 0 0 1.5px var(--vc-tab-strip); }');
    expect(strip.querySelector('.tab-more-button')!.getAttribute('aria-label')).toBe('8 more tabs, 1 unread');
    // A hidden unread History marks More too; with nothing unread hidden, no dot.
    const status = parse(html(drawSideSwitch('artifacts', { ...state, state: { id: 's', sessionId: 's', at: 1, headline: 'x', body: null, stale: null, unread: true } }, false, { history: true, openArtifactPath: 'chat/a3.md', fit: { ...room(1), width: 140 }, now: 0 }), '.tab-more-button'));

    expect(status.querySelector('.tab-menu [data-side="history"]')!.getAttribute('aria-label')).toBe('History, unread');
    expect(status.querySelector('.tab-more-button .unread-dot')).not.toBeNull();
    expect(parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(2), now: 0, unreadArtifactPaths: new Set(['chat/a7.md']) }))).querySelector('.tab-more-button .unread-dot')).toBeNull();
  });

  it('leave the archived artifacts out of the strip but the one shown, and list them under a collapsed Archived row after the rest of More', () => {
    const archived = new Set(['chat/a2.md', 'chat/a1.md', 'chat/a0.md']);
    const options = { history: true, openArtifactPath: 'chat/a1.md', now: 2_000, closedArtifactPaths: new Set(['chat/a7.md']), archivedArtifactPaths: archived };
    const collapsed = parse(html(drawSideSwitch('artifacts', state, false, options), '.tab-more-button'));
    const rows = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'] ?? row.dataset['action'] ?? row.className);

    // Unmeasured, every tab but the closed and archived ones shows; a1 is shown, so it keeps its tab.
    expect(tabPaths(html(drawSideSwitch('artifacts', state, false, options)))).toEqual(['chat/a6.md', 'chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a1.md']);
    expect(rows(collapsed)).toEqual(['chat/a7.md', 'chat/a6.md', 'chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a1.md', 'menu-separator', 'archived-artifacts']);
    expect(collapsed.querySelector('[data-action="archived-artifacts"]')!.getAttribute('aria-expanded')).toBe('false');
    expect(collapsed.querySelector('[data-action="archived-artifacts"]')!.getAttribute('aria-label')).toBe('Show more, 2');
    expect(collapsed.querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('1 more tab, 2 archived');
    // With every kept artifact's tab in the strip, More is More alone, its archived rows counted under Show more.
    expect(parse(html(drawSideSwitch('artifacts', state, false, { ...options, closedArtifactPaths: new Set() }))).querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('More');

    // Pressed, it stays in the open menu and shows the archived rows under it.
    const expanded = parse(html(drawSideSwitch('artifacts', state, false, options), ['.tab-more-button', '[data-action="archived-artifacts"]']));

    expect(rows(expanded)).toEqual(['chat/a7.md', 'chat/a6.md', 'chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a1.md', 'menu-separator', 'archived-artifacts', 'chat/a2.md', 'chat/a0.md']);
    expect(expanded.querySelector('[data-action="archived-artifacts"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(expanded.querySelector('[data-action="archived-artifacts"] .title-text')!.textContent).toBe('Show less');
  });

  it('show More while the work item has artifacts, even with every tab in the strip, and no More or artifact tab without artifacts', () => {
    expect(parse(html(drawSideSwitch('history', { ...state, artifacts: eight.slice(0, 2) }, false, { openArtifactPath: null, fit: room(5), now: 0 }))).querySelector('.tab-more-button')!.getAttribute('data-tip')).toBe('More');
    expect(html(drawSideSwitch('history', NOTHING, false, { openArtifactPath: null, fit: room(5), now: 0 }))).not.toContain('tab-more');
    // Unmeasured, every tab shows.
    expect(tabPaths(html(drawSideSwitch('history', state, false, { openArtifactPath: null, now: 0 })))).toHaveLength(8);
    expect(html(drawSideSwitch('history', NOTHING))).not.toContain('artifact-tab');
  });

  it('take room for More beside the artifacts, listing each artifact once, the tab it displaces and a closed one too', () => {
    const exact: TabFit = { width: 300, more: 50, plain: 100, closable: 100, measured: {} };
    const rows = (markup: string) => [...parse(markup).querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'] ?? row.className);
    const two = html(drawSideSwitch('history', { ...state, artifacts: eight.slice(1, 3) }, false, { history: true, openArtifactPath: null, fit: exact, now: 0 }, false), '.tab-more-button');

    expect(tabPaths(two)).toEqual(['chat/a2.md']);
    expect(rows(two)).toEqual(['chat/a2.md', 'chat/a1.md']);
    const closed = html(drawSideSwitch('history', { ...state, artifacts: eight.slice(0, 3) }, false, { history: true, openArtifactPath: null, fit: exact, now: 0, closedArtifactPaths: new Set(['chat/a0.md']) }, false), '.tab-more-button');

    expect(tabPaths(closed)).toEqual(['chat/a2.md']);
    expect(rows(closed)).toEqual(['chat/a2.md', 'chat/a1.md', 'chat/a0.md']);
  });

  it('end the conversation tab strip on a narrower screen the same way', () => {
    const markup = html(drawTabs('artifacts', state, false, { history: true, openArtifactPath: 'chat/a7.md', fit: room(3), now: 0 }));

    expect(paths(markup, 'data-tab')).toEqual(['conversation', 'history']);
    expect(tabPaths(markup)).toEqual(['chat/a7.md']);
    expect(markup).toContain('data-tip="8 more tabs"');
    expect(markup).not.toContain('tab-badge');
  });
});

describe("an artifact view's head", () => {
  const css = stylesheet(PAGE_ASSETS['page.css']!.body);

  it('is one bar for every type: the tab surface, a fixed height, and its tools as 24 px buttons with 14 px icons, a link drawn as a button is', () => {
    expect(css).toContain('.artifact-head { box-sizing: border-box; flex: none; display: flex; align-items: center; gap: 6px; min-height: 35px; padding: 4px 12px; border-bottom: 1px solid var(--vc-border); background: var(--vc-tab-surface, transparent); }');
    expect(css).toContain('.artifact-head .icon { box-sizing: border-box; flex: none; justify-content: center; width: var(--vc-target, 24px); height: var(--vc-target, 24px); padding: 0; text-decoration: none; }');
    expect(css).toContain('.artifact-head .icon > .codicon { font-size: 14px; line-height: 1; }');
    expect(css).toContain('@media (hover: none), (pointer: coarse) { .artifact-head { min-height: 52px; } }');
    // No other rule sizes its button or glyph, as the bars' touch rule did.
    expect(css.match(/\.artifact-head[^{]*\{[^}]*(min-width|min-height|font-size)/g)).toEqual(['.artifact-head { box-sizing: border-box; flex: none; display: flex; align-items: center; gap: 6px; min-height', '.artifact-head .icon > .codicon { font-size', '.artifact-head { min-height']);
  });
});

describe("a bar's dropdowns", () => {
  const css = stylesheet(PAGE_ASSETS['page.css']!.body);

  it('draws every menu button of a bar in one style: 24 px with a mouse, 34 px in a 44 px target on touch, 13 px text and the dropdown border', () => {
    expect(css).toMatch(/\.bar-dropdown \{[^}]*height: 24px;[^}]*border: 1px solid var\(--vc-dropdown-border\); border-radius: 4px;[^}]*font-size: 13px;/);
    expect(css).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{ \.bar-dropdown \{ height: 34px; \}/);
    expect(css).toMatch(/\.bar-dropdown::after \{[^}]*height: 44px;/);
  });
});

describe('the tab strip on a narrow screen', () => {
  const css = stylesheet(PAGE_ASSETS['page.css']!.body);

  it('never wraps, never hides a tab or its label by its width, and shrinks the padding under 480 px', () => {
    // A size container is a stacking context: the strip stands above the pane after it, so the More menu inside it does too.
    expect(css).toMatch(/\.tabs \{ position: relative; z-index: 3; display: flex; flex-wrap: nowrap; container-type: inline-size;/);
    // No container rule hides a tab, its label or a close mark: tabs that do not fit go into More instead.
    expect(css).not.toMatch(/@container[^{]*\{[^@]*\.tab[^{]*\{[^}]*display: (?:none|var)/);
    expect(css).not.toContain('--vc-tab-label-display');
    expect(css).toContain('@container (max-width: 480px) { .tab { --vc-tab-pad: 9px; } }');
  });

  it('keeps the Changes bar on one row, a failed read\'s note wrapping under it, and gives a narrow touch bar\'s range menu its width', () => {
    const changes = stylesheet(PAGE_ASSETS['page.css']!.body);

    expect(changes).toMatch(/\.changes-bar \{[^}]*display: flex; flex-wrap: nowrap;/);
    expect(changes).toContain('.changes-bar:has(> .changes-note.error) { flex-wrap: wrap; }');
    // The failure's cause takes a line of its own, wrapping, rather than shrinking beside the controls.
    expect(changes).toMatch(/\.changes-note\.error \{ order: 1; flex-basis: 100%;[^}]*white-space: normal; \}/);
    expect(changes).toContain('@media (hover: none), (pointer: coarse) { @container (max-width: 479px) { .changes-range-anchor { position: static; } .range-menu { left: 4px; width: calc(100% - 8px); } .range-menu .menu-option { min-height: 44px; } } }');
    // No width hides a control of the bar: the diffs' toggles are in View options at every width.
    expect(changes).not.toContain('.changes-bar > button[data-action="changes-wrap"]');
  });

  it('keeps the strip background on a focused, pressed or open maximize and More button, filling only an inset round its icon', () => {
    expect(css).toContain('.tab:is(.tab-more-button, .panel-max), .tab:is(.tab-more-button, .panel-max):is(:focus, :active) { background: transparent; }');
    expect(css).toContain('@media (hover: hover) { .tab:is(.tab-more-button, .panel-max):hover { background: transparent; } }');
    expect(css).toContain('@media (hover: hover) { .tab:is(.tab-more-button, .panel-max):hover::before { background: var(--vc-toolbar-hover); } }');
    expect(css).toContain('.tab:is(.tab-more-button, .panel-max):is(:active, [aria-expanded="true"])::before { background: var(--vc-toolbar-hover); }');
    // The keyboard's focus shows as the outline every tab has.
    expect(css).toContain('.tab:focus-visible { outline: 1px solid var(--vc-focus);');
  });

  it('lines up More menu ages in a column and has no kind column', () => {
    expect(css).toContain('.tab-menu { display: grid; grid-template-columns: auto minmax(0, 1fr) auto;');
    expect(css).toContain('.tab-menu .menu-row { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid;');
    expect(css).not.toContain('menu-kind');
  });

  it('names More and the Changes tab with their counts, and dots the Changes tab while a file is not viewed', () => {
    const state = { ...NOTHING, artifacts: eight };

    expect(html(drawTabs('conversation', state, false, { history: true, openArtifactPath: null, fit: room(3), now: 0 }))).toContain('aria-label="8 more tabs"');
    expect(html(drawTabs('conversation', state, false, { history: true, openArtifactPath: null, fit: room(3), now: 0 }))).not.toContain('unread-dot');
    expect(html(changesTab(newChanges(), false, () => {}))).toContain('aria-label="Changes"');
    const list = (total: number, ...viewed: boolean[]) => ({ ...newChanges(), list: { total, rows: viewed.map((one) => ({ viewed: one })) } as never });

    expect(html(changesTab(list(3, true, false, false), true, () => {}))).toContain('aria-label="Changes, 1 of 3 files viewed"');
    expect(html(changesTab(newChanges(), false, () => {}))).not.toContain('unread-dot');
    expect(html(changesTab(list(3, true, false, false), true, () => {}))).toContain('<span class="codicon codicon-diff-multiple" aria-hidden="true"></span><span class="unread-dot" aria-hidden="true"></span><span class="tab-label">Changes</span>');
    // With every file viewed, or none changed, no dot.
    expect(html(changesTab(list(2, true, true), true, () => {}))).not.toContain('unread-dot');
    expect(html(changesTab(list(0), true, () => {}))).not.toContain('unread-dot');
    // A list cut short: the rows left out are not known, so only its own rows decide, and its counts say they are the first.
    expect(html(changesTab(list(3, true, true), true, () => {}))).not.toContain('unread-dot');
    expect(html(changesTab(list(3, true, true), true, () => {}))).toContain('aria-label="Changes, 2 of the first 2 of 3 files viewed"');
    expect(html(changesTab(list(3, true, false), true, () => {}))).toContain('unread-dot');
    // Changes held in More marks More, and its row, while a file is not viewed.
    const held = (changes: ReturnType<typeof list>): HTMLElement => Object.assign(document.createElement('div'), { innerHTML: html(drawTabs('conversation', state, false, { history: true, openArtifactPath: null, fit: { ...room(1), width: 140 }, now: 0, changes }), '.tab-more-button') });
    const unviewed = held(list(2, true, false));

    expect(unviewed.querySelector('.tab-menu [data-action="diff-tab"] .title > .unread-dot')).not.toBeNull();
    expect(unviewed.querySelector('.tab-more-button > .codicon + .unread-dot')).not.toBeNull();
    expect(unviewed.querySelector('.tab-more-button')!.getAttribute('aria-label')).toMatch(/, 1 unread$/);
    expect(held(list(2, true, true)).querySelector('.tab-more-button .unread-dot')).toBeNull();
    expect(css).not.toContain('.tab.changes-tab {');
  });
});

describe('the Changes tab on a narrow pane', () => {
  it('shows only the viewed box in a pane under 600 px', () => {
    const changesCss = stylesheet(PAGE_ASSETS['page.css']!.body);

    expect(changesCss).toContain('container-type: inline-size;');
    expect(changesCss).toContain('@container (max-width: 599px) { .diff-viewed-label { display: none; } }');
    expect(changesCss).toMatch(/\n\.diff-viewed \{[^}]*min-width: var\(--vc-target, auto\); min-height: var\(--vc-target, auto\); \}/);
  });
});
