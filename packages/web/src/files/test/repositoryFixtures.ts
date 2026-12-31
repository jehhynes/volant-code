import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchLines } from '../../changes/changes.js';
import { quoteText } from '../fileView.js';
import { treePinned, folderEntries, ignoredSet, isIgnored, newTree } from '../repositoryModel.js';
import type { ChangesList, IntentsView, StackData, StackLink } from '@volant/shared/routes/changeRoutes';
import { linkInfo } from '../../changes/changesTree.js';
import type { DiffModule } from '../../diff/types.js';
import { startPage } from '../../main.js';
import { fullTime } from '../../shell/formatTime.js';
import { setUseCommitterDate, usesCommitterDate } from '../../changes/commitDate.js';
import { rendered } from '../../test/rendered.js';
import { NO_FILE_POLL, serverAnswer, withoutWt, noteScope, shownScope } from '../../test/pageFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

export class FakeSource {
  static last: FakeSource | null = null;
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    FakeSource.last = this;
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    noteScope(data);

    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify({ type, ...(data as object) }) });
    }
  }

  close(): void {}
}

export const sha = (char: string) => char.repeat(40);
export const BASE = sha('0');
export const [C1, C2, C3, FORK] = [sha('1'), sha('2'), sha('3'), sha('f')];
export const NOW = Math.floor(Date.now() / 1000);
export const COMMITS = [
  // Rebased an hour ago: its committer date is later than its author date.
  { sha: C3, parent: C2, subject: 'query the match pool by exact distance', authored: NOW - 3 * 3600, committed: NOW - 3600 },
  { sha: C2, parent: C1, subject: 'drop HNSW rebuild job', authored: NOW - 4 * 3600, committed: NOW - 4 * 3600 },
  // The stacked base's commit, amended two hours later.
  { sha: C1, parent: BASE, subject: 'add match table', authored: NOW - 5 * 3600, committed: NOW - 3 * 3600 },
];
export const LIST: ChangesList = {
  scopeGen: 3,
  base: BASE,
  head: C3,
  from: 'base',
  to: 'worktree',
  start: BASE,
  baseRef: { ref: 'origin/main', source: 'default', repository: 'origin/main' },
  upstream: null,
  commits: COMMITS,
  commitsMore: false,
  rows: [{ path: 'src/match/pool.ts', status: 'M', stages: ['committed', 'working'], additions: 4, deletions: 1, binary: false, hash: 'h-pool', viewed: false }],
  stages: { committed: 1, staged: 0, working: 1, untracked: 0 },
  shown: 1,
  total: 1,
};
export const UNCOMMITTED: ChangesList = { ...LIST, from: 'HEAD', rows: [{ path: 'src/match/pool.ts', status: 'M', stages: ['working'], additions: 1, deletions: 0, binary: false, hash: 'h-pool', viewed: false }, { path: 'README.md', status: 'U', stages: ['untracked'], additions: 2, deletions: 0, binary: false, hash: 'h-readme', viewed: false }] };
export const link = (patch: Partial<StackLink>): StackLink => ({ name: 'base', relation: 'below', labels: ['from local history'], tip: C1, forkPoint: C1, behind: 3, upstreamMissing: false, branchDeleted: false, notInClone: false, localDiffers: false, commitIds: [C1], more: false, actions: { expand: true, diffSince: true }, ...patch });
export const STACK: StackData = {
  scopeGen: 3,
  repo: 'jessy',
  root: '/wt/jessy-201',
  branch: '201-exact-scan',
  head: C3,
  commitIds: [C3, C2],
  infos: [
    { ...COMMITS[0]!, files: ['src/match/pool.ts'] },
    { ...COMMITS[1]!, files: ['src/match/hnsw.ts'] },
    { ...COMMITS[2]!, files: ['db/migrations/0042_match_table.sql'] },
  ],
  more: false,
  incomplete: false,
  pending: false, notice: null,
  links: [link({ name: '200-match-table', labels: [], pr: { number: 200, state: 'open', url: 'https://github.com/o/r/pull/200' } }), link({ name: '202-ui', relation: 'above', tip: sha('9'), forkPoint: null, behind: null, lacks: 1, commitIds: [], actions: { expand: false, diffSince: false }, labels: [], pr: { number: 202, state: 'open', url: 'https://github.com/o/r/pull/202' } })],
  main: { ref: 'origin/main', source: 'default', repository: 'origin/main', behind: 15, fetchedAt: NOW * 1000 - 2 * 3600_000 },
  upstream: null,
  refs: { remote: ['origin/main'], local: [] },
};
export const session = { id: 's', title: 'Task', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, limit: null, modes: { active: ['terminal'] } };
export const scope = () => ({ kind: 'page', key: 'pk', folder: '/wt', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle', conversation: 'full', unread: 0 }, workItemId: 1, cwd: '/wt', worktrees: ['/wt'], sessionFolder: '/wt', sessionId: 's' });

export function repositoryFixtures() {
  let root: HTMLElement;
  let gets: string[];
  /** Every address the page fetched, its worktree (`wt`) kept, and the bodies it posted. */
  let addresses: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  /** The browser's repositories, and each worktree's count. */
  let browseRepos: unknown = { repos: [], errors: [] };
  /** Refusals the browser's repositories read answers before `browseRepos`, by their `error`, as 500s. */
  let browseRefusals: string[] = [];
  let browseCounts: Record<string, number | null> = {};
  /** Each browsed worktree's upstream and counts; one not named is level with `origin/<its folder>`. */
  let browseUpstreams: Record<string, { upstream: string | null; ahead: number | null; behind: number | null }> = {};
  /** The `worktrees` route's answers in turn, then the worktrees of the scope last sent, as the server answers them. */
  let worktreeAnswers: unknown[] = [];
  let lastWorktrees: unknown = null;
  /** The URLs whose fetch has answered, in the order they answered. */
  let answered: string[];
  /** What the tree route says git ignores at the top, and each ignored folder's answer, by its path. */
  let ignoredTop: string[];
  let folderAnswers: Map<string, { status: number; body: unknown }>;
  /** Each ignored folder's reads wait on these, in turn, after taking the answer set when they were asked. */
  let folderGates: Map<string, Array<Promise<void>>>;
  /** Holds the file route's answers while set. */
  let fileGate: Promise<void> | null = null;
  let posts: Array<Record<string, unknown>>;
  let stackAnswers: StackData[];
  /** The changes route's next answers; one with an `error` refuses. */
  let changesAnswers: Array<ChangesList | { error: string }>;
  let treeGates: Array<Promise<void>>;
  /** The tree route's next answers, before the worktree's files; a status other than 200 refuses. */
  let treeAnswers: Array<{ status: number; body: unknown }>;
  /** The changes route's reads wait on these, in turn. */
  let changesGates: Array<Promise<void> | undefined>;
  /** The viewed command's answers wait on these, in turn. */
  let viewedGates: Array<Promise<void> | undefined>;
  let baseGates: Array<Promise<string | undefined> | undefined>;
  /** The search route's next answers, each waiting on its gate. */
  let searchAnswers: Array<{ body: unknown; gate?: Promise<void> }>;
  /** What the diff route's answers add to the one diff it gives, by each read's query. */
  let diffExtra: (query: URLSearchParams) => Record<string, unknown>;
  let pages: Array<{ close(): void }>;
  let viewer: Parameters<DiffModule['mountChanges']>[2] | null = null;
  let stackGates: Array<Promise<void> | undefined> = [];
  /** The intents route's answer, and the intents and parts the diffs scrolled to. */
  let intentsAnswer: IntentsView;
  let scrolledIntents: unknown[][];
  const layouts: string[] = [];
  const collapses: Array<[string, boolean]> = [];
  // An immediate, not a timer turn, which takes about 15 ms on Windows and many times that on a busy machine.
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  const module: DiffModule = {
    mountDiff: () => null,
    mountFile: (host) => {
      host.textContent = 'file';
      return { set: () => {}, update: () => {}, dispose: () => {} };
    },
    mountIntents: (host, intents) => {
      host.textContent = intents.map((one) => one.title).join('\n');
      return { scrollTo: (...to) => void scrolledIntents.push(to), set: () => {}, dispose: () => {} };
    },
    mountChanges: (host, rows, options) => {
      viewer = options;
      host.replaceChildren(...rows.map((one) => options.headerMeta?.(one.path)).filter((one): one is HTMLElement => one != null));
      return { setRows: () => {}, setRow: () => {}, setCollapsed: (path, collapsed) => collapses.push([path, collapsed]), scrollToFile: () => {}, current: () => null, visible: () => ({ first: 0, last: 0 }), onWant: () => {}, heightOf: () => 0, linesFor: () => 1, hunkStarts: () => [], scrollToLine: () => {}, topLine: () => null, set: (layout) => layouts.push(layout), dispose: () => {} };
    },
  };

  beforeEach(() => {
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    gets = [];
    answered = [];
    addresses = [];
    worktreeAnswers = [];
    lastWorktrees = null;
    browseRepos = { repos: [], errors: [] };
    browseRefusals = [];
    browseCounts = {};
    browseUpstreams = {};
    ignoredTop = [];
    folderAnswers = new Map();
    folderGates = new Map();
    fileGate = null;
    posts = [];
    intentsAnswer = { blocks: 1, grouping: null, running: null, error: null };
    scrolledIntents = [];
    stackAnswers = [];
    changesAnswers = [];
    treeGates = [];
    treeAnswers = [];
    changesGates = [];
    viewedGates = [];
    baseGates = [];
    searchAnswers = [];
    diffExtra = () => ({});
    stackGates = [];
    pages = [];
  });

  afterEach(() => {
    pages.forEach((page) => page.close());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const start = async (width = 1440) => {
    const json = (body: unknown, status = 200) => ({ status, ok: status === 200, headers: new Headers(), json: async () => structuredClone(body) }) as unknown as Response;
    const respond = async (address: string, init?: RequestInit): Promise<Response> => {
      // The browser's routes: its repositories and counts, and its twins of the change routes, answered as the work item's.
      if (address.startsWith('/v1/conversation/browse/repositories')) {
        const refusal = browseRefusals.shift();

        return refusal === undefined ? json(browseRepos) : json({ error: refusal }, 500);
      }

      if (address.startsWith('/v1/conversation/browse/status')) {
        const paths = (new URLSearchParams(address.slice(address.indexOf('?'))).get('paths') ?? '').split('\n');

        return json({ rows: paths.map((path) => ({ path, changed: browseCounts[path] ?? 0, ...(browseUpstreams[path] ?? { upstream: `origin/${path.split('/').at(-1)!}`, ahead: 0, behind: 0 }) })) });
      }

      if (address === '/v1/conversation/browse/open-code') {
        return json({ done: true });
      }

      const url = address.replace('/v1/conversation/browse/', '/v1/conversation/');
      // The browser's rows carry no Viewed tick, as the server leaves it out.
      const ticksOf = <T,>(body: T): T => (url === address || typeof body !== 'object' || body === null || !Array.isArray((body as { rows?: unknown }).rows) ? body : { ...body, rows: (body as unknown as { rows: Array<Record<string, unknown>> }).rows.map(({ viewed: _viewed, ...row }) => row) });

      if (url.startsWith('/v1/conversation/worktrees')) {
        // A queued answer, else the last again while it lists the scope's worktrees, else those worktrees, each with the scope's pick.
        const queued = worktreeAnswers.shift();
        const last = (await lastWorktrees) as { rows: Array<{ path: string }> } | null;
        const shown = shownScope();

        lastWorktrees = queued ?? (last !== null && last.rows.map((row) => row.path).join('\n') === shown.worktrees.join('\n') ? { ...last, pick: shown.pick } : null);
        return json(await (lastWorktrees ?? serverAnswer(address, init)));
      }

      if (url.startsWith('/v1/conversation/stack')) {
        const answer = stackAnswers.shift() ?? STACK;
        const gate = stackGates.shift();

        await gate;
        return json(answer);
      }

      if (url.startsWith('/v1/conversation/tree')) {
        const dir = new URLSearchParams(url.slice(url.indexOf('?'))).get('dir');
        const folder = dir === null ? undefined : folderAnswers.get(dir);

        if (dir !== null) {
          await folderGates.get(dir)?.shift();
          return json(folder?.body ?? { error: 'not shown' }, folder?.status ?? 404);
        }

        await treeGates.shift();

        const answer = treeAnswers.shift();

        if (answer !== undefined) {
          return json(answer.body, answer.status);
        }

        return json({ scopeGen: 3, paths: ['README.md', 'src/match/hnsw.ts', 'src/match/pool.ts', 'src/match/pool.bench.ts'], ignored: ignoredTop, more: false });
      }

      if (url.startsWith('/v1/conversation/search')) {
        const params = new URLSearchParams(url.slice(url.indexOf('?')));
        const next = searchAnswers.shift();

        if (next !== undefined) {
          await next.gate;
          return json({ ...(next.body as object), gen: Number(params.get('gen')) });
        }

        return json({ scopeGen: 3, gen: Number(params.get('gen')), files: [{ path: 'src/match/pool.ts', matches: [{ line: 7, text: 'const pool = exact();' }] }], more: false });
      }

      if (url.startsWith('/v1/conversation/changes')) {
        const params = new URLSearchParams(url.slice(url.indexOf('?')));
        const from = params.get('from') ?? 'base';
        const to = params.get('to') ?? 'worktree';
        const answer = changesAnswers.shift();

        await changesGates.shift();

        // A queued refusal, by its `error`, answers 500.
        if (answer !== undefined && 'error' in answer) {
          return json(answer, 500);
        }

        return json(ticksOf(answer ?? (from === 'HEAD' ? UNCOMMITTED : { ...LIST, from, to, rows: from === 'base' ? LIST.rows : [{ path: `${to.slice(0, 1)}.ts`, status: 'A', stages: ['committed'], additions: 1, deletions: 0, binary: false, hash: 'x', viewed: false }, ...(to === C3 ? [{ path: 'src/match/pool.ts', status: 'M' as const, stages: ['committed' as const], additions: 1, deletions: 0, binary: false, hash: 'y', viewed: false }] : [])] })));
      }

      if (url === '/v1/conversation/worktree-base') {
        const sent = JSON.parse(String(init?.body)) as Record<string, unknown>;

        posts.push({ route: 'worktree-base', ...sent });

        const refused = await baseGates.shift();

        if (refused !== undefined) return json({ error: refused }, 409);
        return json({ path: sent['path'], base: sent['base'] });
      }

      if (url.startsWith('/v1/conversation/intents?')) {
        return json(intentsAnswer);
      }

      if (url === '/v1/conversation/viewed') {
        const { wt: _wt, ...sent } = JSON.parse(String(init?.body)) as Record<string, unknown>;

        posts.push(sent);
        await viewedGates.shift();
        return json({ path: sent['path'], hash: sent['hash'], viewed: sent['viewed'] });
      }

      if (url.startsWith('/v1/conversation/diff')) {
        return json({ path: 'src/match/pool.ts', status: 'M', patch: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n keep();\n', old: null, new: null, binary: false, tooLarge: null, partial: true, ...diffExtra(new URLSearchParams(url.slice(url.indexOf('?')))) });
      }

      if (url.startsWith('/v1/conversation/local-file?')) {
        const path = new URLSearchParams(url.slice(url.indexOf('?'))).get('path') ?? '';

        return path.endsWith('/') ? json({ path: `/wt/${path.replace(/\/$/, '')}`, name: 'x', kind: 'dir', contents: null, tooLarge: false, size: null, entries: [], more: false, modified: null }) : json({ error: 'No such file.' }, 404);
      }

      if (url.startsWith('/v1/conversation/file?')) {
        await fileGate;
        return json({ path: new URLSearchParams(url.slice(url.indexOf('?'))).get('path'), side: 'disk', contents: 'x', binary: false, tooLarge: false, bytes: 1, media: null, digest: 'd1' });
      }

      return json(serverAnswer(url, init));
    };
    const fetch = vi.fn(async (address: string, init?: RequestInit) => {
      const url = withoutWt(address);

      addresses.push({ url: address, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null });
      gets.push(url);

      const response = await respond(url, init);

      answered.push(url);
      return response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadDiff: async () => module, filePollMs: NO_FILE_POLL });
    const source = FakeSource.last!;

    pages.push(page);
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
    await rendered();
    source.emit('hello', { key: 'pk', groups: [], scope: scope(), sessions: [session], items: [], more: false, status: null, artifacts: [], unread: 0 });
    await rendered();
    return { source };
  };
  const openTab = async () => {
    root.querySelector<HTMLElement>('.changes-tab')!.click();
    await rendered();
    await flush();
    await flush();
    await flush();
  };
  /** The Files tab, opened from its tab in the column. */
  const openFilesTab = async () => {
    root.querySelector<HTMLElement>('[data-side="files"], [data-tab="files"]')!.click();
    await rendered();
    await flush();
    await flush();
    await flush();
  };
  const tree = () => root.querySelector<HTMLElement>('.changes-tree')!;
  const rows = () => [...tree().querySelectorAll<HTMLElement>('.tree-item')].map((one) => [one.querySelector('.tree-label')?.textContent ?? '', one.querySelector('.tree-sub')?.textContent ?? '']);
  const row = (label: string) => [...tree().querySelectorAll<HTMLElement>('.tree-item')].find((one) => one.querySelector('.tree-label')?.textContent === label)!;
  const listGets = () => gets.filter((url) => url.startsWith('/v1/conversation/changes'));
  /** Waits until `count` requests `match` takes have answered and the page has handled the last, which it does before the next task. */
  const handled = async (match: (url: string) => boolean, count = 1) => {
    await vi.waitFor(() => expect(answered.filter(match).length).toBeGreaterThanOrEqual(count));
    await flush();
  };


  return {
    get changesAnswers() { return changesAnswers; },
    get treeGates() { return treeGates; },
    get treeAnswers() { return treeAnswers; },
    get changesGates() { return changesGates; },
    get viewedGates() { return viewedGates; },
    get baseGates() { return baseGates; },
    get searchAnswers() { return searchAnswers; },
    set diffExtra(value: typeof diffExtra) { diffExtra = value; },
    get root() { return root; }, set root(value: typeof root) { root = value; },
    get gets() { return gets; }, set gets(value: typeof gets) { gets = value; },
    get addresses() { return addresses; },
    get worktreeAnswers() { return worktreeAnswers; },
    set browseRepos(value: unknown) { browseRepos = value; },
    get browseRefusals() { return browseRefusals; },
    set browseCounts(value: Record<string, number | null>) { browseCounts = value; },
    set browseUpstreams(value: typeof browseUpstreams) { browseUpstreams = value; },
    get ignoredTop() { return ignoredTop; }, set ignoredTop(value: typeof ignoredTop) { ignoredTop = value; },
    get folderAnswers() { return folderAnswers; }, set folderAnswers(value: typeof folderAnswers) { folderAnswers = value; },
    get folderGates() { return folderGates; }, set folderGates(value: typeof folderGates) { folderGates = value; },
    get fileGate() { return fileGate; }, set fileGate(value: typeof fileGate) { fileGate = value; },
    get posts() { return posts; }, set posts(value: typeof posts) { posts = value; },
    get stackAnswers() { return stackAnswers; }, set stackAnswers(value: typeof stackAnswers) { stackAnswers = value; },
    get pages() { return pages; }, set pages(value: typeof pages) { pages = value; },
    get viewer() { return viewer; }, set viewer(value: typeof viewer) { viewer = value; },
    get stackGates() { return stackGates; }, set stackGates(value: typeof stackGates) { stackGates = value; },
    set intentsAnswer(value: IntentsView) { intentsAnswer = value; },
    get scrolledIntents() { return scrolledIntents; },
    get layouts() { return layouts; },
    get collapses() { return collapses; },
    get flush() { return flush; },
    get module() { return module; },
    get start() { return start; },
    get openTab() { return openTab; },
    get openFilesTab() { return openFilesTab; },
    get tree() { return tree; },
    get rows() { return rows; },
    get row() { return row; },
    get listGets() { return listGets; },
    get handled() { return handled; },
  };
}
