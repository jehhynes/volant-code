// Where a build from source comes from, which its server.js carries (`__VOLANT_SOURCE__`), so the running server knows its checkout and commit.
import { execFileSync } from 'node:child_process';

/**
 * The main checkout of the repository at `root`, also for a build in a linked worktree, and the commit `root` holds: null while it has uncommitted
 * changes. `committedAt` is that commit's time, in milliseconds. Null outside a Git checkout.
 *
 * @param {string} root
 * @returns {{ checkout: string, commit: string | null, committedAt?: number } | null}
 */
export function readSource(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

  try {
    const checkout = /^worktree (.+)$/m.exec(git('worktree', 'list', '--porcelain'))?.[1] ?? root;
    const [commit, seconds] = git('show', '-s', '--format=%H %ct', 'HEAD').trim().split(' ');

    return git('status', '--porcelain', '--untracked-files=normal') === '' ? { checkout, commit, committedAt: Number(seconds) * 1000 } : { checkout, commit: null };
  } catch {
    return null;
  }
}

/**
 * Runs `build(source)` with what `readSource` gave before the first workspace was built. Without it, as for a build of some workspaces, the others'
 * output can be of any commit, so none is named; and a checkout that changed during the build is built again naming none.
 *
 * @param {string} root
 * @param {{ checkout: string, commit: string | null, committedAt?: number } | null} before
 * @param {(source: { checkout: string, commit: string | null, committedAt?: number } | null) => Promise<unknown>} build
 */
export async function buildWithSource(root, before, build) {
  const now = readSource(root);
  const source = before ?? (now === null ? null : { ...now, commit: null });

  await build(source);
  if (source !== null && source.commit !== null && readSource(root)?.commit !== source.commit) await build({ ...source, commit: null });
}
