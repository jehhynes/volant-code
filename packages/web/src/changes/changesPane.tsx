// The Changes tab's view in its pane: its tree, its bar with the list's counts, toggles and
// menus, and the diffs under it (changesDiffs.tsx); it draws the `changes` slice (changesSlice.ts) and its controls run that slice's commands.
import type { VNode } from 'preact';
import { useReducer, useRef } from 'preact/hooks';
import { ChangesBar, ChangesBarHandlersContext } from './changes.js';
import type { ChangesBarHandlers } from './changes.js';
import { ChangesDiffs } from './changesDiffs.js';
import { DiffTools } from './changes.js';
import { IntentDiffs, IntentOutline } from './intents.js';
import type { IntentsSlice } from './intents.js';
import { ChangesTreeHandlersContext, ChangesTreeView } from './changesTree.js';
import { usesCommitterDate } from './commitDate.js';
import type { ChangesSlice } from './changesSlice.js';
import type { ViewedTicks } from './viewedTicks.js';
import { FileToggle, RepositoryFileHead } from '../files/repositoryFileView.js';
import { RepositoryPane, pinnedIn } from '../files/repositoryPane.js';
import type { PanePorts, Shown } from '../files/repositoryPane.js';
import { ALL_CHANGES, UNCOMMITTED, sameRange } from '../files/repositoryModel.js';
import { storedLayout } from '../files/wrapPreference.js';
import { usePanePlace } from '../shell/panes.js';
import { useSlice } from '../shell/store.js';

/** What the browser's pane reads in place of a grouping: Files, with nothing grouped. */
const NO_INTENTS: Pick<IntentsSlice, 'get' | 'subscribe'> = { get: () => ({ groupBy: 'files', order: 'reading', view: null, error: null, shown: null, jump: null, for: null }), subscribe: () => () => undefined };

export function ChangesPane({ changes, ticks, ports, intents }: { changes: ChangesSlice; ticks: ViewedTicks; ports: PanePorts; intents?: IntentsSlice | undefined }): VNode {
  const { host: pane } = usePanePlace();
  const view = useSlice(changes);
  const repository = useSlice(changes.repository);
  /** The diffs' keys, which the diffs' component sets. */
  const keys = useRef<((event: KeyboardEvent) => boolean) | null>(null);
  // The layout, Wrap and commit date choices this device keeps, which no slice holds: a change draws the pane again.
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const choose =
    <A extends unknown[]>(command: (...args: A) => void) =>
    (...args: A): void => {
      command(...args);
      redraw(undefined);
    };
  const list = repository.list;
  const grouping = useSlice(intents ?? NO_INTENTS);
  // Only All changes is grouped (operator decision 2026-12-15): another range shows its files, and View options offers no Group by.
  const groups = intents !== undefined && sameRange(repository.range, ALL_CHANGES);
  const byIntent = groups && grouping.groupBy === 'intent';

  const bar = (shown: Shown, chip: VNode) => {
    const handlers: ChangesBarHandlers = {
      back: changes.back,
      // Grouped by intent, Go to shows the first intent that holds the file, at its part.
      open: (path) => {
        const holding = byIntent && grouping.view?.grouping != null ? intents.holding(path) : undefined;

        holding === undefined ? changes.openChanges(path) : intents!.show(holding, { path });
      },
      viewed: (path) => void ticks.toggle(path),
      hideViewed: changes.hideViewed,
      collapseAll: changes.collapseAll,
      wrap: choose(() => changes.wrap(shown)),
      refresh: changes.refreshAll,
      layout: choose(changes.layout),
      whitespace: changes.whitespace,
      blankLines: changes.blankLines,
      moves: changes.moves,
      commitDate: choose(changes.commitDate),
      compareClose: changes.compareClose,
      compareFilter: changes.compareFilter,
      comparePick: (point) => changes.comparePick(point, pinnedIn(pane)),
      chooseRange: (range) => changes.chooseRange(range, pinnedIn(pane)),
      compareFromHead: () => changes.compareFromHead(pinnedIn(pane)),
      setBase: changes.setBase,
      ...(!groups ? {} : { groupBy: intents.groupBy, order: intents.order, group: intents.group }),
    };
    const file = view.file;

    return (
      <ChangesBarHandlersContext.Provider value={handlers}>
        <ChangesBar
          changes={changes.tabView()}
          wrapped={shown.wrap}
          tree={{
            chip,
            fileOpen: file !== null,
            file:
              file === null ? null : (
                <RepositoryFileHead
                  file={file}
                  list={list}
                  rootPath={repository.reads.stack?.root ?? ''}
                  quoteSelected={view.selection?.in === 'file'}
                  extra={file.rowPath == null ? null : <FileToggle onDiff={changes.fileDiff} />}
                  menu={file.rowPath == null ? [] : [{ action: 'file-diff', icon: 'diff', label: 'Show diff', phone: true, run: changes.fileDiff }]}
                  wrapped={shown.wrap}
                  place={ports.place()}
                  handlers={{ quote: changes.quote, source: changes.toggleSource, wrap: choose(() => changes.wrap(shown)) }}
                />
              ),
            compare: view.compare === null ? null : changes.comparePoints(view.compare.point),
            stack: repository.reads.stack,
            uncommitted: repository.reads.uncommitted,
            layout: storedLayout() ?? 'auto',
            useCommitterDate: usesCommitterDate(),
            ...(!groups ? {} : { intents: { groupBy: grouping.groupBy, order: grouping.order, ready: grouping.view?.grouping != null, running: grouping.view?.running != null } }),
          }}
        />
      </ChangesBarHandlersContext.Provider>
    );
  };

  return (
    <RepositoryPane
      pane={pane}
      mode="changes"
      view={view}
      commands={changes}
      ports={ports}
      bar={bar}
      tree={(pinned, canPin) => (
        <ChangesTreeHandlersContext.Provider
          value={{
            range: (range) => changes.treeRange(range, pinned),
            fileDiff: (path, range) => changes.treeFile(path, range, pinned),
            fileChange: (path) => changes.treeFile(path, UNCOMMITTED, pinned),
            viewed: (path) => void ticks.tickUncommitted(path),
            compare: (point) => changes.compare(point, pinned),
          }}
        >
          <ChangesTreeView outline={byIntent ? <IntentOutline intents={intents} state={{ ...repository.reads, ...view.tree }} close={() => pinned || changes.flyout(false)} /> : undefined} state={{ ...repository.reads, ...view.tree }} list={list} shown={repository.range} selectedPath={view.focusPath} now={Date.now()} pinned={pinned} canPin={canPin} mode="changes" loading={repository.loading || repository.switching !== null} useCommitterDate={usesCommitterDate()} />
        </ChangesTreeHandlersContext.Provider>
      )}
      viewKey={(event) => keys.current?.(event) ?? false}
      rowToggled={changes.rowToggled}
      host={(shown) =>
        byIntent && grouping.view?.grouping != null ? (
          <IntentDiffs
            intents={intents}
            shown={shown}
            loadDiff={ports.loadDiff}
            tools={(path) => <DiffTools row={list?.rows.find((row) => row.path === path)} quote={false} disk={repository.range.to === 'worktree'} handlers={{ quote: changes.quote, file: changes.showOnDisk, viewed: (one) => void ticks.toggle(one) }} />}
            onLine={changes.openFileView}
          />
        ) : (
          <ChangesDiffs changes={changes} ticks={ticks} shown={shown} ports={ports} keys={keys} />
        )
      }
    />
  );
}
