// The file view of the Changes and Files tabs: a file at a line under the tab's bar, its head on
// the bar, its code through the diff viewer, and Markdown, pictures and PDFs drawn by the page.
import type { ComponentChildren, RefObject, VNode } from 'preact';
import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import type { Markup } from '../markdown/markdown.js';
import type { ChangesList } from '@volant/shared/routes/changeRoutes';
import { FILE_RAW } from '@volant/shared/routes/changeRoutes';
import { routeUrl } from '../connection/call.js';
import { rendererOf } from './fileRenderers.js';
import { CodeView, diffLoader, FileBody, FileHead } from './fileView.js';
import { openMarkdownWindow } from './markdownWindow.js';
import { copyText } from '../shell/clipboard.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { useReadDelay } from '../shell/readDelay.js';
import { worktreeMarkdown } from '../changes/changesMarkdown.js';
import type { LineRange, DiffModule } from '../diff/types.js';
import { fileKind, fileAt, fileNote, rangeQuery } from './repositoryModel.js';
import type { FileOpen } from './repositoryModel.js';
import { versioned } from './localLinks.js';
import type { PageKey } from '../connection/environment.js';

/** Diff | File, in a file view whose file is a side of a change row the list shows: Diff goes to that row's diff. */
export function FileToggle({ onDiff }: { onDiff: () => void }): VNode {
  return (
    <span class="file-toggle" role="group" aria-label="Show">
      <button type="button" data-action="file-diff" aria-pressed="false" data-tip="Show this file's diff" onClick={onDiff}>
        Diff
      </button>
      <button type="button" aria-pressed="true" disabled>
        File
      </button>
    </span>
  );
}

/** Diff, in the Files tab's view of a changed file: shows that file's diff in the Changes tab, the file staying in the Files tab for the way back. */
export function DiffButton({ onDiff }: { onDiff: () => void }): VNode {
  return (
    <button class="icon" type="button" data-action="file-diff" data-tip="Show this file's diff in Changes" aria-label="Show this file's diff in Changes" onClick={onDiff}>
      <span class="codicon codicon-diff" aria-hidden="true"></span>
    </button>
  );
}

/** Open in tab, in the Files tab's view of a file: opens it in a file tab of its own. */
export function OpenTabButton({ onOpen }: { onOpen: () => void }): VNode {
  return (
    <button class="icon" type="button" data-action="file-open-tab" data-tip="Open in tab" aria-label="Open in tab" onClick={onOpen}>
      <span class="codicon codicon-go-to-file" aria-hidden="true"></span>
    </button>
  );
}

/** Lines selected in a tab's file view or in one file's diff, which Quote puts in the message. */
export type FileSelection = { readonly path: string; readonly range: LineRange; readonly in: 'file' | 'diff' } | null;

/** Where a file view's pictures are read: the page key, the worktree and its `file-raw` route, the work item's or the browser's. */
export interface RawPlace {
  /** Null before the page has a key, when no file has been read to show. */
  readonly key: PageKey | null;
  readonly wt: string;
  readonly route: typeof FILE_RAW;
  /** The browser's own base, which its reads name (`Repository.base`); null in a work item. */
  readonly base?: string | null;
}

/** `file-raw`'s address for a path of the file view's revision. */
function rawUrl(place: RawPlace, file: FileOpen, path: string): string {
  return place.key === null ? '' : routeUrl(place.route, place.key, { wt: place.wt, path, side: file.side, ...rangeQuery(file.range, place.base ?? null) });
}

/** One of the caller's tools as a row of File actions (⋯), as Open in tab; `phone` for a row only a phone lists, its tool being on the bar elsewhere, as Show diff for Diff. */
export interface FileMenuItem {
  readonly action: string;
  readonly icon: string;
  readonly label: string;
  readonly phone?: boolean;
  run(): void;
}

/** What a file view's head does: Quote the selected lines, switch a Markdown file between its source and its preview, and Wrap. */
export interface FileHeadHandlers {
  quote(): void;
  source(): void;
  wrap(): void;
}

/** The phone's ⋯ menu hangs under the bar, where its CSS puts it. */
const underBar = (): void => undefined;

/**
 * The bar's part for the file shown: the file viewer's head (`FileHead`), with its path and line and the revision after them, then Quote
 * while lines are selected, the tab's own controls (`extra`: Diff | File for a side of a listed change row; Diff for a changed file on disk and
 * Open in tab), a Markdown file's Source, Wrap, Copy path and Open in new window. With under 560 px for all of it, those after Diff fold into
 * File actions (⋯), which holds the tab's own rows (`menu`) too. On a phone they always do, with `extra`, and the name keeps the row, its path
 * in its tooltip (changes.css).
 */
export function RepositoryFileHead({ file, list, rootPath, quoteSelected, extra, menu = [], wrapped, place, handlers }: { file: FileOpen; list: ChangesList | null; rootPath: string; quoteSelected: boolean; extra: ComponentChildren; menu?: readonly FileMenuItem[]; wrapped: boolean; place: RawPlace; handlers: FileHeadHandlers }): VNode {
  const entry = file.entry;
  const kind = entry.state === 'ok' && fileNote(entry) === null ? fileKind(entry.data) : null;
  const renderer = kind === null ? null : rendererOf(kind);
  const at = fileAt(list === null ? null : { ...list, from: file.range.from, to: file.range.to }, file.side);
  const code = renderer?.code === true || (renderer?.source === true && file.source);
  const root = rootPath.replaceAll('\\', '/').replace(/\/$/, '');
  const raw = entry.state === 'ok' && renderer?.raw === true ? versioned(rawUrl(place, file, file.path), entry.version) : null;
  const full = root === '' ? file.path : `${root}/${file.path}`;
  const title = file.path.slice(file.path.lastIndexOf('/') + 1);
  const row = (action: string, icon: string, label: string, run: (event: MouseEvent) => void, close: () => void, pressed?: boolean, phone?: boolean) => (
    <MenuRow check={pressed === undefined ? undefined : 'box'} checked={pressed} icon={pressed === undefined ? icon : undefined} label={label} action={action} data={{ 'data-phone': phone === true ? '' : undefined }} onClick={(event) => {
      run(event);
      // A check row toggles its setting and leaves the menu open (operator decision 2026-12-15).
      if (pressed === undefined) close();
    }} />
  );

  return (
    <span class="changes-file-head">
      <FileHead
        kind={kind}
        title={title}
        path={file.path}
        pathTitle={full}
        line={file.line}
        at={at}
        quote={code && quoteSelected ? { action: 'diff-quote', onClick: handlers.quote } : null}
        extra={extra}
        source={renderer?.source === true ? { on: file.source, action: 'file-source', onClick: handlers.source } : null}
        wrap={code ? { on: wrapped, action: 'changes-wrap', className: 'icon changes-file-wrap', onClick: handlers.wrap } : null}
        open={kind === 'markdown' && !code ? 'window' : raw === null ? null : { href: raw }}
      />
      <MenuButton as="span" anchor="file-more-anchor" place={underBar} closeOn={file.path} look="icon" class="file-more" action="file-more" name="File actions" title="File actions" icon="ellipsis">
        {(close) => (
          <div class="glass changes-menu file-more-menu" role="menu" aria-label="File actions">
            {menu.map((item) => row(item.action, item.icon, item.label, item.run, close, undefined, item.phone))}
            {renderer?.source === true ? row('file-source', 'code', file.source ? 'Show the preview' : 'Show the source', handlers.source, close) : null}
            {code ? row('changes-wrap', 'word-wrap', 'Wrap long lines', handlers.wrap, close, wrapped) : null}
            {row('viewer-copy-path', 'copy', 'Copy path', () => void copyText(full), close)}
            {kind === 'markdown' && !code
              ? row('artifact-window', 'link-external', 'Open in new window', (event) => openMarkdownWindow(event.currentTarget as HTMLElement), close)
              : raw === null
                ? null
                : <MenuRow href={raw} icon="link-external" label="Open in new window" action="file-open-window" onClick={() => close()} />}
          </div>
        )}
      </MenuButton>
    </span>
  );
}

export interface FileOverlayProps {
  file: FileOpen;
  /** Whether long lines wrap in the view now. */
  wrap: boolean;
  /** The tab's bar, under which the view lies. */
  bar: RefObject<HTMLElement | null>;
  /** Where its pictures are read. */
  place: RawPlace;
  loadDiff(): Promise<DiffModule | null>;
  /** Lines selected in the file, or the selection cleared. */
  select(range: LineRange | null): void;
}

/**
 * The file view under the bar while a file shows. The file has no header of its own: the bar shows its name, the line after it and its tools
 * (`RepositoryFileHead`). Code goes through the diff viewer's file view; Markdown, pictures and PDFs are drawn by the page, in a view of their
 * own for each place of the file, so it keeps where it is scrolled across versions.
 */
export function FileOverlay(props: FileOverlayProps): VNode {
  const { file, wrap, place: raws } = props;
  const overlay = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const load = useMemo(() => diffLoader(() => latest.current.loadDiff()), []);

  latest.current = props;

  // The file view lies under the bar, which stays in reach: the worktree chip, the way back and Wrap work from it while a file shows.
  useLayoutEffect(() => {
    overlay.current!.style.top = `${props.bar.current?.offsetHeight ?? 0}px`;
  });

  const place = `${file.side} ${file.path} ${file.range.from} ${file.range.to} ${file.line ?? ''}`;
  const note = fileNote(file.entry);
  const entry = file.entry;
  const loading = entry.state === 'loading';
  const showLoading = useReadDelay(loading, place);
  let view: VNode;

  if (note !== null || entry.state !== 'ok') {
    view = (
      <div class="diff-host file-view">
        {loading && !showLoading ? null : <p class="empty">{note ?? 'Reading the file…'}</p>}
      </div>
    );
  } else {
    const kind = fileKind(entry.data);
    const renderer = rendererOf(kind);

    if (renderer.code === true || (renderer.source === true && file.source)) {
      view = (
        <CodeView
          key={`${place} code`}
          input={{ place: `${place} code`, version: entry.version, path: file.path, side: file.side, contents: entry.data.contents ?? '', line: file.line, wrap, header: false, onSelect: (range) => latest.current.select(range) }}
          wrapper={null}
          load={load}
        />
      );
    } else {
      const name = file.path.slice(file.path.lastIndexOf('/') + 1);
      const html: Markup | undefined = kind === 'markdown' ? worktreeMarkdown(file.path, entry.data.contents ?? '', (path) => versioned(rawUrl(raws, file, path), entry.version)) : undefined;
      const raw = renderer.raw === true ? versioned(rawUrl(raws, file, file.path), entry.version) : undefined;

      view = (
        <div class="file-page" key={place} data-version={entry.version}>
          <FileBody kind={kind} name={name} html={html} rawUrl={raw} />
        </div>
      );
    }
  }

  return (
    <div class="file-overlay" ref={overlay}>
      {view}
    </div>
  );
}
