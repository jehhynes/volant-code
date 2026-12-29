import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../../git/command.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { repoBaseIssues, repoBranches } from '../repoBases.js';
import { addOrigin, isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

describe("Settings › Repositories' Base", gitTimeout, () => {
  it("warns of a base the main checkout lacks or that shares no history, naming the base used meanwhile, and of none it has", async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });

    addOrigin(repo);
    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    repo.git('update-ref', 'refs/remotes/upstream/orphan', repo.git('commit-tree', '-m', 'orphan', '4b825dc642cb6eb9a060e54bf8d69288fbee4904').trim());

    const value = (bases: Array<string | undefined>) => ({ projects: { p: { name: 'P' } }, repos: bases.map((base, index) => ({ name: `r${index}`, folder: repo.root, projectKey: 'p', ...(base === undefined ? {} : { base }) })) });

    // One folder listed thrice would be refused as a repeat, so each check names one entry.
    expect(await repoBaseIssues(value(['origin/develop']), BUILT_IN_HARNESSES, nodeGit)).toEqual([]);
    expect(await repoBaseIssues(value([undefined]), BUILT_IN_HARNESSES, nodeGit)).toEqual([]);
    expect(await repoBaseIssues(value(['upstream/release']), BUILT_IN_HARNESSES, nodeGit)).toEqual([
      { path: 'repos[0].base', message: 'upstream/release is not in this clone yet. Until a fetch brings the branch, changes will be compared against origin/main.', scope: 'warning' },
    ]);
    expect(await repoBaseIssues(value(['upstream/orphan']), BUILT_IN_HARNESSES, nodeGit)).toEqual([
      { path: 'repos[0].base', message: `upstream/orphan shares no history with ${repo.root}: changes will be compared against origin/main.`, scope: 'warning' },
    ]);
  });

  it("suggests each repository's remote branches, without a remote's HEAD", async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });

    addOrigin(repo);
    repo.git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

    expect(await repoBranches([{ folder: repo.root }], nodeGit)).toEqual({ [repo.root]: ['origin/develop', 'origin/main'] });
  });
});
