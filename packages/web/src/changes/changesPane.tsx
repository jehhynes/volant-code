// The Changes tab's view in its pane: its tree, its bar with the list's counts, toggles and
// menus, and the diffs under it (changesDiffs.tsx); it draws the `changes` slice (changesSlice.ts) and its controls run that slice's commands.
import type { VNode } from 'preact';
import { useEffect, useReducer, useRef } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { ChangesBar, ChangesBarHandlersContext } from './changes.js';
import type { ChangesBarHandlers } from './changes.js';
import { ChangesDiffs } from './changesDiffs.js';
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

/** What the browser's pane reads in place of the intents, which it has none of. */
const NO_INTENTS: Pick<IntentsSlice, 'get' | 'subscribe'> = { get: () => ({ view: null, error: null, failed: 'read', jump: null, for: null }), subscribe: () => () => undefined };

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
  // INTENTS in the tree is the one place that finds and opens intents, which cover All changes alone (operator decision 2026-12-30).
  const byIntent = intents !== undefined && view.intents && grouping.view?.grouping != null;

  useEffect(() => (view.intents ? intents?.seen() : undefined), [intents, view.intents]);

  const bar = (shown: Shown, chip: VNode | null) => {
    const handlers: ChangesBarHandlers = {
      back: changes.back,
      // While the intents show, Go to scrolls to the file's part in the first intent that holds it.
      open: (path) => {
        const holding = byIntent ? intents.holding(path) : undefined;

        holding === undefined ? changes.openChanges(path) : (changes.back(), intents!.show(holding, path));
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
                  menu={file.rowPath == null ? [] : [{ action: 'file-diff', icon: 'diff', label: t('changes.showDiff.label'), phone: true, run: changes.fileDiff }]}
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
            intents: byIntent,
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
          <ChangesTreeView intents={intents === undefined ? undefined : <IntentOutline intents={intents} state={{ ...repository.reads, ...view.tree }} visible={pinned || view.flyout} open={(intent, path) => (intents.show(intent, path), changes.openIntents(pinned))} />} state={{ ...repository.reads, ...view.tree }} list={list} shown={repository.range} selectedPath={view.focusPath} now={Date.now()} pinned={pinned} canPin={canPin} mode="changes" loading={repository.loading || repository.switching !== null} useCommitterDate={usesCommitterDate()} />
        </ChangesTreeHandlersContext.Provider>
      )}
      viewKey={(event) => keys.current?.(event) ?? false}
      rowToggled={changes.rowToggled}
      host={(shown) =>
        byIntent ? (
          <IntentDiffs intents={intents} shown={shown} loadDiff={ports.loadDiff} onLine={changes.openFileView} />
        ) : (
          <ChangesDiffs changes={changes} ticks={ticks} shown={shown} ports={ports} keys={keys} />
        )
      }
    />
  );
}
