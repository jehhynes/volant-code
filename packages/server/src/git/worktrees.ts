import { t } from '@volant/shared/language/serverTexts';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Git } from './command.js';

/** Whether a folder exists, as a linked worktree must for Volant Code to list it, read it or start a session in it. */
export function isFolder(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * Whether a linked worktree's folder is still a git worktree: it exists and has a `.git` entry at its root. `git worktree remove` can leave the
 * folder behind with ignored files in it, and that is gone too.
 */
export function isWorktree(path: string): boolean {
  return isFolder(path) && statSync(join(path, '.git'), { throwIfNoEntry: false }) !== undefined;
}

export interface GitWorktree {
  path: string;
  /** Null for a detached HEAD. */
  branch: string | null;
  /** HEAD's commit; null for a bare repository's entry or an empty one. */
  head: string | null;
  /** `git worktree lock` keeps it from being pruned. */
  locked: boolean;
}

const WORKTREES_TIMEOUT_MS = 15_000;

/**
 * Parses `git worktree list --porcelain`, the main worktree first as git lists it. Paths use forward slashes, as git prints them. An entry git
 * marks `prunable`, such as a deleted directory, is left out.
 */
export function parseWorktrees(text: string): GitWorktree[] {
  const worktrees: GitWorktree[] = [];

  for (const block of text.replace(/\r\n/g, '\n').split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];

    if (path !== undefined && !/^prunable\b/m.test(block)) {
      worktrees.push({ path, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null, head: /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1] ?? null, locked: /^locked\b/m.test(block) });
    }
  }

  return worktrees;
}

/** The worktrees of the repository that holds `cwd`, or null when git fails there. */
export async function listWorktrees(cwd: string, git: Git): Promise<GitWorktree[] | null> {
  const result = await git(['worktree', 'list', '--porcelain'], cwd, { timeoutMs: WORKTREES_TIMEOUT_MS });

  return result.code === 0 ? parseWorktrees(result.stdout.toString('utf8')) : null;
}

/** How long `git worktree add` may check out a child's worktree. */
export const CHILD_WORKTREE_TIMEOUT_MS = 100_000;

/**
 * Adds a worktree for a child session, detached at the HEAD of `folder`, as `<checkout>.worktrees/c-<n>` beside the repository's main
 * checkout, with the lowest free `n`; its path, or git's last error line. It never makes, checks out, fetches or pushes a branch, and a
 * per-command `core.longpaths` is never passed, since later git commands could not read the worktree it makes.
 */
export async function addChildWorktree(folder: string, git: Git, exists: (path: string) => boolean): Promise<{ path: string } | { error: string }> {
  const main = (await listWorktrees(folder, git))?.[0];

  if (main === undefined) {
    return { error: t('git.worktreeListFailed.error', { folder }) };
  }

  let n = 1;

  while (exists(`${main.path}.worktrees/c-${n}`)) n++;

  const path = `${main.path}.worktrees/c-${n}`;
  const result = await git(['worktree', 'add', '--detach', path, 'HEAD'], folder, { timeoutMs: CHILD_WORKTREE_TIMEOUT_MS });

  if (result.code === 0) {
    return { path };
  }

  const line = result.stderr.split(/\r?\n/).map((one) => one.trim()).filter((one) => one !== '').at(-1);

  return { error: line ?? t(result.code === null ? 'git.worktreeAddSlow.error' : 'git.worktreeNotAdded.error') };
}

function samePath(a: string, b: string): boolean {
  const normal = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

  return normal(a) === normal(b);
}

/** The worktree a session reported, when `git worktree list` run in that path shows it; else null. */
export async function reportedWorktree(path: string, git: Git): Promise<GitWorktree | null> {
  const worktrees = await listWorktrees(path, git);

  return worktrees?.find((worktree) => samePath(worktree.path, path)) ?? null;
}
