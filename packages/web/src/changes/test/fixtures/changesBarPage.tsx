// The page for changesBar.int.test.ts, bundled for a real browser: the Changes tab's bar with the tree not pinned, drawn once per case, each
// in a `.diff-view` as wide as the page. A case names the worktree chip's folder, the range the bar shows, and whether it is the only worktree.
import { render } from 'preact';
import type { ChangesList, CommitInfo } from '@volant/shared/routes/changeRoutes';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import { ChangesBar, ChangesBarHandlersContext, newChanges } from '../../changes.js';
import type { ChangesBarHandlers } from '../../changes.js';
import { ALL_CHANGES } from '../../../files/repositoryModel.js';
import type { ChangeRange } from '../../../files/repositoryModel.js';
import { WorktreeChip } from '../../../files/worktreeRow.js';

const BASE = '0123456789abcdef0123456789abcdef01234567';
const HEAD = 'a6b290e18fedcba9876543210fedcba987654321';
const SHORT = 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0';
const now = Math.floor(Date.now() / 1000);
const COMMITS: CommitInfo[] = [
  { sha: HEAD, parent: SHORT, subject: 'fix(server): name the macOS link app, and read a padded ps state column', authored: now, committed: now },
  { sha: SHORT, parent: BASE, subject: 'Tidy', authored: now, committed: now },
];
const row = (path: string) => ({ path, status: 'M' as const, stages: ['committed' as const], additions: 1, deletions: 1, binary: false, hash: path, viewed: false });
const LIST: ChangesList = {
  scopeGen: 1,
  base: BASE,
  head: HEAD,
  from: 'base',
  to: 'worktree',
  start: BASE,
  baseRef: { ref: 'origin/release/2026-winter-maintenance-and-long-running-fixes', source: 'view', repository: 'origin/main' },
  upstream: null,
  commits: COMMITS,
  commitsMore: false,
  rows: ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map(row),
  stages: { committed: 4, staged: 0, working: 0, untracked: 0 },
  shown: 4,
  total: 4,
};

const worktree = (name: string, fresh = false): WorktreeRow =>
  ({ path: `D:/w/${name}`, name, repo: 'app', branch: name, head: HEAD, upstream: null, ahead: null, behind: null, changed: 0, fresh, session: false }) as unknown as WorktreeRow;

/** Each case: the chosen worktree's folder, the range shown, and whether it is the work item's only worktree. */
export const CASES: Record<string, { worktree: string; range: ChangeRange; alone?: boolean }> = {
  commit: { worktree: 'app', range: { from: SHORT, to: HEAD } },
  all: { worktree: 'app', range: ALL_CHANGES },
  between: { worktree: 'app', range: { from: 'base', to: HEAD } },
  'long-worktree': { worktree: 'app-worktree-for-the-winter-maintenance-release', range: { from: SHORT, to: HEAD } },
  alone: { worktree: 'app', range: { from: SHORT, to: HEAD }, alone: true },
};

const handlers = new Proxy({}, { get: () => () => undefined }) as ChangesBarHandlers;
const bars = document.getElementById('bars')!;

render(
  <ChangesBarHandlersContext.Provider value={handlers}>
    {Object.entries(CASES).map(([name, { worktree: shown, range, alone = false }]) => {
      const rows = alone ? [worktree(shown)] : [worktree(shown), worktree('other', true)];

      return (
        <div key={name} class="diff-view" data-case={name} style={{ height: 'auto' }}>
          <div class="changes-bar">
            <ChangesBar
              changes={{ ...newChanges(), list: LIST, range }}
              wrapped={false}
              tree={{
                chip: <WorktreeChip choice={{ rows, selected: rows[0]!.path, choose: () => undefined }} folder={rows[0]!.path} canPin={false} pressed={false} onClick={() => undefined} />,
                fileOpen: false,
                compare: null,
                layout: 'auto',
              }}
            />
          </div>
        </div>
      );
    })}
  </ChangesBarHandlersContext.Provider>,
  bars,
);
