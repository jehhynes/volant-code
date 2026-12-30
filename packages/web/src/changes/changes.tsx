// The Changes tab: the open conversation's worktree changes from its merge base to disk,
// every changed file's diff in one scrolling tab at the end of the tab strips, drawn by the diff viewer the page
// loads on first use, which reads only the files near the view, under a bar with a Go to menu, named by the file count, to go to a file, a
// range menu that picks what the list compares: every change since the base, the uncommitted changes, one commit, or two points.
import { TabLabel } from '../tabs/strip.js';
import { STATUS_KEYS } from '../files/repositoryTree.js';
import type { PlainKey } from '@volant/shared/language/texts';
import type { ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { validBaseName } from '@volant/domain/git/baseName';
import { t } from '../language/pageTexts.js';
import { RichText } from '../language/richText.js';
import { FileIcon } from '../files/fileIcons.js';
import { handlersContext } from '../shell/handlersContext.js';
import { MenuButton, MenuRow, iconOf, useMenuMark } from '../shell/menu.js';
import { DelayedRead } from '../shell/readDelay.js';
import { ALL_CHANGES, OUTGOING, UNCOMMITTED, rangeOf } from '../files/repositoryModel.js';
import { branchName, commitCount, mergeAlone, rangeKind, rangeLabel, rangeTitle } from './rangeModel.js';
import type { ComparePoint, RangeKind } from './rangeModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';
import type { ChangeRow, ChangesList, ChangeStage, ChangeStatus, CommitInfo, DiffData, StackData } from '@volant/shared/routes/changeRoutes';


/** What the Changes tab's strip and bar draw: the list as last read, a read on its way or why one failed, and the tab. */
export interface ChangesView {
  readonly list: ChangesList | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** The work item the list was read for. */
  readonly for: string | null;
  /** Whether the Changes tab was opened since the page came to the conversation: its list is read again when a turn ends. */
  readonly tab: boolean;
  /** Whether the Changes tab leaves out the files ticked viewed. */
  readonly hideViewed: boolean;
  /** What the list and the tab compare, every change since the base until the operator picks another; it lasts until the page leaves the conversation. */
  readonly range: ChangeRange;
  /** Whether the diffs ignore whitespace (`ws=ignore`) and blank lines (`ws=blank`). */
  readonly ignoreSpace: boolean;
  readonly ignoreBlank: boolean;
  /** Whether the diffs mark moved code, and whether a diff read says the range was too large to look for it. */
  readonly markMoves: boolean;
  readonly movesLarge: boolean;
  /** The picker of what to compare a commit or base with, open under the bar: the point chosen first and the picker's filter. */
  readonly compare: { readonly point: string; readonly query: string } | null;
}

export const newChanges = (): ChangesView => ({ list: null, loading: false, error: null, for: null, tab: false, hideViewed: false, range: ALL_CHANGES, ignoreSpace: false, ignoreBlank: false, markMoves: true, movesLarge: false, compare: null });

const STAGE_KEYS: Record<ChangeStage, PlainKey> = { committed: 'changes.stage.committed.label', staged: 'changes.stage.staged.label', working: 'changes.stage.unstaged.label', untracked: 'changes.stage.untracked.label' };

/** A row's tooltip: its path, the path it was renamed from, its status and the stages that changed it. */
export function rowTitle(row: ChangeRow): string {
  const stages = row.stages.map((stage) => t(STAGE_KEYS[stage]));
  const said = stages.length === 0 ? '' : ` · ${stages.join(', ')}`;

  return `${row.from === undefined ? row.path : `${row.from} → ${row.path}`}\n${t(STATUS_KEYS[row.status])}${said}`;
}

/** How many files are ticked viewed, and the lines added and deleted over every row. */
function totals(list: ChangesList): { viewed: number; additions: number; deletions: number } {
  return list.rows.reduce((sum, row) => ({ viewed: sum.viewed + (row.viewed === true ? 1 : 0), additions: sum.additions + (row.additions ?? 0), deletions: sum.deletions + (row.deletions ?? 0) }), { viewed: 0, additions: 0, deletions: 0 });
}

/** How many files a list has, uncommitted ones when it has those alone. */
const filesText = (list: ChangesList): string => t(rangeKind(rangeOf(list), list.commits, list.base) === 'uncommitted' ? 'changes.filesUncommitted.label' : 'changes.files.label', { count: list.total });

/** Whether a read list has a row not ticked viewed, which marks the Changes tab, or More while it holds the tab, with the unread dot. */
export const changesUnviewed = (changes: ChangesView): boolean => changes.list?.rows.some((row) => row.viewed !== true) === true;

/**
 * The Changes tab, the strip's one Changes item, first after Agent (tabs.ts): once the list was read, the unread dot on its icon's corner while a
 * changed file is not ticked viewed, and how many are in its name and tooltip. Choosing it opens the diffs; it has no close mark, as the other fixed tabs have none.
 */
export function changesTab(changes: ChangesView, shown: boolean, open: () => void): VNode {
  const list = changes.list;
  const viewed = list === null ? 0 : totals(list).viewed;
  const kind = rangeKind(changes.range, list?.commits ?? [], list?.base ?? null);
  const compared = kind === 'all' ? t('changes.tab.all.tip') : kind === 'uncommitted' ? t('changes.tab.uncommitted.tip') : t('changes.tab.range.tip', { range: rangeTitle(changes.range, list?.commits ?? [], list?.base ?? null) });
  // A list cut short holds only the first rows, so its counts say so; the rows left out are not known viewed or not.
  const files = list === null ? '' : t(kind === 'uncommitted' ? 'changes.filesUncommitted.label' : 'changes.files.label', { count: list.total });
  const counts = list === null ? null : list.rows.length < list.total ? t('changes.viewedFirst.status', { viewed, shown: list.rows.length, files }) : t('changes.viewed.status', { viewed, files });
  const intents = t('changes.intents.label', { count: list?.grouped?.intents ?? 0 });
  const grouped = list?.grouped === undefined ? null : list.grouped.high > 0 ? t('changes.tab.groupedHigh.tip', { intents, high: list.grouped.high }) : t('changes.tab.grouped.tip', { intents });
  const title = [compared, counts, grouped].filter((line) => line !== null).join('\n');

  return (
    <button class="tab-open changes-tab" type="button" role="tab" data-action="diff-tab" onClick={open} aria-selected={shown} tabindex={shown ? 0 : -1} data-tip={title} aria-label={counts === null ? t('common.tab.changes.label') : t('changes.tab.name.label', { viewed: counts })}>
      <span class="codicon codicon-diff-multiple" aria-hidden="true"></span>
      {changesUnviewed(changes) ? <span class="unread-dot" aria-hidden="true"></span> : null}
      <TabLabel label={t('common.tab.changes.label')} />
    </button>
  );
}

function Counts({ row }: { row: ChangeRow }) {
  if (row.binary) {
    return <span class="change-counts">{t('changes.binary.label')}</span>;
  }

  return (
    <span class="change-counts">
      {row.additions === null ? null : <span class="added">+{row.additions}</span>}
      {row.deletions === null || row.deletions === 0 ? null : <span class="deleted">−{row.deletions}</span>}
    </span>
  );
}

/** What the Changes tab's bar and its menus do. */
export interface ChangesBarHandlers {
  /** The way back from a file shown over the diffs. */
  back(): void;
  /** Shows a changed file's diff, from the Go to menu. */
  open(path: string): void;
  /** Ticks a file viewed, or clears its tick. */
  viewed(path: string): void;
  hideViewed(): void;
  /** Collapses every file, or expands every file. */
  collapseAll(collapse: boolean): void;
  wrap(): void;
  refresh(): void;
  layout(choice: 'auto' | 'split' | 'stacked'): void;
  whitespace(): void;
  blankLines(): void;
  moves(): void;
  commitDate(): void;
  /** The Compare picker closed, its filter changed, and a point was picked in it. */
  compareClose(): void;
  compareFilter(query: string): void;
  comparePick(point: string): void;
  /** A range chosen in the range menu, and Compare… there, which opens the Compare picker from HEAD. */
  chooseRange(range: ChangeRange): void;
  compareFromHead(): void;
  /** The view's base chosen in the range menu, by its full ref or as typed; null for the repository's. */
  setBase(base: string | null): void;
  /** Group by Files or Intent, and Group or Regroup; absent where changes are not grouped: another range than All changes, or the browser. */
  groupBy?(choice: 'files' | 'intent'): void;
  group?(): void;
}

export const ChangesBarHandlersContext = handlersContext<ChangesBarHandlers>("The Changes tab's bar");

/** A file's Viewed tick, as on a pull request: ticked at the content it had, cleared when that changes. */
function ViewedBox({ row }: { row: ChangeRow }): VNode | null {
  const handlers = ChangesBarHandlersContext.use();

  // The browser's rows carry no tick: ticks are a work item's.
  return row.viewed === undefined ? null : (
    <label class="change-viewed" data-tip={t(row.viewed === true ? 'changes.viewedTick.tip' : 'changes.viewedTick.mark.tip')}>
      <input type="checkbox" data-action="diff-viewed" data-path={row.path} checked={row.viewed === true} aria-label={t('changes.viewedTick.file.label', { file: row.path })} onClick={() => handlers.viewed(row.path)} />
    </label>
  );
}

function Row({ row, close }: { row: ChangeRow; close: () => void }): VNode {
  const slash = row.path.lastIndexOf('/');
  const name = row.path.slice(slash + 1);
  const dir = slash === -1 ? '' : row.path.slice(0, slash);
  const handlers = ChangesBarHandlersContext.use();

  return (
    <li class={`change-item${row.viewed === true ? ' viewed' : ''}`}>
      <button class={`change-row status-${row.status}`} type="button" data-action="diff-open" data-path={row.path} data-tip={rowTitle(row)} onClick={() => {
        close();
        handlers.open(row.path);
      }}>
      <FileIcon path={row.path} />
      <span class={`change-name${row.status === 'D' ? ' deleted' : ''}`}>{name}</span>
      <span class="change-dir">{dir}</span>
      <Counts row={row} />
      <span class="change-status" aria-label={t(STATUS_KEYS[row.status])}>
        {row.status}
      </span>
      </button>
      <ViewedBox row={row} />
    </li>
  );
}

/** What Go to's menu starts with and its tooltip says: how many files, uncommitted ones when the list has those alone, the lines added and deleted, and a first cut when the worktree has more than the server lists; the tab's badge counts the viewed ones. */
export function listNote(list: ChangesList): string {
  const files = filesText(list);
  const { additions, deletions } = totals(list);
  const lines = ` · +${additions} −${deletions}`;

  return list.shown < list.total ? `${t('changes.filesShown.label', { shown: list.shown, files })}${lines}` : `${files}${lines}`;
}

/** Go to's tooltip: the lines added and deleted, after the files shown of all when the list holds only some; Go to names the count itself. */
function goToTip(list: ChangesList): string {
  const { additions, deletions } = totals(list);

  const uncommitted = rangeKind(rangeOf(list), list.commits, list.base) === 'uncommitted' ? `${t('changes.range.uncommitted.label')} · ` : '';

  return `${t('changes.goTo.tip')}\n${list.shown < list.total ? listNote(list) : `${uncommitted}+${additions} −${deletions}`}`;
}

/** The tooltip of Go to's summary: what the list compares. */
export function listBase(list: ChangesList): string {
  return rangeTitle(rangeOf(list), list.commits, list.base);
}

/** What the Go to menu and the Changes tab say when the list has no rows. */
export function emptyNote(list: ChangesList): string {
  const range = rangeOf(list);
  const kind = rangeKind(range, list.commits, list.base);

  return kind === 'uncommitted'
    ? t('changes.none.uncommitted.empty')
    : kind === 'commit'
      ? mergeAlone(range, list.commits, list.base)
        ? t('changes.none.merge.empty')
        : t('changes.none.commit.empty')
      : kind === 'compare'
        ? t('changes.none.compare.empty')
        : list.base === null
          ? t('changes.none.noBase.empty')
          : t('changes.none.all.empty');
}

/** The Go to menu's rows, or why there are none. */
function GoToMenu({ changes, close }: { changes: ChangesView; close: () => void }): VNode {
  const list = changes.list;
  let body: ComponentChildren;

  if (changes.error !== null) {
    body = <p class="changes-empty error">{changes.error}</p>;
  } else if (list === null) {
    body = <DelayedRead class="changes-empty">{t('changes.reading.status')}</DelayedRead>;
  } else if (list.rows.length === 0) {
    body = <p class="changes-empty">{emptyNote(list)}</p>;
  } else {
    body = (
      <ul class="changes-rows" aria-label={t('changes.list.label')}>
        {list.rows.map((row) => (
          <Row row={row} close={close} />
        ))}
      </ul>
    );
  }

  // The menu starts with the summary: the file count and the lines added and deleted.
  return (
    <div class="glass changes-menu">
      {list === null || changes.error !== null ? null : (
        <p class="changes-goto-head" data-tip={listBase(list)}>
          {listNote(list)}
        </p>
      )}
      {body}
    </div>
  );
}

/** What Go to says in place of its name: how many files the list has. */
export function goToCount(list: ChangesList): string {
  return t('changes.files.label', { count: list.total });
}

/** The bar's menus hang under the bar, where its CSS puts them. */
const inBar = (): void => undefined;

const RANGE_ICONS: Record<RangeKind, string> = { all: 'diff-multiple', outgoing: 'cloud-upload', uncommitted: 'diff-modified', commit: 'git-commit', compare: 'git-compare' };

/** The key of where a base came from, as the range menu says it. */
const SOURCE_KEYS = { view: 'changes.base.view.note', repository: 'changes.base.repository.note', default: 'changes.base.default.note' } as const;

/** A branch the Change base list offers: its full ref, which the view's base is set to, its name, and what it is to this branch. */
interface BaseChoice {
  full: string;
  name: string;
  sub: string;
}

/** The branches Change base offers: remote ones, then local ones, each with what it is to this branch. */
export function baseChoices(stack: StackData | null): BaseChoice[] {
  if (stack === null) {
    return [];
  }

  const stacked = new Set(stack.links.filter((link) => link.relation === 'below').map((link) => link.name));
  const sub = (name: string, local: boolean): string =>
    [name === stack.main.repository ? t('changes.base.repository.note') : null, stacked.has(branchName(name, local ? [name] : [])) ? t('changes.base.stacked.note') : null, local ? t('changes.base.local.note') : null].filter((one) => one !== null).join(' · ');

  return [...stack.refs.remote.map((name) => ({ full: `refs/remotes/${name}`, name, sub: sub(name, false) })), ...stack.refs.local.map((name) => ({ full: `refs/heads/${name}`, name, sub: sub(name, true) }))];
}

/** The most branches Change base lists at once; the filter finds the rest, and a name typed whole can be used as it is. */
const BASE_ROWS = 200;

/**
 * The range menu under the range button: All changes, Outgoing while the branch has an upstream or none yet, Uncommitted and Compare…, then
 * the base with where it came from and Change base for this view…, which replaces the list in place with a filter and the branches.
 */
function RangeMenu({ changes, tree, close }: { changes: ChangesView; tree: BarTree; close: () => void }): VNode {
  const [step, setStep] = useState<'ranges' | 'base'>('ranges');
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);
  const handlers = ChangesBarHandlersContext.use();
  const list = changes.list;
  const stack = tree.stack ?? null;
  const upstream = stack?.upstream ?? null;
  const baseRef = stack?.main.ref ?? list?.baseRef.ref ?? null;
  const local = stack?.refs.local ?? [];
  const base = baseRef === null ? t('changes.base.the.label') : branchName(baseRef, local);
  const commits = list?.commits.length ?? null;
  const then = (act: () => void) => () => {
    close();
    act();
  };

  useLayoutEffect(() => {
    if (step === 'base') filter.current?.focus();
  }, [step]);

  if (step === 'base') {
    const needle = query.trim().toLowerCase();
    const all = baseChoices(stack);
    const shown = (needle === '' ? all : all.filter((one) => `${one.name} ${one.sub}`.toLowerCase().includes(needle))).slice(0, BASE_ROWS);
    const typed = query.trim();
    const typedNew = typed !== '' && validBaseName(typed) && !all.some((one) => one.name === typed);
    const view = list?.baseRef.source === 'view' || stack?.main.source === 'view';

    return (
      // Esc steps back to the ranges, as the back row does, rather than closing the menu.
      <div class="glass changes-menu range-menu base-step" role="menu" aria-label={t('changes.base.forView.label')} onKeyDown={(event) => event.key === 'Escape' && (event.preventDefault(), event.stopPropagation(), setQuery(''), setStep('ranges'))}>
        <MenuRow action="range-base-back" lead={iconOf('arrow-left')} label={t('changes.base.forView.label')} onClick={() => setStep('ranges')} />
        <input class="compare-filter" type="text" data-base-filter value={query} placeholder={t('changes.base.filter.placeholder')} aria-label={t('changes.base.filter.placeholder')} spellcheck={false} ref={filter} onInput={(event) => setQuery(event.currentTarget.value)} />
        <div class="compare-list">
          <MenuRow check="radio" checked={!view} action="range-base-repository" lead={iconOf('discard')} label={t('changes.base.useRepository.label')} note={stack?.main.repository ?? list?.baseRef.repository ?? t('changes.base.none.label')} onClick={then(() => handlers.setBase(null))} />
          {typedNew ? <MenuRow action="range-base-typed" lead={iconOf('git-branch')} label={t('changes.base.useTyped.label', { branch: typed })} onClick={then(() => handlers.setBase(typed))} /> : null}
          {shown.length === 0 && !typedNew ? <p class="changes-empty">{t('changes.noMatch.empty')}</p> : null}
          {shown.map((one) => {
            const current = view && stack?.main.ref === one.name;

            return <MenuRow check="radio" checked={current} action="range-base-pick" data={{ 'data-ref': one.full }} lead={iconOf('git-branch')} label={one.name} note={one.sub} onClick={then(() => handlers.setBase(one.full))} />;
          })}
        </div>
      </div>
    );
  }

  const kind = rangeKind(changes.range, list?.commits ?? [], list?.base ?? null);
  const option = (action: string, range: ChangeRange, icon: string, label: string, sub: string, checked: boolean) => (
    <MenuRow check="radio" checked={checked} action={action} lead={iconOf(icon)} label={label} note={sub} onClick={then(() => handlers.chooseRange(range))} />
  );
  const sinceBase = `${t('changes.since.note', { point: base })}${commits === null ? '' : ` · ${commitCount(commits, list?.commitsMore === true)}`}`;
  const outgoing = upstream === null || upstream.state === 'gone' ? null : upstream.state === 'none' || upstream.state === 'base' ? sinceBase : `${t('changes.since.note', { point: upstream.ref })}${upstream.ahead === null ? '' : ` · ${commitCount(upstream.ahead)}`}`;
  const uncommitted = tree.uncommitted ?? null;
  const [branch, remote] = baseRef === null ? [t('changes.base.none.label'), ''] : local.includes(baseRef) || !baseRef.includes('/') ? [baseRef, ''] : [baseRef.slice(baseRef.indexOf('/') + 1), baseRef.slice(0, baseRef.indexOf('/'))];
  const source = stack?.main ?? list?.baseRef ?? null;

  return (
    <div class="glass changes-menu range-menu" role="menu" aria-label={t('changes.range.menu.label')}>
      {/* A commit or two points, which no row names, in full above the rows: the bar's button cuts a commit's subject. */}
      {kind === 'commit' || kind === 'compare' ? <p class="changes-goto-head range-head">{rangeTitle(changes.range, list?.commits ?? [], list?.base ?? null, stack)}</p> : null}
      {option('range-all', ALL_CHANGES, RANGE_ICONS.all, t('changes.range.all.label'), sinceBase, kind === 'all')}
      {outgoing === null ? null : option('range-outgoing', OUTGOING, RANGE_ICONS.outgoing, t('changes.range.outgoing.label'), outgoing, kind === 'outgoing')}
      {option('range-uncommitted', UNCOMMITTED, RANGE_ICONS.uncommitted, t('changes.range.uncommitted.label'), uncommitted === null ? '' : t('changes.files.label', { count: uncommitted.total }), kind === 'uncommitted')}
      <div class="menu-separator" role="separator"></div>
      <MenuRow action="range-compare" lead={iconOf('git-compare')} label={t('changes.range.compare.label')} onClick={then(handlers.compareFromHead)} />
      <div class="menu-label">{t('changes.base.label')}</div>
      {/* The base, a row that shows it rather than one to choose. */}
      <div class="menu-row base-row">
        <span class="menu-gutter" aria-hidden="true"></span>
        {iconOf('git-branch')}
        <span class="title">
          <b>{branch}</b> {remote}
        </span>
        <span class={`menu-note${source?.missing === undefined ? '' : ' warn'}`}>{source?.missing === undefined ? t(SOURCE_KEYS[source?.source ?? 'default']) : t('changes.base.missing.note', { branch: source.missing })}</span>
      </div>
      <MenuRow action="range-change-base" lead={iconOf('edit')} label={t('changes.base.change.label')} onClick={() => setStep('base')} />
    </div>
  );
}

/** What the bar shows beside the list: the worktree chip, which shows and hides the tree, the file shown over the diffs, the Compare picker's points while it is open, and this device's choices. */
export interface BarTree {
  /** The worktree chip, which shows and hides the tree; null while the tree is pinned. */
  chip: ComponentChildren;
  /** A file shows over the diffs, which the bar's back closes. */
  fileOpen: boolean;
  /** The file shown, after the way back: the file viewer's head (`FileHead`). */
  file?: ComponentChildren;
  compare: { label: string; points: ComparePoint[] } | null;
  /** The stack read, which names the upstream and the base, and the uncommitted changes, which the range menu counts. */
  stack?: StackData | null;
  uncommitted?: ChangesList | null;
  layout: 'auto' | 'split' | 'stacked';
  /** Commits show their committer dates rather than their author dates. */
  useCommitterDate?: boolean;
  /** This device's Group by, and All changes' grouping: stored (`ready`) or on its way; absent where changes are not grouped. */
  intents?: { groupBy: 'files' | 'intent'; ready: boolean; running: boolean };
}

/** The Compare picker under the bar: every other commit and base of the branch, filtered as typed; choosing one shows the changes between them. */
function CompareMenu({ query, label, points, goTo }: { query: string; label: string; points: ComparePoint[]; goTo: { readonly current: HTMLElement | null } }): VNode {
  const needle = query.trim().toLowerCase();
  const shown = needle === '' ? points : points.filter((one) => `${one.label} ${one.sub}`.toLowerCase().includes(needle));
  const handlers = ChangesBarHandlersContext.use();
  const filter = useRef<HTMLInputElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(handlers);

  latest.current = handlers;

  useMenuMark(true);
  // The picker opens with its filter focused, and closes on a press outside it or when the page's window loses the focus.
  useLayoutEffect(() => {
    filter.current?.focus();

    const press = (event: Event): void => {
      if (!(event.target instanceof Node && element.current?.contains(event.target) === true)) latest.current.compareClose();
    };
    const blur = (): void => latest.current.compareClose();

    document.addEventListener('pointerdown', press);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', press);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // Escape closes it and gives the focus to Go to.
  const keyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    handlers.compareClose();
    goTo.current?.focus();
  };

  // The focus moving out of it closes it, and stays where it went.
  const focusOut = (event: FocusEvent): void => {
    if (event.relatedTarget instanceof Node && element.current?.contains(event.relatedTarget) !== true) handlers.compareClose();
  };

  return (
    <div class="glass changes-menu compare-menu" role="dialog" aria-label={t('changes.compare.label', { point: label })} ref={element} onKeyDown={keyDown} onFocusOut={focusOut}>
      <div class="compare-head">
        <span>
          <RichText text={t('changes.compare.head.label', { point: label })} bold={(part) => <strong>{part}</strong>} />
        </span>
        <button type="button" class="icon compare-close" data-tip={t('common.close.label')} aria-label={t('common.close.label')} data-action="compare-close" onClick={() => handlers.compareClose()}>
          <span class="codicon codicon-close" aria-hidden="true"></span>
        </button>
      </div>
      <input class="compare-filter" type="text" data-compare-filter value={query} placeholder={t('changes.compare.filter.placeholder')} aria-label={t('changes.compare.filter.placeholder')} spellcheck={false} ref={filter} onInput={(event) => handlers.compareFilter(event.currentTarget.value)} />
      <div class="compare-list" role="listbox" aria-label={t('changes.compare.list.label')}>
        {shown.length === 0 ? <p class="changes-empty">{t('changes.noMatch.empty')}</p> : null}
        {shown.map((one) => (
          <MenuRow option icon={one.kind === 'branch' ? 'git-branch' : 'git-commit'} label={one.label} note={one.valid ? one.sub : t('changes.compare.offLine.note')} action="tree-compare-pick" data={{ 'data-point': one.point }} disabled={!one.valid} onClick={() => handlers.comparePick(one.point)} />
        ))}
      </div>
    </div>
  );
}

/** View options' Group by: Files or Intent, and while Intent, Group or Regroup, which a stored grouping marks Ready. */
function GroupBy({ intents, close }: { intents: NonNullable<BarTree['intents']>; close: () => void }): VNode {
  const handlers = ChangesBarHandlersContext.use();
  const radio = (action: string, checked: boolean, label: string, onClick: () => void, note?: string) => <MenuRow check="radio" checked={checked} action={action} label={label} note={note} onClick={onClick} />;
  const intent = intents.groupBy === 'intent';

  return (
    <>
      <div class="menu-heading">{t('changes.group.menuHead')}</div>
      {radio('changes-group-files', !intent, t('changes.group.files.label'), () => handlers.groupBy?.('files'))}
      {radio('changes-group-intent', intent, t('changes.group.intent.label'), () => handlers.groupBy?.('intent'), intents.running ? t('changes.group.running.status') : intents.ready ? t('changes.group.ready.status') : undefined)}
      {intent ? <MenuRow action="changes-group" icon="sparkle" disabled={intents.running} label={t(intents.ready ? 'changes.group.again.label' : 'changes.group.group.label')} title={t(intents.ready ? 'changes.group.again.tip' : 'changes.group.group.tip')} onClick={() => (close(), handlers.group?.())} /> : null}
    </>
  );
}

/**
 * View options, at the bar's end: Hide viewed files, Wrap long lines, Collapse all and Expand all, the layout, then Ignore whitespace, Ignore
 * blank lines, Mark moved code and which date commits show, and Refresh last, as the list reads itself again when the worktree's files change.
 */
function MoreMenu({ changes, wrapped, tree, empty, close }: { changes: ChangesView; wrapped: boolean; tree: BarTree; empty: boolean; close: () => void }): VNode {
  const handlers = ChangesBarHandlersContext.use();
  // Refresh closes the menu; a check box or radio row leaves it open to choose again, as every menu's do (operator decision 2026-12-15).
  const then = (act: () => void) => () => {
    close();
    act();
  };
  const check = (action: string, onClick: () => void, label: string, on: boolean, disabled?: boolean, title?: string) => <MenuRow check="box" checked={on} action={action} disabled={disabled} title={title} label={label} onClick={onClick} />;
  const act = (action: string, icon: string, onClick: () => void, label: string, disabled?: boolean) => <MenuRow action={action} icon={icon} disabled={disabled} label={label} onClick={onClick} />;
  // An intent's parts are patches of its changes alone: they hide, collapse and compare nothing.
  const parted = tree.intents?.groupBy === 'intent' && tree.intents.ready;
  const layout = (value: 'auto' | 'split' | 'stacked', label: string) => <MenuRow check="radio" checked={tree.layout === value} action="changes-layout" data={{ 'data-layout': value }} label={label} onClick={() => handlers.layout(value)} />;

  return (
    <div class="glass changes-menu changes-more-menu" role="menu" aria-label={t('changes.options.label')}>
      <div class="menu-heading">{t('changes.options.view.menuHead')}</div>
      {check('changes-hide-viewed', handlers.hideViewed, t('changes.options.hideViewed.label'), changes.hideViewed, empty || parted)}
      {check('changes-wrap', handlers.wrap, t('changes.options.wrap.label'), wrapped, empty)}
      <div class="menu-pair">
        {act('changes-collapse-all', 'collapse-all', () => handlers.collapseAll(true), t('changes.options.collapseAll.label'), empty || parted)}
        {act('changes-expand-all', 'expand-all', () => handlers.collapseAll(false), t('changes.options.expandAll.label'), empty || parted)}
      </div>
      {tree.intents === undefined ? null : <GroupBy intents={tree.intents} close={close} />}
      <div class="menu-heading">{t('changes.options.layout.menuHead')}</div>
      {layout('auto', t('changes.options.auto.label'))}
      {layout('split', t('changes.options.split.label'))}
      {layout('stacked', t('changes.options.stacked.label'))}
      <div class="menu-heading">{t('changes.options.compare.menuHead')}</div>
      {check('changes-whitespace', handlers.whitespace, t('changes.options.whitespace.label'), changes.ignoreSpace, parted)}
      {check('changes-blank-lines', handlers.blankLines, t('changes.options.blankLines.label'), changes.ignoreBlank, parted)}
      <MenuRow check="box" checked={changes.markMoves} action="changes-moves" label={t('changes.options.moves.label')} note={changes.movesLarge ? t('changes.options.movesLarge.note') : undefined} title={changes.movesLarge ? t('changes.options.movesLarge.tip') : undefined} onClick={handlers.moves} />
      {check('changes-commit-date', handlers.commitDate, t('changes.options.commitDate.label'), tree.useCommitterDate === true, undefined, t('changes.options.commitDate.tip'))}
      <div class="menu-separator" role="separator"></div>
      <MenuRow action="changes-refresh" title={t('changes.options.refresh.tip')} disabled={changes.loading} icon={`refresh${changes.loading ? ' codicon-modifier-spin' : ''}`} label={t('common.refresh.label')} onClick={then(handlers.refresh)} />
    </div>
  );
}

/**
 * The Changes tab's bar, above the diffs, which holds what is shown and how to move through it: the worktree chip, which shows and hides the
 * tree, Go to, named by the file count, which opens the list of files to go to one, the range menu, and View options at the end, with
 * the rest. Open in VS Code is in the work item's Actions menu, not here.
 */
export function ChangesBar({ changes, wrapped, tree }: { changes: ChangesView; wrapped: boolean; tree: BarTree }): VNode {
  const list = changes.list;
  const empty = list === null || list.rows.length === 0;
  const commits = list?.commits ?? [];
  const base = list?.base ?? null;
  const title = rangeTitle(changes.range, commits, base, tree.stack ?? null);
  const label = rangeLabel(changes.range, commits, base);
  const chip = tree.chip;
  const handlers = ChangesBarHandlersContext.use();
  const goTo = useRef<HTMLButtonElement>(null);
  // View options' count: its settings on that hide content.
  const hiding = (changes.hideViewed ? 1 : 0) + (changes.ignoreSpace ? 1 : 0) + (changes.ignoreBlank ? 1 : 0) + (changes.markMoves ? 0 : 1);

  // A file shown over the diffs keeps only what applies to it: the chip, the way back, then the file viewer's head, as a file tab
  // shows it. The diffs' controls return with the diffs.
  if (tree.fileOpen) {
    return (
      <>
        {chip}
        <button class="changes-back" type="button" data-action="changes-back" data-tip={t('changes.back.tip')} aria-label={t('changes.back.label')} onClick={handlers.back}>
          <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        </button>
        {tree.file ?? <span class="changes-spacer"></span>}
      </>
    );
  }

  return (
    <>
      {[
    // The chip first. A range other than every change has no way back of its own: the range menu's first row is All
    // changes (operator decision 2026-12-12).
    chip,
    <MenuButton as="span" anchor="changes-goto-anchor" place={inBar} rows=".change-row" look="bar" class="changes-goto" action="changes-menu" buttonRef={goTo} title={list === null ? t('changes.goTo.tip') : goToTip(list)} name={list === null ? t('changes.goTo.label') : t('changes.goTo.count.label', { files: goToCount(list) })} label={list === null ? t('changes.goTo.label') : goToCount(list)}>
      {(close) => <GoToMenu changes={changes} close={close} />}
    </MenuButton>,
    changes.compare !== null && tree.compare !== null ? <CompareMenu query={changes.compare.query} label={tree.compare.label} points={tree.compare.points} goTo={goTo} /> : null,
    // What the diffs compare, which the tree and this menu choose.
    <MenuButton
      as="span"
      anchor="changes-range-anchor"
      place={inBar}
      rows='.range-menu [role^="menuitem"], .range-menu input'
      closeOn={changes.for ?? ''}
      look="bar"
      class="changes-range"
      action="changes-range"
      title={title}
      face={[
        <span class={`codicon codicon-${RANGE_ICONS[rangeKind(changes.range, commits, base)]}`} aria-hidden="true"></span>,
        label.sha === null ? null : <span class="changes-range-sha">{label.sha}</span>,
        label.sha === null ? null : ' ',
        <span class="bar-dropdown-label changes-range-label">{label.text}</span>,
      ]}
    >
      {(close) => <RangeMenu changes={changes} tree={tree} close={close} />}
    </MenuButton>,
    // A read that failed while a list shows says why in the bar; otherwise the bar's room goes to its controls, View options at its end.
    changes.error !== null && list !== null ? (
      <span class="changes-note error" role="alert">
        {changes.error}
      </span>
    ) : (
      <span class="changes-spacer"></span>
    ),
    <MenuButton as="span" anchor="changes-more-anchor" place={inBar} look="icon" class="changes-more" action="changes-more" title={hiding === 0 ? t('changes.options.label') : t('changes.options.hiding.tip', { hiding })} name={hiding === 0 ? t('changes.options.label') : t('changes.options.hiding.label', { hiding })} icon="settings" count={hiding}>
      {(close) => <MoreMenu changes={changes} wrapped={wrapped} tree={tree} empty={empty} close={close} />}
    </MenuButton>,
      ]}
    </>
  );
}

/** The lines `start` to `end` of a diff's side: from the whole side when it was read, else from the patch's lines on that side. */
export function patchLines(data: DiffData, side: 'old' | 'new', start: number, end: number): string[] {
  const whole = side === 'old' ? data.old : data.new;

  if (whole !== null) {
    return whole.split('\n').slice(start - 1, end);
  }

  const lines: string[] = [];
  let line = 0;

  for (const text of (data.patch ?? '').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);

    if (hunk !== null) {
      line = Number(side === 'old' ? hunk[1] : hunk[2]);
      continue;
    }

    if (line === 0 || text.startsWith('\\')) {
      continue;
    }

    const mark = text[0];

    if (mark === ' ' || (side === 'old' ? mark === '-' : mark === '+')) {
      if (line >= start && line <= end) {
        lines.push(text.slice(1));
      }

      line++;
    }
  }

  return lines;
}

/** What the viewer draws a row's header and placeholder from, so a change to any of it draws the row again. */
export function rowShape(row: ChangeRow): string {
  return JSON.stringify([row.path, row.from ?? null, row.status, row.additions, row.deletions, row.binary]);
}

/** File, on a diff of a file on disk: shows the file in the Files tab. */
function FileButton({ path, onClick }: { path: string; onClick: () => void }): VNode {
  return (
    <button class="diff-wrap diff-file" type="button" data-action="diff-file" data-path={path} data-tip={t('changes.showInFiles.tip')} aria-label={t('changes.showInFiles.tip')} onClick={onClick}>
      <span class="codicon codicon-go-to-file" aria-hidden="true"></span>
    </button>
  );
}

/** Quote, while lines are selected: puts them in the message being written, with the file, lines, side and revision. */
function QuoteButton({ onClick }: { onClick: () => void }): VNode {
  return (
    <button class="diff-wrap diff-quote" type="button" data-action="diff-quote" data-tip={t('changes.quote.tip')} aria-label={t('changes.quote.tip')} onClick={onClick}>
      <span class="codicon codicon-quote" aria-hidden="true"></span>
    </button>
  );
}

/** What a file's own header does: Quote its selected lines, show it in Files, and tick it viewed. */
export interface DiffToolHandlers {
  quote(): void;
  file(path: string): void;
  viewed(path: string): void;
}

/** What a file's own header carries after its counts: Quote while lines of it are selected, then its Viewed tick. */
export function DiffTools({ row, quote, disk, handlers }: { row: ChangeRow | undefined; quote: boolean; disk: boolean; handlers: DiffToolHandlers }): VNode | null {
  return row === undefined ? null : (
    <>
      {quote ? <QuoteButton onClick={handlers.quote} /> : null}
      {disk && row.status !== 'D' ? <FileButton path={row.path} onClick={() => handlers.file(row.path)} /> : null}
      {row.viewed === undefined ? null : (
        <label class="diff-viewed" data-tip={t(row.viewed === true ? 'changes.viewedTick.tip' : 'changes.viewedTick.mark.tip')}>
          <input type="checkbox" data-action="diff-viewed" data-path={row.path} checked={row.viewed === true} aria-label={t('changes.viewedTick.file.label', { file: row.path })} onClick={() => handlers.viewed(row.path)} />
          <span class="diff-viewed-label">{t('changes.viewedTick.label')}</span>
        </label>
      )}
    </>
  );
}

/** A file's collapse chevron, before its name in its own header: down while its diff shows, right while it is collapsed to its header. */
export function Chevron({ path, collapsed, onClick }: { path: string; collapsed: boolean; onClick: () => void }): VNode {
  return (
    <button class="diff-chevron" type="button" data-action="diff-collapse" data-path={path} aria-expanded={!collapsed} aria-label={t(collapsed ? 'changes.expandFile.label' : 'changes.collapseFile.label', { file: path })} data-tip={t(collapsed ? 'changes.expand.tip' : 'changes.collapse.tip')} onClick={onClick}>
      <span class={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} aria-hidden="true"></span>
    </button>
  );
}
