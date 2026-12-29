// The diff viewer, built as its own ES modules (build.mjs) that the page imports the first time a diff
// or a file shows, so nothing of it slows the page's first load: @pierre/diffs' CodeView over git's patch with both whole sides, so folded
// unchanged regions expand, highlighted by Shiki in a pool of workers with VS Code's 2026 Dark and 2026 Light colors (themes/, each theme resolved
// with the themes it includes), or the chosen themes' token files.
import { CodeView, processFile, registerCustomTheme } from '@pierre/diffs';
import type { CodeViewDiffItem, CodeViewItem, CodeViewOptions, FileDiffMetadata } from '@pierre/diffs';
import { getOrCreateWorkerPoolSingleton } from '@pierre/diffs/worker';
import type { WorkerPoolManager } from '@pierre/diffs/worker';
import { largeReason } from '../changes/changesWindow.js';
import { onThemeChange, themeTokens } from '../shell/appearance.js';
import type { Texts } from '@volant/shared/language/texts';
import type { DiffData, FileData, Intent, MovedBlock } from '@volant/shared/routes/changeRoutes';
import type { ChangesMount, ChangesMountOptions, ChangesRowInput, DiffMount, DiffMountOptions, FileMount, FileMountOptions, IntentsMount, IntentsMountOptions, LineRange, RowContent } from './types.js';

registerCustomTheme('vc-dark-2026', () => import('./themes/vc-dark-2026.json').then((module) => module.default as never));
registerCustomTheme('vc-light-2026', () => import('./themes/vc-light-2026.json').then((module) => module.default as never));

const BUILT_IN = { dark: 'vc-dark-2026', light: 'vc-light-2026' } as const;
/** The token themes registered for the themes' token files, by name. */
const registered = new Set<string>();

/**
 * The token themes Shiki colors code with: each scheme's chosen theme's token file (shell/appearance.ts), registered once under a name of its
 * hash, else 2026's. A token file that does not load colors code with 2026's.
 */
export function codeThemes(): { dark: string; light: string } {
  const tokens = themeTokens();
  const name = (scheme: 'light' | 'dark'): string => {
    const file = tokens[scheme];

    if (file === null) return BUILT_IN[scheme];
    const named = `vc-theme-${file.replace(/^appearance-tokens-|\.json$/g, '')}`;

    if (!registered.has(named)) {
      registered.add(named);
      registerCustomTheme(named, () =>
        fetch(new URL(file, document.baseURI))
          .then((response) => (response.ok ? (response.json() as Promise<object>) : Promise.reject(new Error(String(response.status)))))
          .catch(() => (scheme === 'light' ? import('./themes/vc-light-2026.json') : import('./themes/vc-dark-2026.json')).then((module) => module.default as object))
          .then((theme) => ({ ...theme, name: named }) as never),
      );
    }

    return named;
  };

  return { dark: name('dark'), light: name('light') };
}
/**
 * The page's content background (`--vc-content` in theme.css) under the code, its gutters and the file's header in both
 * schemes, in place of the theme's own, so the viewer matches the page around it; Pierre's `unsafe` layer comes after the theme's.
 */
const BACKGROUND_CSS =
  // Pierre gives its host color-scheme: light dark, which would follow the device's setting over a scheme chosen in Appearance
  // (shell/scheme.ts); inherited, its light-dark() colors take the page's scheme.
  ':host { color-scheme: inherit; --diffs-light-bg: var(--vc-content); --diffs-dark-bg: var(--vc-content); }' +
  // VS Code's diff editor tints a changed line and its line number with diffEditor.insertedLineBackground or removedLineBackground over the
  // editor: #347d3926 and #c93c3726 (15%) in 2026 Dark, VS Code's defaults #9bb95533 and #ff000033 (20%) in 2026 Light. Pierre mixes a solid
  // color into the line's background, 12 to 20 percent of it, so each scheme takes the theme's line color (--vc-diff-added-line,
  // --vc-diff-deleted-line) without its alpha at its own share.
  ' :is([data-line], [data-no-newline], [data-column-number], [data-gutter-buffer]):is([data-line-type="change-addition"], [data-line-type="change-deletion"]) { --mix-light: 80%; --mix-dark: 85%; }' +
  ' :is([data-line], [data-no-newline], [data-column-number], [data-gutter-buffer])[data-line-type="change-addition"] { --diffs-diff-line-mix-target: rgb(from var(--vc-diff-added-line) r g b / 1); }' +
  ' :is([data-line], [data-no-newline], [data-column-number], [data-gutter-buffer])[data-line-type="change-deletion"] { --diffs-diff-line-mix-target: rgb(from var(--vc-diff-deleted-line) r g b / 1); }' +
  // A stuck file header paints its fill a hairline above itself, as every box stuck to a scroller's top does (shell.css): at 125% Chrome
  // snapped it a device pixel below the scroller's top, and the diff showed through under the Changes bar.
  ' [data-diffs-header][data-sticky]::before { content: ""; position: absolute; inset: auto 0 100% 0; height: 1px; background: inherit; pointer-events: none; }';
/** Files longer than this many lines show uncolored (`tokenizeMaxLength` counts lines), so a lock file never ties up the workers. */
export const TOKENIZE_MAX_LINES = 10_000;

let pool: WorkerPoolManager | undefined;

/** The highlighting workers, started once and shared by every view: without them a 3,000-line file holds the page for seconds. */
/**
 * Keeps a view's content at its top when it is shorter than the view. CodeView (1.6.4) puts the drawn lines in a sticky box whose `top` is the
 * view's height less the box's, so a long file stays in view while it scrolls; for a short one that `top` is positive and pushes the lines down
 * by however much room their container has, which differed by file and by a random offset of up to a line. A positive `top` holds nothing in
 * view that the box's own place does not, so it is dropped. The method is private, so a CodeView without it is left as it is.
 */
export function keepAtTop(view: object): void {
  const inner = view as { applyStickyPositioning?: (bounds: unknown) => void; stickyContainer?: HTMLElement };
  const apply = inner.applyStickyPositioning;
  const box = inner.stickyContainer;

  if (typeof apply !== 'function' || !(box instanceof HTMLElement)) {
    return;
  }

  inner.applyStickyPositioning = (bounds: unknown) => {
    apply.call(view, bounds);

    if (parseFloat(box.style.top) > 0) {
      box.style.top = '0px';
      box.style.bottom = 'auto';
    }
  };
}

// A new theme recolors code: the workers first, then each view (its listener, added after this one).
onThemeChange(() => void pool?.setRenderOptions({ theme: codeThemes() }));

function workers(): WorkerPoolManager {
  pool ??= getOrCreateWorkerPoolSingleton({
    poolOptions: {
      workerFactory: () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
      poolSize: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)),
    },
    highlighterOptions: { theme: codeThemes(), langs: [] },
  });
  return pool;
}

/** Shows text with no change marks when a side's text contains no carriage return, the patch git printed having none either. */
function lf(text: string, patch: string): string {
  return patch.includes('\r') ? text : text.replaceAll('\r\n', '\n');
}

/** The view's item for a file's diff: git's patch with both whole sides, or the patch alone when the server left the sides out; null when it does not parse. */
export function diffItem(data: DiffData, version: string): CodeViewItem<undefined> | null {
  // git's patch for one file starts with its `diff --git` line; anything else is not one.
  if (data.patch === null || !data.patch.startsWith('diff --git ')) {
    return null;
  }

  // An added file's base and a deleted file's disk side are empty; with neither side the patch shows alone, its unchanged lines folded for good.
  const sides =
    data.old === null && data.new === null
      ? {}
      : {
          oldFile: { name: data.from ?? data.path, contents: lf(data.old ?? '', data.patch), cacheKey: `${version}:old` },
          newFile: { name: data.path, contents: lf(data.new ?? '', data.patch), cacheKey: `${version}:new` },
        };
  let fileDiff: FileDiffMetadata | undefined;

  try {
    fileDiff = processFile(data.patch, { ...sides, isGitDiff: true, cacheKey: version });
  } catch {
    fileDiff = undefined;
  }

  return fileDiff === undefined ? null : { id: data.path, type: 'diff', fileDiff };
}

/**
 * Reads the host's rendered line and header heights so Pierre's virtualized window matches changes.css (`--diffs-line-height`,
 * 19 px desktop and 17 px under 600 px; Pierre's 20 px default otherwise under-counts lines per viewport and drops the last lines).
 */
export function hostMetrics(host: HTMLElement): { lineHeight: number; diffHeaderHeight: number; spacing: number } {
  const style = getComputedStyle(host);
  const lineHeight = parseFloat(style.getPropertyValue('--diffs-line-height')) || 19;
  const target = parseFloat(style.getPropertyValue('--vc-target')) || 0;
  const spacing = 8;

  return { lineHeight, diffHeaderHeight: Math.max(lineHeight + spacing * 3, target), spacing };
}

function metricsKey(metrics: { lineHeight: number; diffHeaderHeight: number; spacing: number }): string {
  return `${metrics.lineHeight}:${metrics.diffHeaderHeight}:${metrics.spacing}`;
}

function options(host: HTMLElement, layout: 'split' | 'stacked', wrap: boolean, itemMetrics = hostMetrics(host)): CodeViewOptions<undefined, undefined> {
  return {
    theme: codeThemes(),
    // Pierre's colors are light-dark() pairs, which follow the page's scheme (BACKGROUND_CSS); the two themes' font styles, which Pierre
    // picks by prefers-color-scheme, are the same.
    themeType: 'system',
    diffStyle: layout === 'split' ? 'split' : 'unified',
    lineDiffType: 'word-alt',
    expandUnchanged: false,
    hunkSeparators: 'line-info',
    overflow: wrap ? 'wrap' : 'scroll',
    tokenizeMaxLength: TOKENIZE_MAX_LINES,
    stickyHeaders: true,
    unsafeCSS: BACKGROUND_CSS,
    enableLineSelection: true,
    // Each click on a hunk separator shows 20 more unchanged lines.
    expansionLineCount: 20,
    itemMetrics,
    layout: { paddingTop: 0, paddingBottom: 16, gap: 8 },
  };
}

/** Draws one file's diff into `host`; null when its patch does not parse, so the page says so rather than show something else. */
export function mountDiff(host: HTMLElement, data: DiffData, version: string, mount: DiffMountOptions): DiffMount | null {
  const item = diffItem(data, version);

  if (item === null) {
    return null;
  }

  let layout = mount.layout;
  let wrap = mount.wrap;
  let metrics = hostMetrics(host);
  let lastMetrics = metricsKey(metrics);
  const callbacks = {
    onLineNumberClick: (props: { lineNumber: number; annotationSide?: 'deletions' | 'additions' }) => mount.onLine?.(props.annotationSide === 'deletions' ? 'old' : 'new', props.lineNumber),
    renderHeaderMetadata: () => mount.meta ?? null,
  };
  const view = new CodeView<undefined, undefined>({ ...options(host, layout, wrap, metrics), ...callbacks } as CodeViewOptions<undefined, undefined>, workers());
  const resize =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          const next = hostMetrics(host);
          const nextKey = metricsKey(next);

          if (nextKey !== lastMetrics) {
            metrics = next;
            lastMetrics = nextKey;
            view.setOptions({ ...options(host, layout, wrap, metrics), ...callbacks } as CodeViewOptions<undefined, undefined>);
          }
        })
      : null;

  const themed = new AbortController();

  onThemeChange(() => view.setOptions({ ...options(host, layout, wrap, metrics), ...callbacks } as CodeViewOptions<undefined, undefined>), themed.signal);
  keepAtTop(view);
  view.setup(host);
  resize?.observe(host);
  view.setItems([item]);

  return {
    set: (nextLayout, nextWrap) => {
      layout = nextLayout;
      wrap = nextWrap;
      metrics = hostMetrics(host);
      lastMetrics = metricsKey(metrics);
      view.setOptions({ ...options(host, layout, wrap, metrics), ...callbacks } as CodeViewOptions<undefined, undefined>);
    },
    dispose: () => {
      themed.abort();
      resize?.disconnect();
      view.cleanUp();
    },
  };
}

/** Draws a whole file read-only into `host`, scrolled to `line` and with it selected. */
export function mountFile(host: HTMLElement, data: FileData, version: string, mount: FileMountOptions): FileMount {
  let wrap = mount.wrap;
  let metrics = hostMetrics(host);
  let lastMetrics = metricsKey(metrics);
  const callbacks = {
    renderHeaderPrefix: () => mount.prefix ?? null,
    renderHeaderFilenameSuffix: () => mount.suffix ?? null,
    renderHeaderMetadata: () => mount.meta ?? null,
    onSelectedLinesChange: (selection: { range: LineRange } | null) => mount.onSelect?.(selection?.range ?? null),
  };
  // Without its header, the file starts 8 px under whatever names it, as the diffs start under theirs.
  const headless = mount.header === false ? { disableFileHeader: true, layout: { paddingTop: 8, paddingBottom: 16, gap: 8 } } : {};
  const view = new CodeView<undefined, undefined>({ ...options(host, 'stacked', wrap, metrics), ...callbacks, ...headless }, workers());
  const item: CodeViewItem<undefined> = { id: data.path, type: 'file', file: { name: data.path, contents: data.contents ?? '', cacheKey: version } };
  const resize =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          const next = hostMetrics(host);
          const nextKey = metricsKey(next);

          if (nextKey !== lastMetrics) {
            metrics = next;
            lastMetrics = nextKey;
            view.setOptions({ ...options(host, 'stacked', wrap, metrics), ...callbacks, ...headless });
          }
        })
      : null;

  const themed = new AbortController();

  onThemeChange(() => view.setOptions({ ...options(host, 'stacked', wrap, metrics), ...callbacks, ...headless }), themed.signal);
  keepAtTop(view);
  view.setup(host);
  resize?.observe(host);
  view.setItems([item]);

  if (mount.line !== null && mount.line > 0) {
    view.scrollTo({ type: 'line', id: data.path, lineNumber: mount.line, align: 'center', behavior: 'instant' });
    view.setSelectedLines({ id: data.path, range: { start: mount.line, end: mount.line } });
  }

  return {
    set: (_layout, nextWrap) => {
      wrap = nextWrap;
      metrics = hostMetrics(host);
      lastMetrics = metricsKey(metrics);
      view.setOptions({ ...options(host, 'stacked', wrap, metrics), ...callbacks, ...headless });
    },
    update: (contents, nextVersion) => view.setItems([{ ...item, file: { ...item.file, contents, cacheKey: nextVersion } }]),
    dispose: () => {
      themed.abort();
      resize?.disconnect();
      view.cleanUp();
    },
  };
}

/** The most lines a placeholder is drawn with, so a huge file's placeholder does not stretch the scroll bar before its diff is read. */
export const PLACEHOLDER_MAX_LINES = 400;

/** About how many lines a row's diff takes, from its counts: the changed lines and three lines of context either side of each of about one hunk per 40 changed lines. */
export function placeholderLines(row: Pick<ChangesRowInput, 'additions' | 'deletions'>): number {
  const changed = (row.additions ?? 0) + (row.deletions ?? 0);
  const hunks = Math.min(10, Math.max(1, Math.ceil(changed / 40)));

  return Math.max(1, Math.min(changed + 6 * hunks, PLACEHOLDER_MAX_LINES));
}

/**
 * A patch of `lines` blank lines with the row's paths and kind, which the view draws in a row's place until its diff is read: an added file's
 * lines added, a deleted file's deleted, any other's unchanged, so it is as tall in either layout.
 */
export function placeholderPatch(row: Pick<ChangesRowInput, 'path' | 'from' | 'status'>, lines: number): string {
  // Fixed names, since a path git would quote (a tab, a newline) does not parse unquoted; the item takes the row's names after.
  const path = 'file';
  const from = row.from === undefined || row.from === row.path ? path : 'from';
  const head =
    row.status === 'A' || row.status === 'U'
      ? ['new file mode 100644', '--- /dev/null', `+++ b/${path}`, `@@ -0,0 +1,${lines} @@`] // not UI text: git's patch format
      : row.status === 'D'
        ? ['deleted file mode 100644', `--- a/${path}`, '+++ /dev/null', `@@ -1,${lines} +0,0 @@`] // not UI text: git's patch format
        : [...(from === path ? [] : ['similarity index 50%', `rename from ${from}`, `rename to ${path}`]), `--- a/${from}`, `+++ b/${path}`, `@@ -1,${lines} +1,${lines} @@`]; // not UI text: git's patch format
  const mark = row.status === 'A' || row.status === 'U' ? '+' : row.status === 'D' ? '-' : ' ';

  return [`diff --git a/${from} b/${path}`, ...head, ...Array.from({ length: lines }, () => mark), ''].join('\n');
}

/**
 * What a row's drawn item is: its diff with its moved blocks, a placeholder or a note, `formatting` for a file whose only changes are ignored
 * whitespace or blank lines; the view marks its element so the page's CSS can draw it so.
 */
export type ItemKind =
  | { kind: 'diff'; path: string; moves?: readonly MovedBlock[] }
  | { kind: 'placeholder'; path: string; row: ChangesRowInput }
  | { kind: 'note'; path: string; row: ChangesRowInput; formatting?: true }
  | { kind: 'intent'; path: string; intent: Intent };

/**
 * The row that opens a moved block, which Pierre draws under the line before it (line 0 is above the file's first hunk): where the block came
 * from or went, the path and lines a button that goes there (`go`).
 */
function moveRow(t: Texts['t'], move: MovedBlock, go: (path: string, line: number, side: 'additions' | 'deletions') => void): HTMLElement {
  const row = document.createElement('div');
  const icon = document.createElement('span');
  const link = document.createElement('button');
  const other = move.side === 'additions' ? 'deletions' : 'additions';
  const lines = move.to.start === move.to.end ? `${move.to.start}` : `${move.to.start}–${move.to.end}`;

  row.className = 'diff-move';
  icon.className = 'codicon codicon-arrow-swap';
  icon.setAttribute('aria-hidden', 'true');
  link.type = 'button';
  link.className = 'diff-move-link';
  link.dataset.action = 'diff-move';
  link.dataset.tip = t(move.side === 'additions' ? 'changes.diff.movedFrom.tip' : 'changes.diff.movedTo.tip');
  link.textContent = `${move.to.path}:${lines}`;
  link.addEventListener('click', () => go(move.to.path, move.to.start, other));
  row.append(icon, `${t(move.side === 'additions' ? 'changes.diff.movedFrom.label' : 'changes.diff.movedTo.label')} `, link);
  return row;
}

/** The items the view draws, by their metadata, so the header callbacks and the post-render hook know which row and kind each is. */
export const kinds = new WeakMap<FileDiffMetadata, ItemKind>();

/** A drawn-only item: a placeholder of `lines` blank lines, or a note as its only line; whole (not partial), so nothing offers to expand it. */
export function syntheticItem(row: ChangesRowInput, kind: 'placeholder' | 'note', text: string, lines: number, version: number, formatting = false): CodeViewDiffItem<undefined> | null {
  const patch = kind === 'placeholder' ? placeholderPatch(row, lines) : placeholderPatch({ path: row.path, status: 'M' }, 1).replace(/\n \n$/, `\n ${text.replaceAll('\n', ' ')}\n`);
  let fileDiff: FileDiffMetadata | undefined;

  try {
    fileDiff = processFile(patch, { isGitDiff: true, cacheKey: `${kind} ${row.path} ${version}` });
  } catch {
    fileDiff = undefined;
  }

  if (fileDiff === undefined) {
    return null;
  }

  // The patch has fixed names, so the row's are set here; the patch is the whole of what it draws.
  fileDiff.name = row.path;
  fileDiff.isPartial = false;

  if (row.from !== undefined) {
    fileDiff.prevName = row.from;
  }

  kinds.set(fileDiff, kind === 'note' && formatting ? { kind, path: row.path, row, formatting: true } : { kind, path: row.path, row });
  return { id: row.path, type: 'diff', version, fileDiff };
}

/** The first and last of `count` rows, `top(index)` pixels down, that meet a view `height` pixels tall scrolled `scrollTop` down; null with none. */
export function visibleRange(count: number, top: (index: number) => number, scrollTop: number, height: number, total: number): { first: number; last: number } | null {
  if (count === 0) {
    return null;
  }

  // The first row whose bottom, the next row's top, is below the view's top.
  let low = 0;
  let high = count - 1;

  while (low < high) {
    const mid = (low + high) >> 1;
    const bottom = mid + 1 < count ? top(mid + 1) : total;

    if (bottom > scrollTop) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }

  const first = low;

  high = count - 1;

  // The last row whose top is above the view's bottom.
  while (low < high) {
    const mid = (low + high + 1) >> 1;

    if (top(mid) < scrollTop + height) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  return { first, last: Math.max(first, low) };
}

/**
 * Each kind's look inside Pierre's shadow DOM: a placeholder's text and counts hidden; a note's line plain and its number hidden; an
 * intent's heading a note whose line, its summary, reads as prose.
 */
const CHANGES_CSS = `
:host([data-vc-item="placeholder"]) [data-deletions-count], :host([data-vc-item="placeholder"]) [data-additions-count],
:host(:is([data-vc-item="note"], [data-vc-item="intent"])) :is([data-deletions-count], [data-additions-count], [data-line-number-content]),
:host([data-vc-item="placeholder"]) [data-line-number-content] { visibility: hidden; }
:host([data-vc-item="intent"]) [data-change-icon], :host([data-vc-item="intent"]) [data-gutter], :host([data-vc-item="intent"]) code[data-deletions] { display: none; }
:host([data-vc-item="intent"]) pre { display: block !important; }
:host([data-vc-item="intent"]) [data-title] { font-weight: 600; }
:host([data-vc-item="intent"]) [data-line-type] { padding-inline: 8px; background: transparent !important; font-family: var(--diffs-header-font-family, inherit); white-space: normal; }
:host([data-vc-item="placeholder"]) [data-line-type] { background: transparent !important; }
:host([data-vc-item="note"]) [data-line-type] { background: transparent !important; font-style: italic; color: var(--diffs-fg-number, inherit); font-family: var(--diffs-header-font-family, inherit); }
`;

/** The keys of what a collapsed unread file says it is, briefly, so its name keeps the header's room, and of its tooltip, which says expanding reads it. */
const LARGE_SAYS = { binary: null, generated: 'changes.diff.generated.note', large: 'changes.diff.large.note' } as const;
const LARGE_TIPS = { binary: 'changes.diff.binary.tip', generated: 'changes.diff.generated.tip', large: 'changes.diff.large.tip' } as const;

/** How many lines a diff's moved blocks hold, on both sides. */
export function movedLines(moves: readonly MovedBlock[]): number {
  return moves.reduce((sum, move) => sum + move.end - move.start + 1, 0);
}

/**
 * A header's suffix: a diff's moved lines, a formatting-only note's row counts with that it is formatting only, and a placeholder's row counts,
 * which its blank lines do not have, then that it is loading, or, collapsed and so not read, nothing more unless it is a binary, generated or
 * large file, which says so.
 */
function headerSuffix(t: Texts['t'], fileDiff: FileDiffMetadata, collapsed: ReadonlySet<string>): Element | null {
  const kind = kinds.get(fileDiff);
  const span = document.createElement('span');

  if (kind?.kind === 'diff' && kind.moves !== undefined && kind.moves.length > 0) {
    const lines = movedLines(kind.moves);

    span.className = 'vc-moved';
    span.dataset.tip = t('changes.diff.moved.tip', { count: lines });
    span.textContent = `⇄ ${t('changes.diff.moved.label', { lines })}`;
    return span;
  }

  if (kind?.kind !== 'placeholder' && !(kind?.kind === 'note' && kind.formatting === true)) {
    return null;
  }

  const { additions, deletions, binary } = kind.row;
  const counts = [additions === null || (additions === 0 && (deletions ?? 0) > 0) ? null : `+${additions}`, deletions === null || deletions === 0 ? null : `−${deletions}`].filter((one) => one !== null);

  if (kind.kind === 'note') {
    span.className = 'vc-loading';
    span.textContent = [...counts, t('changes.diff.formatting.note')].join(' · ');
    return span;
  }

  const reason = largeReason(kind.row);
  const said = reason === null ? null : LARGE_SAYS[reason];
  const state = collapsed.has(kind.path) ? (said === null ? [] : [t(said)]) : [t('common.loading.status')];

  span.className = 'vc-loading';

  if (reason !== null && collapsed.has(kind.path)) {
    span.dataset.tip = t(LARGE_TIPS[reason]);
  }

  const shown = [...(binary ? [t('changes.binary.label')] : counts), ...state];

  span.textContent = shown.join(' · ');

  if (!collapsed.has(kind.path)) {
    const spinner = document.createElement('span');

    spinner.className = 'codicon codicon-loading codicon-modifier-spin';
    spinner.setAttribute('aria-hidden', 'true');
    span.replaceChildren(shown.slice(0, -1).map((one) => `${one} · `).join(''), spinner, shown.at(-1)!);
  }

  return span;
}

/**
 * The last version given to an item of a Changes view. Every view counts from this one number, so an item's cache key (its path and version)
 * is never given to another diff while the page lives: Pierre's worker pool, one for the page, keeps a diff's highlighted lines by its cache
 * key alone, and draws a diff with another's lines when the key matches, missing every line past the shorter one's end ("deletionLine and
 * additionLine are null").
 */
let lastVersion = 0;

/**
 * Each read diff's cache key, kept while the page holds its `DiffData`, so a view mounted again, as when the tab is chosen again, draws it with
 * the workers' highlighted lines rather than coloring it again; a new read is a new object and gets a new key. The item's own version is
 * still new at each `setRow`, since Pierre's `updateItem` skips an item whose version it already has.
 */
const cacheKeys = new WeakMap<DiffData, string>();

/**
 * Draws every row of the Changes list into `host` as one scrolling view: each row a CodeView item, a
 * placeholder about its height until the page gives its diff, so the scroll bar covers the whole change from the start and a jump never waits
 * for the rows above. Pierre mounts only the items on screen and keeps the first visible line still when an item above changes height.
 */
export function mountChanges(host: HTMLElement, rows: ChangesRowInput[], mount: ChangesMountOptions): ChangesMount {
  let order: ChangesRowInput[] = rows;
  const collapsed = new Set<string>();
  const items = new Map<string, CodeViewDiffItem<undefined>>();
  const bump = (): number => ++lastVersion;
  // A synthetic patch has fixed names, so it always parses.
  const placeholder = (row: ChangesRowInput, lines = placeholderLines(row)): CodeViewDiffItem<undefined> => syntheticItem(row, 'placeholder', '', lines, bump())!;
  const withCollapse = (item: CodeViewDiffItem<undefined>): CodeViewDiffItem<undefined> => ({ ...item, id: item.id, collapsed: collapsed.has(item.id) });
  const listeners: (() => void)[] = [];
  let frame = 0;
  // Asked again, the frame moves to the end of the queue, so it runs after the layout that Pierre queues for its next frame.
  const want = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => listeners.forEach((listener) => listener()));
  };
  let currentLayout = mount.layout;
  let currentWrap = mount.wrap;
  let metrics = hostMetrics(host);
  let lastMetrics = metricsKey(metrics);
  const loadSides = mount.loadSides;
  // Without `loadSides`, as for a merge's remerge diff, which has no whole sides, a patch's unchanged lines stay folded.
  const loadDiffFiles =
    loadSides === undefined
      ? undefined
      : async (fileDiff: FileDiffMetadata) => {
          const path = [...items.values()].find((item) => item.fileDiff === fileDiff)?.id ?? (items.has(fileDiff.name) ? fileDiff.name : undefined);
          const data = path === undefined ? null : await loadSides(path);

          if (data === null || data.patch === null || (data.old === null && data.new === null)) {
            throw new Error(`The whole of ${path ?? fileDiff.name} could not be read.`); // not UI text: an error the diff library catches
          }

          const newFile = { name: data.path, contents: lf(data.new ?? '', data.patch) };

          // Pierre takes a pure rename's new side alone.
          return fileDiff.type === 'rename-pure' ? { oldFile: null, newFile } : { oldFile: { name: data.from ?? data.path, contents: lf(data.old ?? '', data.patch) }, newFile };
        };
  const optionsFor = (layout: 'split' | 'stacked', wrap: boolean, itemMetrics = metrics): CodeViewOptions<undefined, undefined> =>
    ({
      ...options(host, layout, wrap, itemMetrics),
      unsafeCSS: BACKGROUND_CSS + CHANGES_CSS,
      ...(loadDiffFiles === undefined ? {} : { loadDiffFiles }),
      renderHeaderFilenameSuffix: (fileDiff: FileDiffMetadata) => headerSuffix(mount.t, fileDiff, collapsed),
      renderAnnotation: (annotation: { side: 'additions' | 'deletions'; lineNumber: number }, fileDiff: FileDiffMetadata) => {
        const kind = kinds.get(fileDiff);
        const move = kind?.kind === 'diff' ? kind.moves?.find((one) => one.side === annotation.side && one.start - 1 === annotation.lineNumber) : undefined;

        return move === undefined ? undefined : moveRow(mount.t, move, (path, line, side) => mount.onMove?.(path, line, side));
      },
      renderHeaderPrefix: (fileDiff: FileDiffMetadata) => {
        const path = kinds.get(fileDiff)?.path;

        return path === undefined ? null : (mount.headerPrefix?.(path) ?? null);
      },
      renderHeaderMetadata: (fileDiff: FileDiffMetadata) => {
        const path = kinds.get(fileDiff)?.path;

        return path === undefined ? null : (mount.headerMeta?.(path) ?? null);
      },
      onPostRender: (node: HTMLElement, instance: { fileDiff?: FileDiffMetadata }) => {
        const kind = instance.fileDiff === undefined ? undefined : kinds.get(instance.fileDiff);

        node.setAttribute('data-vc-item', kind?.kind ?? 'diff');
      },
      onLineNumberClick: (props: { lineNumber: number; annotationSide?: 'deletions' | 'additions' }, context: { item: { id: string } }) => mount.onLine?.(context.item.id, props.annotationSide === 'deletions' ? 'old' : 'new', props.lineNumber),
      onSelectedLinesChange: (selection: { id: string; range: LineRange } | null) => mount.onSelect?.(selection?.id ?? null, selection?.range ?? null),
    }) as unknown as CodeViewOptions<undefined, undefined>;
  const view = new CodeView<undefined, undefined>(optionsFor(currentLayout, currentWrap, metrics), workers());

  keepAtTop(view);

  const unsubscribe = view.subscribeToScroll(want);
  const resize =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          const next = hostMetrics(host);
          const nextKey = metricsKey(next);

          if (nextKey !== lastMetrics) {
            metrics = next;
            lastMetrics = nextKey;
            view.setOptions(optionsFor(currentLayout, currentWrap, metrics));
          }

          want();
        })
      : null;
  const indexOf = (path: string): number => order.findIndex((row) => row.path === path);
  const top = (index: number): number => view.getTopForItem(order[index]!.path) ?? 0;
  const drawAll = (): void => view.setItems(order.map((row) => items.get(row.path)!));

  for (const row of order) {
    items.set(row.path, withCollapse(placeholder(row)));
  }

  // A click on a file's own header, but not on the page's controls in it, names the file (`onHeader`).
  const headerClick = (event: Event): void => {
    const trail = event.composedPath();

    if (trail.some((one) => one instanceof Element && one.matches('label, input, button, a')) || !trail.some((one) => one instanceof Element && one.hasAttribute('data-diffs-header'))) { // not UI text: a selector
      return;
    }

    const item = view.getRenderedItems().find((one) => trail.includes(one.element));

    if (item !== undefined) {
      mount.onHeader?.(item.id);
    }
  };

  const themed = new AbortController();

  onThemeChange(() => view.setOptions(optionsFor(currentLayout, currentWrap, metrics)), themed.signal);
  view.setup(host);
  resize?.observe(host);
  host.addEventListener('click', headerClick);
  drawAll();

  return {
    setRows(next) {
      const kept = new Set(next.map((row) => row.path));

      for (const path of [...items.keys()].filter((one) => !kept.has(one))) {
        items.delete(path);
        collapsed.delete(path);
      }

      order = next;

      for (const row of order) {
        if (!items.has(row.path)) {
          items.set(row.path, withCollapse(placeholder(row)));
        }
      }

      drawAll();
      want();
    },
    setRow(path, content: RowContent, lines) {
      const row = order.find((one) => one.path === path);

      if (row === undefined) {
        return;
      }

      let item: CodeViewDiffItem<undefined> | null;

      if (content === null) {
        item = placeholder(row, lines);
      } else if ('note' in content) {
        item = syntheticItem(row, 'note', content.note, 1, bump(), content.formatting === true);
      } else {
        const version = bump();
        const cacheKey = cacheKeys.get(content.data) ?? `${path} ${version}`;

        cacheKeys.set(content.data, cacheKey);

        const read = diffItem(content.data, cacheKey) as CodeViewDiffItem<undefined> | null;

        const moves = content.data.moves ?? [];

        if (read !== null) {
          kinds.set(read.fileDiff, { kind: 'diff', path, ...(moves.length === 0 ? {} : { moves }) });
        }

        item =
          read === null
            ? syntheticItem(row, 'note', mount.t('changes.diff.patchUnread.error'), 1, version)
            : { ...read, id: path, version, ...(moves.length === 0 ? {} : { annotations: moves.map((move) => ({ side: move.side, lineNumber: move.start - 1 })) }) };
      }

      if (item !== null) {
        item = withCollapse(item);
        items.set(path, item);
        view.updateItem(item);
        want();
      }
    },
    setCollapsed(path, value) {
      const item = items.get(path);

      if (value) {
        collapsed.add(path);
      } else {
        collapsed.delete(path);
      }

      if (item !== undefined && (item.collapsed === true) !== value) {
        const next = { ...item, collapsed: value, version: bump() };

        items.set(path, next);
        view.updateItem(next);
        want();
      }
    },
    scrollToFile(path) {
      if (items.has(path)) {
        view.scrollTo({ type: 'item', id: path, align: 'start', behavior: 'instant' });
        want();
      }
    },
    current() {
      const range = visibleRange(order.length, top, view.getScrollTop() + 1, 1, view.getScrollHeight());

      return range === null ? null : order[range.first]!.path;
    },
    visible() {
      // Nothing is on screen while the view has no size (a tab not shown yet, or before layout), and never more than the window shows, so a
      // host that grew with its content does not count every row as on screen.
      const height = Math.min(host.clientHeight, typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : host.clientHeight);

      return height <= 0 ? null : visibleRange(order.length, top, view.getScrollTop(), height, view.getScrollHeight());
    },
    onWant(listener) {
      listeners.push(listener);
    },
    heightOf(path) {
      const index = indexOf(path);

      return index === -1 ? undefined : (index + 1 < order.length ? top(index + 1) : view.getScrollHeight()) - top(index);
    },
    hunkStarts(path) {
      const item = items.get(path);

      if (item === undefined || kinds.get(item.fileDiff)?.kind !== 'diff') {
        return [];
      }

      return item.fileDiff.hunks.map((hunk) => (hunk.additionCount > 0 ? { line: hunk.additionStart, side: 'additions' as const } : { line: hunk.deletionStart, side: 'deletions' as const }));
    },
    topLine(path) {
      const element = view.getRenderedItems().find((one) => one.id === path)?.element;
      const below = host.getBoundingClientRect().top + 44;
      const line = [...(element?.shadowRoot?.querySelectorAll<HTMLElement>('[data-line]') ?? [])].find((one) => one.getBoundingClientRect().bottom > below);

      return line === undefined ? null : Number(line.dataset['line']) || null;
    },
    scrollToLine(path, line, side) {
      if (items.has(path)) {
        view.scrollTo({ type: 'line', id: path, lineNumber: line, side, align: 'start', behavior: 'instant' });
        want();
      }
    },
    linesFor(pixels) {
      const { lineHeight, diffHeaderHeight, spacing } = hostMetrics(host);

      // Less the header and the gap after it.
      return Math.max(1, Math.round((pixels - diffHeaderHeight - spacing) / lineHeight));
    },
    set: (layout, wrap) => {
      currentLayout = layout;
      currentWrap = wrap;
      metrics = hostMetrics(host);
      lastMetrics = metricsKey(metrics);
      view.setOptions(optionsFor(layout, wrap, metrics));
      want();
    },
    dispose: () => {
      cancelAnimationFrame(frame);
      host.removeEventListener('click', headerClick);
      themed.abort();
      unsubscribe();
      resize?.disconnect();
      view.cleanUp();
    },
  };
}

/** The view's ID of an intent's heading, or of its part of a file. */
const intentItemId = (intent: number, path?: string): string => (path === undefined ? `intent ${intent}` : `intent ${intent} ${path}`); // not UI text: an ID

/**
 * Draws a grouping's intents into `host` as one scrolling view (operator decision 2026-12-15): each intent's heading, its title as the item's
 * name with its risk after it and its summary as its line, then each of its file parts, drawn from its patch alone with its real line numbers
 * and no unchanged lines to expand; a part with no patch, a binary file's, is a note.
 */
export function mountIntents(host: HTMLElement, intents: readonly Intent[], mount: IntentsMountOptions): IntentsMount {
  let layout = mount.layout;
  let wrap = mount.wrap;
  const row = (path: string, part?: Intent['parts'][number]): ChangesRowInput => ({ path, ...(part?.from === undefined ? {} : { from: part.from }), status: 'M', additions: part?.additions ?? null, deletions: part?.deletions ?? null, binary: part?.patch === null });
  const items = intents.flatMap((intent) => {
    const heading = syntheticItem(row(intent.title), 'note', intent.id === 0 ? mount.t('changes.intent.notGrouped.note') : intent.summary === '' ? ' ' : intent.summary, 1, ++lastVersion);

    if (heading !== null) {
      kinds.set(heading.fileDiff, { kind: 'intent', path: intent.title, intent });
      heading.id = intentItemId(intent.id);
    }

    return [
      heading,
      ...intent.parts.map((part): CodeViewDiffItem<undefined> | null => {
        let fileDiff: FileDiffMetadata | undefined;

        try {
          fileDiff = part.patch === null ? undefined : processFile(part.patch, { isGitDiff: true, cacheKey: `part ${intent.id} ${part.path} ${++lastVersion}` }); // not UI text: a cache key
        } catch {
          fileDiff = undefined;
        }

        const item = fileDiff === undefined ? syntheticItem(row(part.path, part), 'note', part.patch === null ? mount.t('changes.intent.partNoLines.note') : mount.t('changes.intent.partUnread.error'), 1, ++lastVersion) : ({ id: '', type: 'diff', fileDiff } as CodeViewDiffItem<undefined>);

        if (fileDiff !== undefined) kinds.set(fileDiff, { kind: 'diff', path: part.path });
        if (item !== null) item.id = intentItemId(intent.id, part.path);
        return item;
      }),
    ];
  });
  const optionsNow = (): CodeViewOptions<undefined, undefined> =>
    ({
      ...options(host, layout, wrap),
      unsafeCSS: BACKGROUND_CSS + CHANGES_CSS,
      renderHeaderMetadata: (fileDiff: FileDiffMetadata) => {
        const kind = kinds.get(fileDiff);

        return kind?.kind === 'intent' && (kind.intent.risk === 'high' || kind.intent.risk === 'medium') ? riskBadge(mount.t, kind.intent.risk) : null;
      },
      onPostRender: (node: HTMLElement, instance: { fileDiff?: FileDiffMetadata }) => node.setAttribute('data-vc-item', (instance.fileDiff === undefined ? undefined : kinds.get(instance.fileDiff)?.kind) ?? 'diff'),
      onLineNumberClick: (props: { lineNumber: number; annotationSide?: 'deletions' | 'additions' }, context: { item: { fileDiff?: FileDiffMetadata } }) => {
        const kind = context.item.fileDiff === undefined ? undefined : kinds.get(context.item.fileDiff);

        if (kind?.kind === 'diff') mount.onLine?.(kind.path, props.annotationSide === 'deletions' ? 'old' : 'new', props.lineNumber);
      },
    }) as unknown as CodeViewOptions<undefined, undefined>;
  const view = new CodeView<undefined, undefined>(optionsNow(), workers());
  const themed = new AbortController();

  onThemeChange(() => view.setOptions(optionsNow()), themed.signal);
  keepAtTop(view);
  view.setup(host);
  view.setItems(items.filter((item): item is CodeViewDiffItem<undefined> => item !== null));

  return {
    scrollTo(intent, path) {
      view.scrollTo({ type: 'item', id: intentItemId(intent, path), align: 'start', behavior: 'instant' });
    },
    set(nextLayout, nextWrap) {
      [layout, wrap] = [nextLayout, nextWrap];
      view.setOptions(optionsNow());
    },
    dispose() {
      themed.abort();
      view.cleanUp();
    },
  };
}

/** A Medium or High intent's badge in its heading, in the warning or error color. */
function riskBadge(t: Texts['t'], risk: 'medium' | 'high'): HTMLElement {
  const badge = document.createElement('span');

  badge.className = `intent-risk ${risk}`;
  badge.dataset.tip = t('changes.intent.risk.tip');
  badge.textContent = t(risk === 'high' ? 'changes.intent.high.label' : 'changes.intent.medium.label');
  return badge;
}
