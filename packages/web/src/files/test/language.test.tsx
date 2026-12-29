import type { ComponentChild } from 'preact';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { expect, it } from 'vitest';
import { ChangesTreeHandlersContext, ChangesTreeView } from '../../changes/changesTree.js';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { renderMarkdown } from '../../markdown/markdown.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { markdownHandlers } from '../../test/pageFixtures.js';
import { FileBody, FileHead } from '../fileView.js';
import { FILE_RENDERERS } from '../fileRenderers.js';
import type { ViewKind } from '../fileRenderers.js';
import { localNote } from '../localFiles.js';
import { fileAt, fileNote, newChoices } from '../repositoryModel.js';
import { DiffButton, FileToggle, OpenTabButton, RepositoryFileHead } from '../repositoryFileView.js';
import { ExplorerHandlersContext, RepositoryTree, TreeHandlersContext } from '../repositoryTree.js';
import { WorktreeChip, WorktreeChoiceContext } from '../worktreeRow.js';

/** Data, which no language file holds: digits, so that a word outside the brackets is a text. */
const D = '7';
const [BASE, HEAD, UP] = ['0', '1', '2'].map((digit) => digit.repeat(40)) as [string, string, string];
/** The glyphs of the search options, which are not words. */
const GLYPHS = '[data-action="tree-option"] [aria-hidden]';
const nothing = (): void => {};
const row = { path: D, status: 'M', stages: [], additions: 1, deletions: 1, binary: false, hash: D, viewed: false };
const commit = (sha: string, merge = false) => ({ sha, parent: BASE, subject: D, authored: 1, committed: 2, merge });
const list = { base: BASE, head: HEAD, from: 'base', to: 'worktree', start: BASE, upstream: null, commits: [commit(HEAD, true)], rows: [row] };
const link = (of: object) => ({ name: D, relation: 'below', labels: [], tip: null, forkPoint: BASE, behind: 2, upstreamMissing: true, branchDeleted: true, notInClone: false, localDiffers: true, commitIds: [BASE], more: true, actions: { expand: true, diffSince: true }, pr: { number: 7, state: 'queued', url: '' }, ...of });
const stack = (state: string, of: object = {}) => ({ repo: D, root: D, branch: null, head: HEAD, commitIds: [HEAD, UP], infos: [], more: true, incomplete: true, notice: null, links: [link({}), link({ relation: 'above', lacks: 1, notInClone: true })], main: { ref: '7/7', source: 'default', repository: '7/7', behind: 3, fetchedAt: null }, refs: { remote: [], local: [] }, upstream: { ref: '7/7', state, ahead: 1, behind: 2, unpushed: [HEAD], fetchedAt: 1 }, ...of });
const open = new Set(['files', 'commits', 'branch', 'repos', 'push:out', 'push:in', `link:${D}`, `commit:${HEAD}`, 'dir:8']);
const state = (of: object) => ({ ...newChoices(), open, peeks: new Map([[HEAD, 'loading']]), stack: null, stackError: null, uncommitted: null, tree: null, search: null, searchError: null, ignored: new Map(), query: '', ...of }) as never;
const changes = (of: object) => <ChangesTreeView state={state(of)} list={list as never} shown={{ from: 'base', to: 'worktree' }} now={10 ** 9} pinned canPin />;
const files = (of: object) => <RepositoryTree state={state(of)} pinned={false} canPin mode="files" loading={false} changes={() => null} />;
const found = (of: object) => files({ query: D, text: true, ...of });
const choice = { rows: [{ path: '1', name: D, branch: null, head: null, upstream: null, ahead: null, behind: null, fresh: true, session: true, changed: null }, { path: '2', name: D, branch: D, head: HEAD, upstream: D, ahead: 1, behind: 2, fresh: true, session: false, changed: 3 }, { path: '3', name: D, branch: D, head: HEAD, upstream: null, ahead: null, behind: null, fresh: false, session: false, child: D, changed: null }], selected: '1', choose: nothing, machine: { name: D, icon: 'laptop' } };
const head = { path: D, side: 'disk', range: { from: 'base', to: 'worktree' }, line: 1, source: true, entry: { state: 'ok', version: D, data: { kind: 'markdown', path: D, contents: D } } };
const texts = (lines: ReadonlyArray<string | null>) => lines.map((line) => <p>{line}</p>);

it.each<[string, () => ComponentChild[]]>([
  ['the tree of changes', () => [changes({}), changes({ stack: stack('tracked'), uncommitted: list }), changes({ stack: stack('untracked', { links: [] }) }), changes({ stack: stack('none', { commitIds: [] }) }), changes({ stack: stack('base') }), changes({ stack: stack('gone', { commitIds: [] }), uncommitted: { ...list, rows: [] } })]],
  ['the tree of files', () => [files({}), files({ tree: { paths: ['8/9'], more: true }, ignored: new Map<string, unknown>([['', 'loading'], ['8', []]]), stack: stack('none', { branch: D }) }), files({ tree: { paths: [], more: false }, query: '9' }), found({ search: 'running' }), found({ search: { files: [], more: false } }), found({ search: { files: [{ path: D, matches: [] }], more: true } })]],
  ['a file', () => [
    ...(Object.keys(FILE_RENDERERS) as ViewKind[]).flatMap((kind) => [undefined, null].map((markup) => <FileBody kind={kind} name={D} html={markup} rawUrl="#" />)),
    ...[true, false].map((on) => <FileHead {...({ kind: null, title: D, path: D, line: 1, at: fileAt({ ...list, to: 'upstream' } as never, 'disk'), quote: { action: D }, source: { on, action: D }, wrap: { on, action: D }, open: on ? 'window' : { href: '#' } } as never as Parameters<typeof FileHead>[0])} />),
    <RepositoryFileHead {...({ file: head, list, rootPath: '', quoteSelected: false, menu: [], wrapped: true, place: {}, handlers: {} } as never as Parameters<typeof RepositoryFileHead>[0])} />,
    <DiffButton onDiff={nothing} />, <FileToggle onDiff={nothing} />, <OpenTabButton onOpen={nothing} />,
    ...[true, false].map((canPin) => <WorktreeChip choice={choice as never} folder="1" canPin={canPin} pressed={false} onClick={nothing} />), <WorktreeChip choice={null} folder="" canPin pressed={false} onClick={nothing} />,
    ...texts([...[{ state: 'loading' }, { state: 'ok', data: { kind: 'binary', binary: true } }, { state: 'ok', data: { kind: 'text', tooLarge: true } }].flatMap((entry) => [localNote(entry as never), fileNote(entry as never)]), ...['HEAD', HEAD, 'base'].map((to) => fileAt({ ...list, to } as never, 'disk'))]),
  ]],
])('takes all text of %s from the language files', (_name, drawn) => {
  showPseudo();

  const root = document.createElement('div');

  document.body.replaceChildren(root);
  act(() =>
    render(
      <WorktreeChoiceContext.Provider value={choice as never}>
        <ExplorerHandlersContext.Provider value={{} as never}>
          <ChangesTreeHandlersContext.Provider value={{} as never}>
            <TreeHandlersContext.Provider value={{} as never}>
              <MarkdownLinksContext.Provider value={markdownHandlers()}>{drawn().map((one, at) => <div key={at}>{one}</div>)}</MarkdownLinksContext.Provider>
            </TreeHandlersContext.Provider>
          </ChangesTreeHandlersContext.Provider>
        </ExplorerHandlersContext.Provider>
      </WorktreeChoiceContext.Provider>,
      root,
    ),
  );
  expect(untranslated(root, GLYPHS)).toEqual([]);
  for (let at = 0; at < root.querySelectorAll('button[aria-haspopup]').length; at++) {
    act(() => root.querySelectorAll<HTMLElement>('button[aria-haspopup]')[at]!.click());
    expect(untranslated(root, GLYPHS)).toEqual([]);
  }
  expect(document.body.textContent).not.toMatch(/\b(?:changes|files|common|worktrees)\.\w+\./);
});

it('takes the texts Markdown adds from the language files', () => {
  showPseudo();

  const root = document.createElement('div');

  root.innerHTML = String(renderMarkdown('```\n7\n```\n\n> [!NOTE]\n> 7\n\n> [!CAUTION]\n> 7\n\n7[^1]\n\n![7](https://example.com/7.png)\n\n[^1]: 7'));
  expect(root.textContent).toContain('[');
  expect(untranslated(root, GLYPHS)).toEqual([]);
});
