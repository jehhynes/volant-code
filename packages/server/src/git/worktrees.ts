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

function samePath(a: string, b: string): boolean {
  const normal = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

  return normal(a) === normal(b);
}

/** The worktree a session reported, when `git worktree list` run in that path shows it; else null. */
export async function reportedWorktree(path: string, git: Git): Promise<GitWorktree | null> {
  const worktrees = await listWorktrees(path, git);

  return worktrees?.find((worktree) => samePath(worktree.path, path)) ?? null;
}
