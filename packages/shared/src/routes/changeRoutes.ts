// The Changes and Files tabs' reads of a worktree and its viewed ticks, with their answers: a work item's worktree (`work-item` scope), and in
// the worktree browser any worktree of a repository in Settings (`browse` scope, under `browse/`, with no ticks). Every read names the worktree it
// reads, `wt`, by its absolute path. A read's input is its query, each parameter as text; the server's handler checks what the text says, such as
// a plain relative path or a range's points.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { FileRoute, Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, trueSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';

/** A change row's status letter, as VS Code's Source Control shows it: added, modified, deleted, renamed, untracked, or a conflict. */
export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'U' | 'C';

export type ChangeStage = 'committed' | 'staged' | 'working' | 'untracked';

/** A row of the `changes` answer. */
export interface ChangeRow {
  readonly path: string;
  readonly from?: string;
  readonly status: ChangeStatus;
  readonly stages: readonly ChangeStage[];
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly binary: boolean;
  /** The content hash a viewed tick is kept at, and whether the file is ticked viewed at it; left out in the browser, which has no ticks. */
  readonly hash: string;
  readonly viewed?: boolean;
}

/** A commit since the merge base, for the Changes tab's range menu: its first parent, subject, and author and committer dates in seconds. */
export interface CommitInfo {
  readonly sha: string;
  readonly parent: string | null;
  readonly subject: string;
  /** git's author date (`%at`), which a rebase, amend or cherry-pick keeps; the page shows it unless set to show the committer date. */
  readonly authored: number;
  /** git's committer date (`%ct`), which those rewrite. */
  readonly committed: number;
}

/** Where the base comes from: the view's choice, the repository's `base` in Settings, or the remote's default branch. */
export type BaseSource = 'view' | 'repository' | 'default';

/**
 * How the current branch relates to a branch on its remote: it tracks one (`tracking`), it was pushed without `-u` to `origin/<branch>`
 * (`untracked`), it was never pushed (`none`), its upstream was deleted (`gone`), or its upstream is the base itself (`base`).
 */
export type UpstreamState = 'tracking' | 'untracked' | 'none' | 'gone' | 'base';

/** The base a list or stack compares against: its name, where it came from, a named one this clone lacks, and the base without the view's choice. */
export interface BaseRef {
  readonly ref: string | null;
  readonly source: BaseSource;
  readonly missing?: string;
  readonly repository: string | null;
}

/** The `changes` answer. */
export interface ChangesList {
  readonly scopeGen: number;
  /** The merge base, or null when there is none and `base` means HEAD. */
  readonly base: string | null;
  readonly head: string;
  /**
   * The range the rows compare, as asked for with `from` and `to`: `base`, `upstream`, `HEAD` or a commit's ID, to `worktree`, `HEAD` or a
   * commit's ID.
   */
  readonly from: string;
  readonly to: string;
  /** The commit the rows compare from. */
  readonly start: string;
  readonly baseRef: BaseRef;
  /** The current branch's upstream and how it relates; null for a detached HEAD. */
  readonly upstream: { readonly ref: string; readonly state: UpstreamState } | null;
  /** The commits since the base, newest first, the first 200; `commitsMore` when there are more. */
  readonly commits: readonly CommitInfo[];
  readonly commitsMore: boolean;
  readonly rows: readonly ChangeRow[];
  readonly stages: Record<ChangeStage, number>;
  readonly shown: number;
  readonly total: number;
  /** The range's stored grouping by intent, as the Changes tab's dot names it; left out with none. */
  readonly grouped?: { readonly intents: number; readonly high: number };
}

/** The `diff` answer: git's patch from the base to disk and both whole sides, null where the file has none or the server left it out. */
export interface DiffData {
  path: string;
  from?: string;
  status: string;
  patch: string | null;
  old: string | null;
  new: string | null;
  binary: boolean;
  /** Why the sides or the patch were left out: `sides` when only the patch came, `patch` when nothing did. */
  tooLarge: 'sides' | 'patch' | null;
  /** True for the patch alone, asked for with `sides=0`: the sides are read with a full `diff` when an unchanged region is expanded. */
  partial?: true;
  /** Asked for with `ws`, and the file differs only in whitespace or blank lines: the patch is empty. */
  same?: true;
  /** The row's moved blocks, left out when it has none or `moves` was `0`; `movesLarge` when the range was too large to look for them. */
  moves?: readonly MovedBlock[];
  movesLarge?: true;
}

/** A moved block on one side of a row's diff, its first and last line, and the other end: the row it went to or came from and its lines there. */
export interface MovedBlock {
  readonly side: 'deletions' | 'additions';
  readonly start: number;
  readonly end: number;
  readonly to: { readonly path: string; readonly start: number; readonly end: number };
}

/** The `file` answer: a file read whole, on disk or at the base. */
export interface FileData {
  readonly path: string;
  readonly side: 'disk' | 'base';
  readonly contents: string | null;
  readonly binary: boolean;
  readonly tooLarge: boolean;
  /** The file's size, null or left out when unknown. */
  readonly bytes?: number | null;
  /** A picture's or a PDF's media type, whose bytes `file-raw` sends; null or left out for any other file. */
  readonly media?: string | null;
}

/** A branch the current branch is stacked on (`below`), or one stacked on it in a GitHub stack (`above`), in the `stack` answer. */
export interface StackLink {
  readonly name: string;
  readonly relation: 'below' | 'above';
  readonly labels: readonly string[];
  readonly pr?: { readonly number: number; readonly state: PullState; readonly url: string };
  readonly tip: string | null;
  readonly forkPoint: string | null;
  readonly behind: number | null;
  readonly lacks?: number | null;
  readonly upstreamMissing: boolean;
  readonly branchDeleted: boolean;
  readonly notInClone: boolean;
  readonly localDiffers: boolean;
  readonly workItem?: { readonly id: number; readonly title: string };
  readonly commitIds: readonly string[];
  readonly more: boolean;
  readonly actions: { readonly expand: boolean; readonly diffSince: boolean };
}

/** The `stack` answer: the current branch's stacked bases, measured against HEAD. */
export interface StackData {
  readonly scopeGen: number;
  /** The repository's name and the worktree's top folder. */
  readonly repo: string;
  readonly root: string;
  readonly branch: string | null;
  readonly head: string;
  readonly commitIds: readonly string[];
  /** Each listed commit's first parent, subject and dates, and the paths it changes. */
  readonly infos?: readonly (CommitInfo & { readonly files?: readonly string[] })[];
  readonly more: boolean;
  readonly incomplete: boolean;
  readonly pending: boolean;
  /** With at, text precedes the observation age, which the page formats at each draw. */
  readonly notice: { readonly text: string; readonly title?: string; readonly at: number | null } | null;
  readonly pr?: { readonly number: number; readonly state: PullState; readonly url: string };
  readonly links: readonly StackLink[];
  /** The base, how far HEAD is behind it, and when this clone last fetched. */
  readonly main: BaseRef & { readonly behind: number | null; readonly fetchedAt: number | null };
  /** The current branch's upstream, null for a detached HEAD: counts as of the last fetch or push, and the listed own commits not on it. */
  readonly upstream: StackUpstream | null;
  /** The branches a view's base may be changed to. */
  readonly refs: { readonly remote: readonly string[]; readonly local: readonly string[] };
}

export interface StackUpstream {
  readonly ref: string;
  readonly state: UpstreamState;
  readonly ahead: number | null;
  readonly behind: number | null;
  /** Null when git could not tell which commits the upstream lacks. */
  readonly unpushed: readonly string[] | null;
  readonly fetchedAt: number | null;
}

/** The `tree` answer: the paths git lists in the worktree, sorted, and what it ignores, a folder as `<path>/`; with `dir`, an ignored folder's entries alone. */
export interface TreeData {
  readonly scopeGen: number;
  readonly paths: readonly string[];
  readonly ignored: readonly string[];
  readonly dir?: string;
  readonly more: boolean;
}

/** The `search` answer: matching lines by file. */
export interface SearchData {
  readonly scopeGen: number;
  readonly gen: number;
  readonly files: readonly { readonly path: string; readonly matches: readonly { readonly line: number; readonly text: string }[] }[];
  readonly more: boolean;
}

export const RANGE_EXPECTED = 'Expected from base, upstream, HEAD or a commit, and to worktree or a commit.';

export const BASE_QUERY_EXPECTED = 'Expected base as a branch git names, such as origin/develop.';

export const DIFF_EXPECTED = 'Expected a path relative to the worktree, sides 0 or 1, ws ignore, blank, both or none, and moves 0 or none.';

export const FILE_EXPECTED = 'Expected a path relative to the worktree and a side, disk or base.';

export const TREE_EXPECTED = 'Expected dir as a plain relative path of a folder.';

export const SEARCH_EXPECTED = 'Expected q, and case, word and regex as 0 or 1, and gen as a number.';

export const VIEWED_EXPECTED = 'Expected {pageKey, scopeGen, opId, wt, path, hash, viewed[, from, to]}.';

const text = stringSchema;

const optionalText = absentOr(stringSchema);

const page = { localOnly: false, scope: 'work-item' } as const;

/** The worktree a read names: one of the shown work item's worktrees, or in the browser a worktree of a repository in Settings, by its path. */
export type Worktree = { wt: string };

/** A range's points (`parseRange` in the server), every change since the base when both are left out. */
export type Range = { from?: string; to?: string };

const baseSource = oneOf<BaseSource>('view', 'repository', 'default');
const upstreamState = oneOf<UpstreamState>('tracking', 'untracked', 'none', 'gone', 'base');

const commit = viewOf<CommitInfo>({ sha: text, parent: nullOr(text), subject: text, authored: numberSchema, committed: numberSchema });

const row = viewOf<ChangeRow>({
  path: text,
  from: optionalText,
  status: oneOf('A', 'M', 'D', 'R', 'U', 'C'),
  stages: arrayOf(oneOf('committed', 'staged', 'working', 'untracked')),
  additions: nullOr(numberSchema),
  deletions: nullOr(numberSchema),
  binary: booleanSchema,
  hash: text,
  viewed: absentOr(booleanSchema),
});

/** `GET changes`: the worktree's change rows for the range. 409 with `stale` for a commit no longer on the branch. */
export const CHANGES: Route<Range & Worktree, ChangesList, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}changes`,
  input: expecting(RANGE_EXPECTED, objectOf<Range & Worktree>({ from: optionalText, to: optionalText, wt: text })),
  response: viewOf<ChangesList>({
    scopeGen: numberSchema,
    base: nullOr(text),
    head: text,
    from: text,
    to: text,
    start: text,
    baseRef: viewOf<BaseRef>({ ref: nullOr(text), source: baseSource, missing: optionalText, repository: nullOr(text) }),
    upstream: nullOr(viewOf<NonNullable<ChangesList['upstream']>>({ ref: text, state: upstreamState })),
    commits: arrayOf(commit),
    commitsMore: booleanSchema,
    rows: arrayOf(row),
    stages: viewOf<ChangesList['stages']>({ committed: numberSchema, staged: numberSchema, working: numberSchema, untracked: numberSchema }),
    shown: numberSchema,
    total: numberSchema,
    grouped: absentOr(viewOf<NonNullable<ChangesList['grouped']>>({ intents: numberSchema, high: numberSchema })),
  }),
  access: page,
  timeoutMs: READ_MS,
};

export type DiffQuery = Range & Worktree & {
  path: string;
  /** `0` for the patch alone. */
  sides?: string;
  /** `ignore` to ignore whitespace, `blank` blank lines, `ignore,blank` both. */
  ws?: string;
  /** `0` to leave the moved blocks out. */
  moves?: string;
};

const span = { start: integerSchema, end: integerSchema };
const movedBlock = viewOf<MovedBlock>({ side: oneOf('deletions', 'additions'), ...span, to: viewOf<MovedBlock['to']>({ path: text, ...span }) });

/** `GET diff`: one change row's patch, and both its sides unless `sides` is `0`. 404 for a path that is no row. */
export const DIFF: Route<DiffQuery, DiffData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}diff`,
  input: expecting(DIFF_EXPECTED, objectOf<DiffQuery>({ wt: text, path: text, sides: optionalText, from: optionalText, to: optionalText, ws: optionalText, moves: optionalText })),
  response: viewOf<DiffData>({
    path: text,
    from: optionalText,
    status: text,
    patch: nullOr(text),
    old: nullOr(text),
    new: nullOr(text),
    binary: booleanSchema,
    tooLarge: nullOr(oneOf('sides', 'patch')),
    partial: absentOr(trueSchema),
    same: absentOr(trueSchema),
    moves: absentOr(arrayOf(movedBlock)),
    movesLarge: absentOr(trueSchema),
  }),
  access: page,
  timeoutMs: READ_MS,
};

export type FileQuery = Range & Worktree & {
  path: string;
  /** `disk` for the range's end, `base` for its start. */
  side: string;
};

const fileQuery = expecting(FILE_EXPECTED, objectOf<FileQuery>({ wt: text, path: text, side: text, from: optionalText, to: optionalText }));

/** `GET file`: a file of the worktree read whole, on disk or at the base. 404 for a path that is no file there. */
export const FILE: Route<FileQuery, FileData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}file`,
  input: fileQuery,
  response: viewOf<FileData>({
    path: text,
    side: oneOf('disk', 'base'),
    contents: nullOr(text),
    binary: booleanSchema,
    tooLarge: booleanSchema,
    bytes: nullOr(numberSchema),
    media: nullOr(text),
  }),
  access: page,
  timeoutMs: READ_MS,
};

/** `GET file-raw`: the bytes of a picture, a PDF, a recording or a video `file` would read. 404 for any other file. */
export const FILE_RAW: FileRoute<FileQuery> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}file-raw`,
  input: fileQuery,
  response: 'file',
  sandbox: 'every file',
  access: page,
};

const pull = viewOf<NonNullable<StackData['pr']>>({ number: numberSchema, state: oneOf('open', 'merged', 'closed', 'queued'), url: text });

const link = viewOf<StackLink>({
  name: text,
  relation: oneOf('below', 'above'),
  labels: arrayOf(text),
  pr: absentOr(pull),
  tip: nullOr(text),
  forkPoint: nullOr(text),
  behind: nullOr(numberSchema),
  lacks: absentOr(nullOr(numberSchema)),
  upstreamMissing: booleanSchema,
  branchDeleted: booleanSchema,
  notInClone: booleanSchema,
  localDiffers: booleanSchema,
  workItem: absentOr(objectOf<{ id: number; title: string }>({ id: integerSchema, title: text })),
  commitIds: arrayOf(text),
  more: booleanSchema,
  actions: objectOf<StackLink['actions']>({ expand: booleanSchema, diffSince: booleanSchema }),
});

/** `GET stack`: the current branch's stacked bases; `refresh` `1` reads past the server's caches. */
export const STACK: Route<{ refresh?: string } & Worktree, StackData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}stack`,
  input: objectOf<{ refresh?: string } & Worktree>({ refresh: optionalText, wt: text }),
  response: viewOf<StackData>({
    scopeGen: numberSchema,
    repo: text,
    root: text,
    branch: nullOr(text),
    head: text,
    commitIds: arrayOf(text),
    infos: arrayOf(viewOf<NonNullable<StackData['infos']>[number]>({ sha: text, parent: nullOr(text), subject: text, authored: numberSchema, committed: numberSchema, files: arrayOf(text) })),
    more: booleanSchema,
    incomplete: booleanSchema,
    pending: booleanSchema,
    notice: nullOr(objectOf<NonNullable<StackData['notice']>>({ text, title: optionalText, at: nullOr(numberSchema) })),
    pr: absentOr(pull),
    links: arrayOf(link),
    main: objectOf<StackData['main']>({ ref: nullOr(text), source: baseSource, missing: optionalText, repository: nullOr(text), behind: nullOr(numberSchema), fetchedAt: nullOr(numberSchema) }),
    upstream: nullOr(objectOf<StackUpstream>({ ref: text, state: upstreamState, ahead: nullOr(numberSchema), behind: nullOr(numberSchema), unpushed: nullOr(arrayOf(text)), fetchedAt: nullOr(numberSchema) })),
    refs: objectOf<StackData['refs']>({ remote: arrayOf(text), local: arrayOf(text) }),
  }),
  access: page,
  timeoutMs: READ_MS,
};

/** `GET tree`: the paths git lists in the worktree and what it ignores; with `dir`, an ignored folder's entries alone. */
export const TREE: Route<{ dir?: string } & Worktree, TreeData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}tree`,
  input: expecting(TREE_EXPECTED, objectOf<{ dir?: string } & Worktree>({ dir: optionalText, wt: text })),
  response: viewOf<TreeData>({ scopeGen: numberSchema, paths: arrayOf(text), ignored: arrayOf(text), dir: optionalText, more: booleanSchema }),
  access: page,
  timeoutMs: READ_MS,
};

export type SearchQuery = Worktree & {
  /** The page's count of its searches; an older one than the newest is refused. */
  gen: string;
  q: string;
  /** Each `0` or `1`. */
  case?: string;
  word?: string;
  regex?: string;
  glob?: string;
};

const match = objectOf<SearchData['files'][number]['matches'][number]>({ line: numberSchema, text });

/** `GET search`: the lines of the worktree's listed files that match. 409 for a search older than the page's newest. */
export const SEARCH: Route<SearchQuery, SearchData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}search`,
  input: expecting(SEARCH_EXPECTED, objectOf<SearchQuery>({ wt: text, gen: text, q: text, case: optionalText, word: optionalText, regex: optionalText, glob: optionalText })),
  response: objectOf<SearchData>({ scopeGen: numberSchema, gen: numberSchema, files: arrayOf(objectOf<SearchData['files'][number]>({ path: text, matches: arrayOf(match) })), more: booleanSchema }),
  access: page,
  timeoutMs: READ_MS,
};

export type ViewedTick = Range & Worktree & {
  scopeGen: number;
  opId: string;
  path: string;
  /** The content hash the page showed the file at. */
  hash: string;
  viewed: boolean;
};

const viewedSchema: Schema<ViewedTick> = objectOf<ViewedTick>({ scopeGen: integerSchema, opId: opIdSchema, wt: text, path: text, hash: text, viewed: booleanSchema, from: optionalText, to: optionalText });

/**
 * Ticks a change row viewed at the content hash the page showed, or clears its tick, for every device. 409 when the file changed since, with its
 * `hash` now, or for a stale `scopeGen`; 404 for a path that is no row. A repeated `opId` answers as the first did.
 */
export const MARK_VIEWED: Route<ViewedTick, { path: string; hash: string; viewed: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}viewed`,
  input: expecting(VIEWED_EXPECTED, viewedSchema),
  response: objectOf<{ path: string; hash: string; viewed: boolean }>({ path: text, hash: text, viewed: booleanSchema }),
  access: page,
  timeoutMs: COMMAND_MS,
};

/** An intent's risk as the model rated it; null for a Medium or High whose evidence names none of its own changes (Not rated). */
export type IntentRisk = 'low' | 'medium' | 'high' | null;

/** Lines of a file part's diff, on the side its numbers count. */
export interface IntentLines {
  readonly path: string;
  readonly side: 'additions' | 'deletions';
  readonly start: number;
  readonly end: number;
}

/**
 * A row under a line of a file part: another intent's change next to the part's lines (`next`), which the part's diff leaves out, or another
 * intent the change above also serves (`also`). `intent` is that intent's ID (0 for Not grouped); `start` and `end` are the other change's lines.
 */
export interface IntentNote {
  readonly kind: 'next' | 'also';
  readonly side: 'additions' | 'deletions';
  readonly line: number;
  readonly intent: number;
  readonly start: number;
  readonly end: number;
}

/** One file's changes in one intent: a patch of them alone with their real line numbers, which part of the file's parts it is, and its notes. */
export interface IntentPart {
  readonly path: string;
  readonly from?: string;
  /** git's patch of the part's changes, or null for a binary file. */
  readonly patch: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly at: number;
  readonly of: number;
  readonly notes: readonly IntentNote[];
}

/** An intent of a grouping, in reading order; ID 0 is Not grouped, the changes no answer placed. Its texts are the model's. */
export interface Intent {
  readonly id: number;
  readonly title: string;
  readonly summary: string;
  readonly risk: IntentRisk;
  readonly invariant: string;
  /** The lines the invariant is about. */
  readonly evidence: readonly IntentLines[];
  /** Changes another intent shows that also serve this one, each with that intent's ID. */
  readonly also: readonly (IntentLines & { readonly intent: number })[];
  readonly blocks: number;
  readonly parts: readonly IntentPart[];
}

/** A range's grouping by intent, read on every device: who grouped it when, its intents, and the changes that came since and wait Not grouped. */
export interface Grouping {
  readonly at: number;
  /** The model that grouped it, as its harness names it; empty when the range had one change, which needs no call. */
  readonly model: string;
  readonly intents: readonly Intent[];
  readonly notGrouped: number;
}

/** `GET intents`: the range's change count, its grouping, a grouping on its way and why the last one failed. */
export interface IntentsView {
  readonly blocks: number;
  readonly grouping: Grouping | null;
  readonly running: { readonly since: number; readonly model: string } | null;
  readonly error: string | null;
}

export const INTENTS_EXPECTED = 'Expected wt, from and to as for the changes, and act group or cancel.';

const intentsView = viewOf<IntentsView>({
  blocks: numberSchema,
  grouping: nullOr(viewOf<Grouping>({ at: numberSchema, model: text, notGrouped: numberSchema, intents: arrayOf(viewOf<Intent>({ id: numberSchema, title: text, summary: text, invariant: text, blocks: numberSchema, risk: nullOr(oneOf('low', 'medium', 'high')), evidence: arrayOf(viewOf<IntentLines>({ path: text, side: oneOf('additions', 'deletions'), start: numberSchema, end: numberSchema })), also: arrayOf(viewOf<IntentLines & { intent: number }>({ path: text, start: numberSchema, end: numberSchema, intent: numberSchema })), parts: arrayOf(viewOf<IntentPart>({ path: text, patch: nullOr(text), at: numberSchema, of: numberSchema, notes: arrayOf(viewOf<IntentNote>({ kind: oneOf('next', 'also'), side: oneOf('additions', 'deletions'), line: numberSchema, intent: numberSchema })) })) })) })),
  running: nullOr(viewOf<NonNullable<IntentsView['running']>>({ since: numberSchema, model: text })),
  error: nullOr(text),
});

/** `GET intents`: the range's grouping by intent, read again from git so new changes wait Not grouped. */
export const INTENTS: Route<Range & Worktree, IntentsView, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}intents`,
  input: expecting(INTENTS_EXPECTED, objectOf<Range & Worktree>({ from: optionalText, to: optionalText, wt: text })),
  response: intentsView,
  access: page,
  timeoutMs: READ_MS,
};

/** `POST intents-group`: groups the range by intent, or cancels its grouping; the answer comes at once, and the `intents` event says when it ends. */
export const GROUP_INTENTS: Route<Range & Worktree & { act: 'group' | 'cancel' }, IntentsView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}intents-group`,
  input: expecting(INTENTS_EXPECTED, objectOf<Range & Worktree & { act: 'group' | 'cancel' }>({ from: optionalText, to: optionalText, wt: text, act: oneOf('group', 'cancel') })),
  response: intentsView,
  access: page,
  timeoutMs: COMMAND_MS,
};

export type PullState = 'open' | 'merged' | 'closed' | 'queued';

const browse = { localOnly: false, scope: 'browse', project: 'page' } as const;

/** A repository route's twin in the worktree browser, under `browse/`, which reads any worktree of a repository in Settings and has no ticks. */
function inBrowser<R extends { path: string; access: object }>(route: R): R {
  return { ...route, path: route.path.replace(PAGE_COMMAND_PATH, `${PAGE_COMMAND_PATH}browse/`), access: browse };
}

/** The base the browser's view compares against in place of the repository's, which the browser keeps in the page alone. */
export type ViewBase = { base?: string };

/** `schema` with the browser's optional `base`, checked as text here and as a branch name by the server. */
function withBase<T>(schema: Schema<T>): Schema<T & ViewBase> {
  return {
    parse: (value) => {
      const parsed = schema.parse(value);
      const base = isObject(value) ? value['base'] : undefined;

      if ('error' in parsed) {
        return parsed;
      }

      return base === undefined ? { value: parsed.value as T & ViewBase } : typeof base === 'string' ? { value: { ...parsed.value, base } } : { error: BASE_QUERY_EXPECTED };
    },
  };
}

export const BROWSE_CHANGES: Route<Range & Worktree & ViewBase, ChangesList, 'GET'> = { ...inBrowser(CHANGES), input: withBase(CHANGES.input) };
export const BROWSE_DIFF: Route<DiffQuery & ViewBase, DiffData, 'GET'> = { ...inBrowser(DIFF), input: withBase(DIFF.input) };
export const BROWSE_FILE: Route<FileQuery & ViewBase, FileData, 'GET'> = { ...inBrowser(FILE), input: withBase(FILE.input) };
export const BROWSE_FILE_RAW: FileRoute<FileQuery & ViewBase> = { ...inBrowser(FILE_RAW), input: withBase(FILE_RAW.input) };
export const BROWSE_STACK: Route<{ refresh?: string } & Worktree & ViewBase, StackData, 'GET'> = { ...inBrowser(STACK), input: withBase(STACK.input) };
export const BROWSE_TREE = inBrowser(TREE);
export const BROWSE_SEARCH = inBrowser(SEARCH);
