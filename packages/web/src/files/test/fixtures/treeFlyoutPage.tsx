// The page for treeFlyout.int.test.ts, bundled for a real browser: a repository tab's pane with the tree not pinned, its REPOSITORIES listing
// eight worktrees and its COMMITS sixty commits, so the flyout scrolls. Choosing a worktree marks it chosen at once and reads it until
// `window.finish()`, while the tree shows the worktree before; choosing a commit closes the flyout, as the Changes tab's commit rows do.
// `window.start(phone)` draws it, as a phone with `phone`.
import { render } from 'preact';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import { RepositoryPane } from '../../repositoryPane.js';
import type { PanePorts } from '../../repositoryPane.js';
import { ToggleRow, TreeRow } from '../../repositoryTree.js';
import { RepositoriesSection } from '../../worktreeRow.js';
import { TREE_PIN_KEY, newChoices } from '../../repositoryModel.js';
import { newTabView } from '../../repositoryTab.js';
import type { TabCommands, TabView } from '../../repositoryTab.js';

const worktree = (name: string): WorktreeRow =>
  ({ path: `D:/w/${name}`, name, repo: 'app', branch: name, head: 'a6b290e18fedcba9876543210fedcba987654321', upstream: null, ahead: null, behind: null, changed: 0, fresh: false, session: false }) as unknown as WorktreeRow;
const rows = ['web', 'auth', 'api', 'docs', 'mail', 'jobs', 'cli', 'ops'].map(worktree);
let view: TabView = newTabView();
let selected = rows[0]!.path;
/** The worktree the tree shows, which follows the one chosen once it has been read. */
let shown = selected;
const pane = document.getElementById('pane')!;

const draw = (): void => render(<Pane />, pane);
const update = (change: Partial<TabView>): void => {
  view = { ...view, ...change };
  draw();
};
// The commands the pane runs; the rest do nothing here.
const commands = new Proxy(
  {
    view: () => view,
    flyout: (open: boolean) => update({ flyout: open }),
    repository: { get: () => ({ wt: shown, reads: { stack: null }, switching: shown === selected ? null : selected }) },
    toggleRow: () => true,
  },
  { get: (target, name) => (target as Record<string | symbol, unknown>)[name] ?? (() => undefined) },
) as unknown as TabCommands;
const ports: PanePorts = {
  key: () => null,
  place: () => ({ key: null, wt: shown, route: 'raw' }) as never,
  worktrees: () => ({
    rows,
    selected,
    choose: (path) => {
      selected = path;
      draw();
    },
  }),
  loadDiff: async () => null,
};

function Pane() {
  return (
    <RepositoryPane
      pane={pane}
      mode="changes"
      view={view}
      commands={commands}
      ports={ports}
      bar={(_shown, chip) => chip}
      tree={() => (
        <div class="changes-tree-inner">
          <div class="tree-scroll">
            <RepositoriesSection state={newChoices()} />
            <div class="tree-section-head">
              <ToggleRow depth={0} rowKey="commits" open={true} label="COMMITS" className="section" />
            </div>
            <div class="tree-section" role="group" aria-label="Commits">
              {Array.from({ length: 60 }, (_, at) => (
                <TreeRow depth={1} action="tree-range" data={{ sha: String(at) }} label={`Commit ${at} in ${shown}`} className="commit" onClick={() => update({ flyout: false })} />
              ))}
            </div>
          </div>
        </div>
      )}
      host={() => <div class="diff-host"></div>}
      rowToggled={() => undefined}
    />
  );
}

Object.assign(window, {
  start: (phone: boolean): void => {
    localStorage.setItem(TREE_PIN_KEY, '0');
    document.documentElement.classList.toggle('phone', phone);
    draw();
  },
  finish: (): void => {
    shown = selected;
    draw();
  },
});
