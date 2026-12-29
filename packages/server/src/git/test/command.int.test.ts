import { t } from '@volant/shared/language/serverTexts';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnExec } from '@volant/core/exec';
import { GIT_MISSING, gitProblem, gitRefusal, nodeGit } from '../command.js';
import { readChanges } from '../../changes/changes.js';
import { Repositories } from '../repositories.js';
import { isolateGit, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

describe('nodeGit', () => {
  it('stops git at its deadline and answers at once', gitTimeout, async () => {
    const started = Date.now();
    // A shell alias that outlives the deadline.
    const result = await nodeGit(['-c', 'alias.wait=!sleep 5', 'wait'], tmpdir(), { timeoutMs: 300 });

    expect(result).toEqual({ code: null, stdout: Buffer.alloc(0), stderr: 'git timed out after 300 ms.', tooLarge: false });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('stops git once its output passes maxBytes and keeps the first maxBytes', gitTimeout, async () => {
    const whole = await nodeGit(['--version'], tmpdir());

    expect(whole).toMatchObject({ code: 0, tooLarge: false });
    expect(whole.stdout.toString('utf8')).toMatch(/^git version /);

    const cut = await nodeGit(['--version'], tmpdir(), { maxBytes: 5 });

    expect(cut).toEqual({ code: null, stdout: Buffer.from('git v'), stderr: 'git\'s output is larger than 5 bytes.', tooLarge: true });
  });

  it("answers git's own failure with its exit code and message", gitTimeout, async () => {
    const result = await nodeGit(['rev-parse', '--git-dir'], tmpdir());

    expect(result.code).toBe(128);
    expect(result.stderr).toMatch(/not a git repository/);
  });

  it('says git is missing, in Worktrees and Changes too, but not for a missing folder', gitTimeout, async () => {
    const path = process.env['PATH'];
    const folder = mkdtempSync(join(tmpdir(), 'vc-nogit-'));

    process.env['PATH'] = folder;
    try {
      expect(await nodeGit(['--version'], folder)).toMatchObject({ code: null, stderr: GIT_MISSING });
      expect(await new Repositories({ repos: () => [{ name: 'one', folder }], now: () => 0 }).list()).toEqual({ repos: [], errors: [{ root: folder, error: t('git.missing.error') }] });
      expect(await readChanges(folder)).toEqual({ error: t('git.missing.error') });
      expect((await nodeGit(['--version'], join(folder, 'gone'))).stderr).not.toBe(GIT_MISSING);
    } finally {
      process.env['PATH'] = path;
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')("tells macOS's placeholder for git from git", gitTimeout, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'vc-stub-'));
    const file = join(folder, 'git');

    try {
      writeFileSync(file, '#!/bin/sh\necho "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1\n');
      chmodSync(file, 0o755);
      expect(await gitProblem(spawnExec, { file, args: [], program: file })).toBe(t('git.stub.error'));
      writeFileSync(file, '#!/bin/sh\necho broken >&2\nexit 1\n');
      expect(await gitProblem(spawnExec, { file, args: [], program: file })).toBe(`${file} --version failed: broken`);
      writeFileSync(file, '#!/bin/sh\necho git version 2.50.0\n');
      expect(await gitProblem(spawnExec, { file, args: [], program: file })).toBeNull();
      expect(gitRefusal({ stderr: "fatal: '/code/xcrun: tools' is not a repository" }, 'other')).toBe('other');
      expect(gitRefusal({ stderr: 'fatal: not a git repository' }, 'other')).toBe('other');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
