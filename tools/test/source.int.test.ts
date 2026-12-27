import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildWithSource, readSource } from '../source.mjs';

let root: string;
let checkout: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Alex', '-c', 'user.email=alex@example.com', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2026-03-04T12:00:00Z' } }).trim();
/** The source with its checkout as this system writes it. */
const read = (dir: string) => {
  const source = readSource(dir);

  return source === null ? null : { ...source, checkout: resolve(source.checkout) };
};

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'volant-source-')));
  checkout = join(root, 'code');
  mkdirSync(checkout);
  git(checkout, 'init', '-q', '-b', 'main');
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'one');
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

it("names the checkout, its commit and that commit's time, a worktree's own commit with the main checkout, and no commit with uncommitted changes", () => {
  const worktree = join(root, 'feature');

  expect(read(checkout)).toEqual({ checkout, commit: git(checkout, 'rev-parse', 'HEAD'), committedAt: Date.parse('2026-03-04T12:00:00Z') });
  git(checkout, 'worktree', 'add', '-q', '-b', 'feature', worktree);
  git(worktree, 'commit', '-q', '--allow-empty', '-m', 'two');
  expect(read(worktree)).toEqual({ checkout, commit: git(worktree, 'rev-parse', 'HEAD'), committedAt: Date.parse('2026-03-04T12:00:00Z') });
  expect(git(worktree, 'rev-parse', 'HEAD')).not.toBe(git(checkout, 'rev-parse', 'HEAD'));

  writeFileSync(join(checkout, 'new.txt'), '');
  expect(read(checkout)).toEqual({ checkout, commit: null });
});

it('names nothing outside a checkout', () => {
  expect(readSource(root)).toBeNull();
});

it('builds once with the commit read before the build, and again with none when the checkout changed meanwhile or the build was partial', async () => {
  const before = readSource(checkout)!;
  const built: unknown[] = [];

  await buildWithSource(checkout, before, async (source) => void built.push(source));
  expect(built.splice(0)).toEqual([before]);

  await buildWithSource(checkout, before, async (source) => {
    built.push(source);
    writeFileSync(join(checkout, 'edited.txt'), '');
  });
  expect(built.splice(0)).toEqual([before, { ...before, commit: null }]);

  rmSync(join(checkout, 'edited.txt'));
  await buildWithSource(checkout, null, async (source) => void built.push(source));
  expect(built).toEqual([{ ...before, commit: null }]);
});
