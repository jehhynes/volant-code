import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../command.js';
import { ALLOWED_MS, Repositories } from '../repositories.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };
const slashes = (path: string) => realpathSync(path).replaceAll('\\', '/');

describe('Repositories', () => {
  it("lists Settings' repositories in order, each once, its main worktree first, then its others by name, leaving out a pruned one and a missing folder", gitTimeout, async () => {
    const app = makeRepo({ 'a.txt': 'a\n' });
    const docs = makeRepo({ 'd.md': 'd\n' });
    const root = slashes(app.root);
    const head = app.git('rev-parse', 'HEAD').trim();

    app.git('worktree', 'add', '-q', '-b', 'zeta', `${root}-zeta`);
    app.git('worktree', 'add', '-q', '-b', 'alpha', `${root}-alpha`);
    app.git('worktree', 'add', '-q', '--detach', `${root}-gone`);
    rmSync(`${root}-gone`, { recursive: true, force: true });

    const repos = new Repositories({
      // The app's worktree in Settings too names the same repository, which lists once, by its first entry.
      repos: () => [
        { name: 'acme/app', folder: app.root },
        { name: 'acme/docs', folder: docs.root },
        { name: 'acme/app-alpha', folder: `${root}-alpha` },
        { name: 'acme/missing', folder: join(app.root, 'missing') },
      ],
      git: nodeGit,
      now: () => 0,
    });

    expect(await repos.list()).toEqual({
      repos: [
        {
          name: 'acme/app',
          root,
          worktrees: [
            { path: root, branch: 'work', head, locked: false, main: true },
            { path: `${root}-alpha`, branch: 'alpha', head, locked: false, main: false },
            { path: `${root}-zeta`, branch: 'zeta', head, locked: false, main: false },
          ],
        },
        { name: 'acme/docs', root: slashes(docs.root), worktrees: [expect.objectContaining({ path: slashes(docs.root), main: true })] },
      ],
      errors: [],
    });
    expect(await repos.repoName(`${root}-zeta`)).toBe(root.split('/').at(-1));
  });

  it('finds the entry of a linked worktree by its repository, and its base only where the entry names one', gitTimeout, async () => {
    const app = makeRepo({ 'a.txt': 'a\n' });
    const docs = makeRepo({ 'd.md': 'd\n' });
    const other = makeRepo({ 'o.md': 'o\n' });

    app.git('worktree', 'add', '-q', '-b', 'side', `${slashes(app.root)}-side`);

    const entries = [
      { name: 'acme/app', folder: app.root, commandFolder: '/commands' },
      { name: 'acme/docs', folder: docs.root, base: 'origin/main' },
    ];
    const repos = new Repositories({ repos: () => entries, git: nodeGit, now: () => 0 });

    expect(await repos.repoEntry(`${slashes(app.root)}-side`)).toBe(entries[0]);
    expect(await repos.repoEntry(other.root)).toBeNull();
    expect([await repos.repoBase(app.root), await repos.repoBase(docs.root)]).toEqual([null, 'origin/main']);
  });

  it('answers whether a folder is one of their worktrees from a listing under 30 s old, lists again on a miss, and forgets the listing when Settings change its repositories', gitTimeout, async () => {
    const app = makeRepo({ 'a.txt': 'a\n' });
    const root = slashes(app.root);
    let now = 0;
    let listed = [{ name: 'acme/app', folder: app.root }];
    const repos = new Repositories({ repos: () => listed, git: nodeGit, now: () => now });

    expect(await repos.resolve(root.toUpperCase())).toBe(process.platform === 'win32' ? root : null);
    expect(await repos.resolve(root)).toBe(root);
    expect(await repos.resolve(`${root}-new`)).toBeNull();

    // A worktree made since the listing is found by the listing its miss starts.
    app.git('worktree', 'add', '-q', '-b', 'new', `${root}-new`);
    expect(repos.allowed(`${root}-new`)).toBeNull();
    expect(await repos.resolve(`${root}-new`)).toBe(`${root}-new`);

    now += ALLOWED_MS;
    expect(repos.allowed(root)).toBeNull();
    expect(repos.listed(root)).toBe(root);

    // A reload of Settings that keeps the repositories, as of another setting, keeps the listing.
    listed = [{ name: 'acme/app', folder: app.root }];
    repos.invalidate();
    expect(repos.listed(root)).toBe(root);

    // Settings without the repository take its worktrees out of the bound at once.
    listed = [];
    repos.invalidate();
    expect(repos.listed(root)).toBeNull();
    expect(await repos.resolve(root)).toBeNull();
  });

  it('answers the listing of the Settings in force once git has read, never one a change of Settings replaced meanwhile', gitTimeout, async () => {
    const app = makeRepo({ 'a.txt': 'a\n' });
    let listed = [{ name: 'acme/app', folder: app.root }];
    let changed = false;
    const repos: Repositories = new Repositories({
      repos: () => listed,
      git: (args, cwd, options) => {
        // Settings drop the repository while git lists it.
        if (!changed) {
          changed = true;
          listed = [];
          repos.invalidate();
        }

        return nodeGit(args, cwd, options);
      },
      now: () => 0,
    });

    expect(await repos.list()).toEqual({ repos: [], errors: [] });
    expect(repos.listed(slashes(app.root))).toBeNull();
  });

  it('says why a folder in Settings that is no repository could not be listed', gitTimeout, async () => {
    const plain = mkdtempSync(join(tmpdir(), 'vc-plain-'));
    const repos = new Repositories({ repos: () => [{ name: 'plain', folder: plain }], git: nodeGit, now: () => 0 });

    try {
      expect(await repos.list()).toEqual({ repos: [], errors: [{ root: plain, error: `${plain} is not a git repository.` }] });
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
