// The worktrees the Changes and Files tabs choose among for a work item whose session runs in a main checkout and links worktrees it made in
// another repository, as a support ticket's session does: read through a real PageScopes and real git repositories.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import { CHANGES, STACK, TREE } from '@volant/shared/routes/changeRoutes';
import { PageScopes } from '../pageScopes.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';
import { keyedChanges, keyedStack, keyedTree } from '../../changes/test/keyed.js';
import { declared } from '../../routes/test/declared.js';
import { snapshot } from '../../test/viewFixtures.js';
import type { ChangesView } from '../../changes/changes.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 30_000 : 10_000) };

describe('a support ticket whose session runs in a main checkout and links worktrees', gitTimeout, () => {
  /** The session's main checkout, with a case note changed, and two worktrees of another repository, each with its own change. */
  function setup() {
    const checkout = makeRepo({ 'case.md': 'case\n' });
    const other = makeRepo({ 'app.ts': 'one\n' });
    const outside = mkdtempSync(join(tmpdir(), 'vc-linked-'));
    const fix = join(outside, 'case-fix').replaceAll('\\', '/');
    const docs = join(outside, 'case-docs').replaceAll('\\', '/');
    const linked: string[] = [];

    checkout.write('case.md', 'case\nnotes\n');
    other.git('worktree', 'add', '-q', '-b', 'case-fix', fix);
    other.git('worktree', 'add', '-q', '-b', 'case-docs', docs);
    writeFileSync(join(fix, 'app.ts'), 'one\ntwo\n');
    writeFileSync(join(docs, 'notes.md'), 'docs\n');

    const scopes = new PageScopes({
      store: {
        workItem: (id) => (id === 4 ? { id, ticketId: 4, status: 'running' } : null),
        ticket: () => ({ title: 'Case', repoRoot: '' }),
        sessionsFor: () => [{ id: 's1', cwd: checkout.root }],
        // The newest report first, as the store lists them.
        worktreesFor: () => [...linked].reverse().map((path) => ({ path })),
        worktreePick: () => null,
      },
      newKey: () => 'p1',
    });
    const pages = { isPage: (key: string) => scopes.isPage(key), scope: (key: string) => scopes.scope(key) };
    const changes = keyedChanges(pages);
    const rows = async (wt: string) => ((await changes.changes('p1', null, null, wt)).body as ChangesView).rows.map((row) => row.path);

    scopes.update(snapshot([]));
    scopes.openPage();
    scopes.select('p1', 4);

    return { checkout, fix, docs, linked, outside, scopes, pages, changes, rows };
  }

  it('lists the session folder until a worktree is linked, then each report newest first before it, and reads the one a read names', async () => {
    const { checkout, fix, docs, linked, outside, scopes, pages, rows } = setup();

    try {
      const before = scopes.scope('p1')!;

      expect(before).toMatchObject({ worktrees: [checkout.root], sessionFolder: checkout.root });
      expect(await rows(checkout.root)).toEqual(['case.md']);

      // The session reports two worktrees: the page is told, and its tabs may read either, without a new scope generation.
      linked.push(fix, docs);
      expect(scopes.update(snapshot([]))).toEqual(['p1']);
      expect(scopes.scope('p1')).toMatchObject({ worktrees: [docs, fix, checkout.root], sessionFolder: checkout.root, scopeGen: before.scopeGen });
      expect(await rows(fix)).toEqual(['app.ts']);
      expect(await rows(docs)).toEqual(['notes.md']);
      expect(await rows(checkout.root)).toEqual(['case.md']);
      // A path spelled as git prints it, in another case on Windows, names the same worktree.
      expect(await rows(process.platform === 'win32' ? fix.toUpperCase().replaceAll('/', '\\') : fix)).toEqual(['app.ts']);
      expect(declared(TREE, await keyedTree(pages).tree('p1', null, fix)).body).toMatchObject({ paths: ['app.ts'] });
      expect(declared(STACK, await keyedStack(pages).stack('p1', null, docs)).body).toMatchObject({ root: expect.stringMatching(/case-docs$/), branch: 'case-docs' });
      // An unchanged list tells the page nothing.
      expect(scopes.update(snapshot([]))).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('leaves out a worktree whose folder is gone, refusing a read of it, and lists it again when it comes back', async () => {
    const { checkout, fix, docs, linked, outside, scopes, changes, rows } = setup();

    try {
      linked.push(fix, docs);
      scopes.update(snapshot([]));
      expect(await rows(docs)).toEqual(['notes.md']);

      rmSync(docs, { recursive: true, force: true, maxRetries: 5 });

      expect(scopes.scope('p1')).toMatchObject({ worktrees: [fix, checkout.root] });
      expect(declared(CHANGES, await changes.changes('p1', null, null, docs))).toEqual({ status: 409, body: { error: "That worktree is no longer one of this work item's worktrees.", code: 'worktree-gone' } });
      // A folder that never was one of its worktrees is refused alike.
      expect(await changes.changes('p1', null, null, outside)).toMatchObject({ status: 409, body: { code: 'worktree-gone' } });
      expect(await rows(fix)).toEqual(['app.ts']);

      // A folder left behind with no .git is still gone; once it is a worktree again, it is listed in its place.
      mkdirSync(join(docs, 'node_modules'), { recursive: true });
      expect(scopes.scope('p1')).toMatchObject({ worktrees: [fix, checkout.root] });
      writeFileSync(join(docs, '.git'), 'gitdir: elsewhere\n');
      expect(scopes.scope('p1')).toMatchObject({ worktrees: [docs, fix, checkout.root] });
    } finally {
      rmSync(outside, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
