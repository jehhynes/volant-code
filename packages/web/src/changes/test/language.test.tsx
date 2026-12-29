import type { ComponentChild } from 'preact';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { expect, it } from 'vitest';
import type { ChangesList, IntentsView } from '@volant/shared/routes/changeRoutes';
import { newChoices, OUTGOING, UNCOMMITTED } from '../../files/repositoryModel.js';
import { TreeHandlersContext } from '../../files/repositoryTree.js';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { ChangesBar, ChangesBarHandlersContext, changesTab, Chevron, DiffTools, emptyNote, newChanges, rowTitle } from '../changes.js';
import type { ChangesView } from '../changes.js';
import { diffNote } from '../diffScheduler.js';
import { IntentOutline } from '../intents.js';
import { rangeTitle } from '../rangeModel.js';

/** Data, which no language file holds: digits, so that a word outside the brackets is a text. */
const D = '7';
const BASE = '0'.repeat(40);
const HEAD = '1'.repeat(40);
const commits = [{ sha: HEAD, parent: BASE, subject: D, authored: 1, committed: 2 }];
const row = { path: D, status: 'M' as const, stages: ['committed', 'staged', 'working', 'untracked'] as const, additions: 1, deletions: 1, binary: false, hash: D, viewed: false };
const list: ChangesList = { scopeGen: 1, base: BASE, head: HEAD, from: 'base', to: 'worktree', start: BASE, baseRef: { ref: '7/7', source: 'default', repository: null }, upstream: null, commits, commitsMore: true, rows: [row, { ...row, binary: true, viewed: true }], stages: { committed: 1, staged: 0, working: 0, untracked: 0 }, shown: 1, total: 9, grouped: { intents: 2, high: 1 } };
const stack = (state: 'none' | 'tracked') => ({ main: { ref: '7/7', source: 'default', repository: '7/7' }, links: [], refs: { remote: ['7/7'], local: ['8'] }, upstream: { ref: '7/7', state, ahead: 1, behind: 2 } });
const view = (of: Partial<ChangesView>): ChangesView => ({ ...newChanges(), list, ...of });
const bar = (changes: ChangesView, tree: object = {}) => <ChangesBar changes={changes} wrapped={false} tree={{ chip: null, fileOpen: false, compare: null, layout: 'auto', stack: stack('none'), uncommitted: list, intents: { groupBy: 'intent', ready: true, running: false }, ...tree } as never} />;
const intent = (id: number, risk: string) => ({ id, title: D, summary: '', risk, blocks: 1, parts: [{ path: D, at: 1, of: 2 }] });
const outline = (of: Partial<IntentsView> | null, error: string | null = null) => <IntentOutline intents={{ get: () => ({ view: of === null ? null : { blocks: 2, grouping: null, running: null, error: null, ...of }, error }), subscribe: () => () => {} } as never} state={{ ...newChoices(), open: new Set(['intent:1']) } as never} close={() => {}} />;
const texts = (lines: ReadonlyArray<string | null>) => lines.map((line) => <p>{line}</p>);

it.each<[string, () => ComponentChild[]]>([
  ['the tab and the bar with its menus', () => [changesTab(view({}), true, () => {}), changesTab(view({ range: UNCOMMITTED }), false, () => {}), bar(view({})), bar(view({ list: null })), bar(view({ range: OUTGOING, hideViewed: true, movesLarge: true }), { stack: stack('tracked') }), bar(view({ range: { from: BASE, to: HEAD }, compare: { point: HEAD, query: '' } }), { compare: { label: D, points: [{ point: D, kind: 'commit', label: D, sub: D, valid: false }] } }), bar(view({ error: D })), bar(view({}), { fileOpen: true })]],
  ['a file and its notes', () => [<Chevron path={D} collapsed onClick={() => {}} />, <DiffTools row={row} quote disk handlers={{} as never} />, ...texts([rowTitle(row), ...[undefined, { binary: true }, { same: true }, { tooLarge: 'patch' }].map((data) => diffNote(data === undefined ? undefined : ({ state: 'ok', data } as never))), ...[list, { ...list, base: null }, { ...list, from: 'HEAD' }, { ...list, from: BASE, to: HEAD }].map((one) => emptyNote(one as never))])]],
  ['the ranges', () => texts([UNCOMMITTED, OUTGOING, { from: 'base', to: 'worktree' }, { from: BASE, to: HEAD }, { from: 'HEAD', to: 'worktree' }, { from: 'upstream', to: HEAD }].flatMap((range) => [null, stack('none'), stack('tracked')].map((one) => rangeTitle(range, commits, BASE, one as never))))],
  ['the intents', () => [outline(null), outline({}), outline({ running: { model: '', since: 0 } }), outline({ error: D }), outline({ grouping: { at: 1, model: '', notGrouped: 1, intents: [intent(1, 'high'), intent(2, 'medium')] } } as never), outline({ grouping: { at: 1, model: D, notGrouped: 0, intents: [intent(1, 'low')] } } as never)]],
])('takes all text of %s from the language files', (_name, drawn) => {
  showPseudo();

  const root = document.createElement('div');

  document.body.replaceChildren(root);
  act(() => render(<ChangesBarHandlersContext.Provider value={{} as never}><TreeHandlersContext.Provider value={{} as never}>{drawn().map((one, at) => <div key={at}>{one}</div>)}</TreeHandlersContext.Provider></ChangesBarHandlersContext.Provider>, root));
  expect(untranslated(document.body, 'strong')).toEqual([]);
  // Each menu alone, since opening one closes another.
  for (let at = 0; at < root.querySelectorAll('button[aria-haspopup]').length; at++) {
    act(() => root.querySelectorAll<HTMLElement>('button[aria-haspopup]')[at]!.click());
    expect(untranslated(document.body, 'strong')).toEqual([]);
  }
  expect(document.body.textContent).not.toMatch(/\b(?:changes|common)\.\w+\./);
});
