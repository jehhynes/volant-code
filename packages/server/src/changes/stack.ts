import { t } from '@volant/shared/language/serverTexts';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { CodeHost, PullStack, StackPull, StackQuery, StackResult } from '@volant/domain/contract/codeHost';
import type { Link } from '@volant/domain/model';
import { endSentence } from '@volant/domain/sentence';
import { isPullRequest, linkKey } from '@volant/domain/links/linkKinds';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { commitInfo, etagOf } from './changes.js';
import type { CommitInfo } from './changes.js';
import { NO_BASES, readRefs, refPatterns, resolveBase, resolveUpstream, shortRef } from './baseRef.js';
import type { Bases, BaseSource, ResolvedBase, ResolvedUpstream, UpstreamState } from './baseRef.js';
import type { RouteReply } from '../routes/routeHandler.js';
import { nodeGit } from '../git/command.js';
import type { Git } from '../git/command.js';
import { readInTarget } from '../access/tabsTarget.js';
import type { TabsTarget } from '../access/tabsTarget.js';

/**
 * The Changes tab's stacked bases: the branches the current branch was stacked on, found only
 * from what was recorded, in this order: the code host's native stack, the pull request's base, the local reflog, then the remote default branch.
 * Ancestry only measures each recorded link; nothing is fetched.
 */

export interface StackLink {
  name: string;
  /** Below the current branch (a base), or above it in a GitHub stack. */
  relation: 'below' | 'above';
  labels: string[];
  pr?: { number: number; state: StackPull['state']; url: string };
  /** The commit the link is measured at, and where it came from; null when this clone does not have it. */
  tip: string | null;
  /** Where the current branch left this link, when that is a commit the range routes accept; else null and the link is incomplete. */
  forkPoint: string | null;
  /** Commits this link has that the current branch lacks (below), or that the current branch has and it lacks (above, `lacks`). */
  behind: number | null;
  lacks?: number | null;
  upstreamMissing: boolean;
  branchDeleted: boolean;
  /** The link's GitHub commit is not in this clone. */
  notInClone: boolean;
  /** A local branch of this name is at another commit than GitHub's. */
  localDiffers: boolean;
  workItem?: { id: number; title: string };
  /** The current branch's commits that sit on this link: from the next link's fork point to this one's, newest first. */
  commitIds: string[];
  more: boolean;
  actions: { expand: boolean; diffSince: boolean };
}

export interface StackView {
  /** The repository's name, its main checkout's folder name, and the worktree's top folder. */
  repo: string;
  root: string;
  /** The current branch, null when HEAD is detached. */
  branch: string | null;
  head: string;
  /** The current branch's own commits, from its nearest base's fork point, newest first. */
  commitIds: string[];
  /** Each listed commit's first parent, subject and author and committer dates, for commits past the `changes` answer's 200, and the paths it changes, at most {@link MAX_INFO_FILES}, so the tree's filter finds a commit by a file. */
  infos: (CommitInfo & { files: string[] })[];
  more: boolean;
  /** A link was unknown, could not be measured, or the chain hit its bound. */
  incomplete: boolean;
  pending: boolean;
  /** With at, text precedes the observation age, which the page formats at each draw. */
  notice: { text: string; title?: string; at: number | null } | null;
  /** The current branch's pull request when it is merged or closed, so the tree can say so. */
  pr?: { number: number; state: StackPull['state']; url: string };
  links: StackLink[];
  /**
   * The base (`ref`), where it came from and a named one this clone lacks (`missing`), the base without the view's override (`repository`),
   * how far behind it HEAD is, and when this clone last fetched.
   */
  main: { ref: string | null; source: BaseSource; missing?: string; repository: string | null; behind: number | null; fetchedAt: number | null };
  /**
   * The current branch's upstream, null for a detached HEAD: its ref and how it relates (`baseRef.resolveUpstream`), how far HEAD is ahead of
   * and behind it as of the last fetch or push (null when not measured), and the own commits not on it, newest first.
   */
  upstream: StackUpstream | null;
  /** The branches a view's base may be changed to: remote then local, at most {@link MAX_REFS} of each. */
  refs: { remote: string[]; local: string[] };
}

export interface StackUpstream {
  ref: string;
  state: UpstreamState;
  ahead: number | null;
  behind: number | null;
  /** The listed own commits (`StackView.commitIds`) not on the upstream; every one of them for `none` and `base`; null when git could not tell. */
  unpushed: string[] | null;
  fetchedAt: number | null;
}

/** The most links followed below the current branch, and the most commit IDs listed per link. */
export const MAX_LINKS = 10;
export const MAX_LINK_COMMITS = 200;
export const MAX_INFO_FILES = 300;
/** The most remote and local branch names the stack lists for Change base. */
export const MAX_REFS = 500;
/** How long a GitHub observation is used, the whole GitHub phase may take, and the route waits for it before answering `pending`. */
export const GITHUB_KEPT_MS = 5 * 60_000;
export const GITHUB_DEADLINE_MS = 3_000;
export const GITHUB_WAIT_MS = 800;
/** How long a sign-in or rate-limit failure holds off the next GitHub read, unless the page refreshes. */
export const GITHUB_STOP_MS = 60_000;

const SHA = /^[0-9a-f]{40,64}$/;

export interface PageStackDeps {
  git?: Git;
  /** The registered code hosts; a branch's pull request is read from the first that recognizes its link or a remote. */
  codeHosts?: readonly CodeHost[];
  /** The URL of the work item's verified pull request link, when it has one. */
  pullLink?(workItemId: number): string | null;
  /** The work item that used the worktree at `path` last. */
  workItemAt?(path: string): { id: number; title: string } | null;
  now?(): number;
}

const out = (result: { stdout: Buffer }) => result.stdout.toString('utf8');

/**
 * The canonical URL of the pull request a work item's ticket links to, as `kinds` tell one: the newest a session reported, else the
 * newest its text mentions.
 */
export function pullLinkOf(kinds: LinkKinds, store: { workItem(id: number): { ticketId: number } | null; linksFor(ticketId: number): Link[] }, workItemId: number): string | null {
  const ticketId = store.workItem(workItemId)?.ticketId;
  const pulls = (ticketId === undefined ? [] : store.linksFor(ticketId))
    .filter((link) => isPullRequest(kinds, link.target))
    .sort((a, b) => Number(a.mentioned) - Number(b.mentioned) || b.reportedAt - a.reportedAt);

  return pulls[0] === undefined ? null : linkKey(kinds, pulls[0].target);
}

interface ReflogEntry {
  sha: string;
  time: number;
  subject: string;
}

/** A ref's reflog, newest first; empty when it has none. */
async function reflog(git: Git, cwd: string, ref: string): Promise<ReflogEntry[]> {
  const read = await git(['log', '-g', '--no-color', '--date=unix', '--format=%H%x1f%gd%x1f%gs', ref, '--'], cwd);

  if (read.code !== 0) {
    return [];
  }

  return out(read)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [sha = '', selector = '', ...subject] = line.split('\x1f');

      return { sha, time: Number(/@\{(\d+)\}$/.exec(selector)?.[1] ?? NaN), subject: subject.join('\x1f') };
    });
}

/** What git knows about the repository, read once per stack read. */
interface Repo {
  root: string;
  head: string;
  branch: string | null;
  /** Local branches' tips and upstream tracking, by short name. */
  branches: Map<string, { sha: string; gone: boolean }>;
  /** Each worktree's path by its branch's short name, and every worktree's path. */
  worktreeOf: Map<string, string>;
  worktrees: string[];
  /** The base's ref (`origin/main`) and its short name (`main`), as `resolveBase` found it, and the upstream (`resolveUpstream`). */
  baseRef: string | null;
  baseName: string | null;
  resolved: ResolvedBase;
  upstream: ResolvedUpstream | null;
  /** The merge base with the remote default branch, and the commits a range may start from (`readChanges`). */
  base: string | null;
  starts: Set<string>;
  fetchHead: string;
  /** Remote branches' tips, by `remote/name`. */
  remoteRefs: Map<string, string>;
  /** The main checkout's folder name, which names the repository. */
  repo: string;
  remotes: Map<string, string>;
}

/**
 * The repositories (`owner/name`) on `host` a worktree's branch is read in: its pull requests' (`into`, upstream's, else origin's) and its
 * head's (`head`, origin's, else upstream's); null when no remote is on `host`.
 */
function branchRepositories(host: CodeHost, repo: Pick<Repo, 'remotes'>): { into: string; head: string } | null {
  const origin = host.repositoryOf(repo.remotes.get('origin') ?? '');
  const into = host.repositoryOf(repo.remotes.get('upstream') ?? '') ?? origin;

  return into === null ? null : { into, head: origin ?? into };
}

/**
 * Whether a linked pull request's settled answer is not the worktree's branch's: it is missing, or its head is another branch or the branch of
 * another repository than the one the branch's own pull request is read by (`branchRepositories`); false while GitHub has not answered.
 */
function otherBranch(host: CodeHost, repo: Pick<Repo, 'remotes' | 'branch'>, read: StackResult): boolean {
  if (read.state === 'unavailable') {
    return false;
  }

  const pull = read.state === 'found' ? read.pr : read.closed;
  const head = branchRepositories(host, repo)?.head;

  return pull === undefined || pull.head !== repo.branch || pull.headRepo === null || head === undefined || pull.headRepo.toLowerCase() !== head.toLowerCase();
}

async function readRepo(root: string, git: Git, bases: Bases): Promise<Repo | { error: string }> {
  const [head, symbolic, worktrees, paths, remotes, table] = await Promise.all([
    git(['rev-parse', '--verify', 'HEAD'], root),
    git(['symbolic-ref', '-q', '--short', 'HEAD'], root),
    git(['worktree', 'list', '--porcelain', '-z'], root),
    git(['rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD', '--git-common-dir'], root),
    git(['config', '--get-regexp', '^remote\\..*\\.url$'], root),
    readRefs(root, git, bases),
  ]);
  const headSha = out(head).trim();

  if (head.code !== 0 || !SHA.test(headSha)) {
    return { error: t('git.noCommit.error') };
  }

  if (table === null) {
    return { error: t('git.branchesUnread.error') };
  }

  const branches = new Map<string, { sha: string; gone: boolean }>();
  const remoteRefs = new Map<string, string>();

  // A branch's upstream is gone when it names a ref this clone no longer has, as `%(upstream:track)` says `[gone]`, without walking history.
  for (const [name, { sha, upstream }] of table.refs) {
    if (name.startsWith('refs/heads/')) {
      branches.set(name.slice('refs/heads/'.length), { sha, gone: upstream !== '' && !table.refs.has(upstream) });
    } else if (name.startsWith('refs/remotes/')) {
      remoteRefs.set(name.slice('refs/remotes/'.length), sha);
    }
  }

  const worktreeOf = new Map<string, string>();
  const allWorktrees: string[] = [];
  let path: string | null = null;

  for (const field of out(worktrees).split('\0')) {
    if (field.startsWith('worktree ')) {
      path = field.slice('worktree '.length);
      allWorktrees.push(path);
    } else if (field.startsWith('branch refs/heads/') && path !== null) {
      worktreeOf.set(field.slice('branch refs/heads/'.length), path);
    }
  }

  // The one base resolver the changes route uses too: the view's base, the repository's, then origin/HEAD, origin/main, origin/master.
  const resolved = await resolveBase(root, table, bases, git);
  const baseRef = resolved.ref;
  const base = resolved.mergeBase;
  const listed = base === null ? null : await git(['rev-list', '--parents', `${base}..HEAD`, '--'], root);
  const starts = new Set<string>(base === null ? [] : [base]);

  for (const line of listed === null ? [] : out(listed).split('\n')) {
    line
      .split(' ')
      .filter((sha) => SHA.test(sha))
      .forEach((sha) => starts.add(sha));
  }

  const remoteUrls = new Map<string, string>();

  for (const line of out(remotes).split('\n')) {
    const match = /^remote\.(.+)\.url (.+)$/.exec(line.trim());

    if (match !== null) {
      remoteUrls.set(match[1]!, match[2]!);
    }
  }

  return {
    root,
    head: headSha,
    branch: symbolic.code === 0 && out(symbolic).trim() !== '' ? out(symbolic).trim() : null,
    branches,
    worktreeOf,
    worktrees: allWorktrees,
    baseRef,
    baseName: branchOf(resolved.full),
    resolved,
    upstream: resolveUpstream(table, resolved),
    base,
    starts,
    fetchHead: out(paths).trim().split('\n')[0] ?? '',
    remoteRefs,
    repo: basename(dirname(out(paths).trim().split('\n')[1] ?? root)) || basename(root),
    remotes: remoteUrls,
  };
}

/** The branch a base ref names: a local branch's whole name (`release/2.4`), a remote-tracking branch's without its remote, a tag's name. */
function branchOf(full: string | null): string | null {
  if (full === null) {
    return null;
  }

  const remote = /^refs\/remotes\/[^/]+\/(.+)$/.exec(full);

  return remote !== null ? remote[1]! : shortRef(full);
}

/**
 * What the stack's answer depends on in git: HEAD's name and commit, every local and remote branch with its configured upstream and each other
 * ref (a tag) `bases` could name, and the times
 * of the reflogs it reads (each worktree's HEAD and each local branch's) and of `FETCH_HEAD`, and the remotes' URLs, which decide the GitHub
 * repository: four git commands and a `stat` per reflog.
 */
async function stateKey(root: string, git: Git, bases: Bases): Promise<string | null> {
  const [head, refs, dirs, remotes] = await Promise.all([
    git(['rev-parse', '--symbolic-full-name', 'HEAD', 'HEAD'], root),
    git(['for-each-ref', '--format=%(refname) %(objectname) %(upstream) %(symref)', ...refPatterns(bases)], root),
    git(['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-path', 'FETCH_HEAD'], root),
    git(['config', '--get-regexp', '^remote\\..*\\.url$'], root),
  ]);

  if (head.code !== 0 || refs.code !== 0 || dirs.code !== 0) {
    return null;
  }

  const [common = '', fetchHead = ''] = out(dirs).trim().split('\n');
  const time = async (path: string) => {
    try {
      return String((await stat(path, { bigint: true })).mtimeNs);
    } catch {
      return '-';
    }
  };
  const worktreeLogs = await (async () => {
    try {
      return (await readdir(join(common, 'worktrees'))).map((one) => join(common, 'worktrees', one, 'logs', 'HEAD'));
    } catch {
      return [];
    }
  })();
  const branches = out(refs)
    .split('\n')
    .map((line) => line.split(' ')[0] ?? '')
    .filter((name) => name.startsWith('refs/heads/'));
  const times = await Promise.all([fetchHead, join(common, 'logs', 'HEAD'), ...worktreeLogs, ...branches.map((name) => join(common, 'logs', ...name.split('/')))].map(time));

  return `${out(head)}\n${out(refs)}\n${out(remotes)}\n${times.join(' ')}`;
}

/** A link found in the local reflog, or why none was. */
type ReflogLink = { name: string } | { base: true } | { unknown: true } | { none: true };

/**
 * The branch `name` was created from, as its reflog records it (`branch: Created from <ref>`, or for `Created from HEAD` the worktree HEAD
 * reflog's `checkout: moving from <prev> to <name>` at that time), used only when unambiguous, that branch was not renamed into or recreated
 * since, and `name` was not rebased onto something else since. A parent renamed since is followed to its name now.
 */
async function reflogParent(repo: Repo, name: string, git: Git): Promise<ReflogLink> {
  const own = await reflog(git, repo.root, `refs/heads/${name}`);
  const created = own.at(-1);
  const from = created === undefined ? null : /^branch: Created from (.+)$/.exec(created.subject)?.[1];

  if (created === undefined || from == null) {
    return { none: true };
  }

  let parent: string | null;

  if (from === 'HEAD') {
    const moves = (await Promise.all(repo.worktrees.map((path) => reflog(git, path, 'HEAD'))))
      .flat()
      .filter((entry) => entry.time === created.time && entry.subject.endsWith(` to ${name}`))
      .map((entry) => /^checkout: moving from (.+) to .+$/.exec(entry.subject)?.[1])
      .filter((one): one is string => one !== undefined);

    if (new Set(moves).size !== 1) {
      return { unknown: true };
    }

    parent = moves[0]!;
  } else {
    parent = from.startsWith('refs/heads/') ? from.slice('refs/heads/'.length) : from;
  }

  if (parent === repo.baseRef || parent === repo.baseName || parent === `refs/remotes/${repo.baseRef}`) {
    return { base: true };
  }

  if (SHA.test(parent) || /^[0-9a-f]{7,}$/.test(parent)) {
    return { unknown: true };
  }

  // Renamed since: its reflog moved to the new name with a `Branch: renamed` entry.
  if (!repo.branches.has(parent)) {
    const renamed = await Promise.all(
      [...repo.branches.keys()].map(async (other) => ((await reflog(git, repo.root, `refs/heads/${other}`)).some((entry) => entry.time >= created.time && entry.subject === `Branch: renamed refs/heads/${parent} to refs/heads/${other}`) ? other : null)),
    );
    const found = renamed.filter((one): one is string => one !== null);

    if (found.length !== 1) {
      return found.length === 0 && repo.remotes.size > 0 && parent.includes('/') ? { base: true } : { unknown: true };
    }

    parent = found[0]!;
  } else {
    const theirs = await reflog(git, repo.root, `refs/heads/${parent}`);
    const recreated = (theirs.at(-1)?.time ?? 0) > created.time;
    const renamedInto = theirs.some((entry) => entry.time > created.time && entry.subject.endsWith(` to refs/heads/${parent}`) && entry.subject.startsWith('Branch: renamed'));

    if (recreated || renamedInto) {
      return { unknown: true };
    }
  }

  // Rebased elsewhere since: each later rebase must be onto a commit of the parent.
  for (const entry of own) {
    const onto = new RegExp(`^rebase \\(finish\\): refs/heads/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} onto ([0-9a-f]+)$`).exec(entry.subject)?.[1];

    if (onto !== undefined && (await git(['merge-base', '--is-ancestor', onto, `refs/heads/${parent}`], repo.root)).code !== 0) {
      return { unknown: true };
    }
  }

  return { name: parent };
}

/** One code host observation of the current branch, kept apart from the git cache. */
interface GithubSeen {
  read: StackResult;
  at: number;
}

/** Where the current branch's pull request is read: the work item's linked one, else by branch in the upstream or origin repository. */
interface Target {
  key: string;
  /** The repository (`owner/name`) the pull request is in. */
  repo: string;
  host: CodeHost;
  query: StackQuery;
  /** Whether it is the work item's linked pull request, used only while its head is the worktree's branch. */
  linked: boolean;
}

/** The chain of links below the current branch, before it is measured. */
interface Planned {
  name: string;
  relation: 'below' | 'above';
  labels: string[];
  pull?: StackPull;
}

interface Built {
  view: Omit<StackView, 'pending' | 'notice'>;
  chain: string[];
  /** Each link's worktree, whose work item is looked up at each answer. */
  worktreeOf: Map<string, string>;
}

type Answer = { view: StackView; worktreeOf: Map<string, string> };

export class PageStack {
  constructor(private readonly deps: PageStackDeps) {}

  /** The last answer per worktree, by its git state. */
  readonly #kept = new Map<string, { key: string; built: Built; githubAt: number | null; githubKey: string | null; repo: Pick<Repo, 'remotes' | 'branch'> }>();
  /** GitHub observations by `owner/name head` or linked pull request. */
  readonly #github = new Map<string, GithubSeen>();
  /** The last failed GitHub read per target, kept apart so it never replaces an observation. */
  readonly #failed = new Map<string, GithubSeen>();
  /** GitHub reads still running, by the same key. */
  readonly #githubReads = new Map<string, Promise<GithubSeen>>();
  /** Stack reads running, by worktree and git state. */
  readonly #flights = new Map<string, Promise<Answer | { error: string }>>();

  get #git(): Git {
    return this.deps.git ?? nodeGit;
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /**
   * The current branch's code host target, or null when no code host recognizes its linked pull request or a remote. The work item's linked pull
   * request counts only for a work item with one worktree (`TabsTarget.pullFor`), since another worktree has another branch, and only when it is
   * in the repository the branch's own pull request would be read in and the worktree is on a branch, which its head must be once read
   * (`otherBranch`).
   */
  #target(repo: Pick<Repo, 'remotes' | 'branch'>, workItemId: number | null): Target | null {
    const hosts = this.deps.codeHosts ?? [];
    const linked = workItemId === null ? null : (this.deps.pullLink?.(workItemId) ?? null);
    const linkHost = linked === null ? -1 : hosts.findIndex((host) => host.repositoryOf(linked) !== null);
    const linkRepo = linkHost < 0 ? null : hosts[linkHost]!.repositoryOf(linked!)!;

    // Keys name the host, and keep each host's spelling, which it may compare case-sensitively.
    if (linkRepo !== null && repo.branch !== null && branchRepositories(hosts[linkHost]!, repo)?.into.toLowerCase() === linkRepo.toLowerCase()) {
      return { key: `${linkHost} ${linked}`, repo: linkRepo, host: hosts[linkHost]!, query: { pullRequest: linked! }, linked: true };
    }

    if (repo.branch === null) {
      return null;
    }

    for (const [index, host] of hosts.entries()) {
      const repositories = branchRepositories(host, repo);

      if (repositories !== null) {
        const { into, head: headRepository } = repositories;

        return { key: `${index} ${into} ${headRepository} ${repo.branch}`, repo: into, host, query: { repository: into, headRepository, branch: repo.branch }, linked: false };
      }
    }

    return null;
  }

  /**
   * GitHub's answer for a target: a kept observation under {@link GITHUB_KEPT_MS} unless `refresh`, else one read within
   * {@link GITHUB_DEADLINE_MS}. After a sign-in or rate-limit failure, none is read for {@link GITHUB_STOP_MS} unless `refresh`.
   */
  #readGithub(target: Target, refresh: boolean): Promise<GithubSeen> | GithubSeen | null {
    const kept = this.#github.get(target.key);
    const failed = this.#failed.get(target.key);

    if (!refresh && kept !== undefined && this.#now() - kept.at < GITHUB_KEPT_MS && (failed === undefined || failed.at < kept.at)) {
      return kept;
    }

    if (!refresh && failed !== undefined && failed.read.state === 'unavailable' && failed.read.stop && this.#now() - failed.at < GITHUB_STOP_MS) {
      return failed;
    }

    const running = this.#githubReads.get(target.key);

    if (running !== undefined) {
      return running;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GITHUB_DEADLINE_MS);
    const read = Promise.resolve()
      .then(() => target.host.stack(target.query, controller.signal))
      .catch((error: unknown): StackResult => ({ state: 'unavailable', reason: (error as Error).message, stop: false }))
      .then((answer): GithubSeen => {
        clearTimeout(timer);
        this.#githubReads.delete(target.key);

        const seen = { read: controller.signal.aborted && answer.state === 'unavailable' ? { ...answer, reason: t('changes.stack.hostSlow.error', { host: target.host.label, seconds: String(GITHUB_DEADLINE_MS / 1000) }) } : answer, at: this.#now() };

        // A failed read never replaces a successful observation, which is then used as stale.
        if (answer.state === 'unavailable') {
          this.#failed.set(target.key, seen);
        } else {
          this.#github.set(target.key, seen);
          this.#failed.delete(target.key);
        }

        return seen;
      });

    this.#githubReads.set(target.key, read);
    return read;
  }

  /**
   * `GET /v1/conversation/stack?pageKey=<page key>&wt=<worktree>[&refresh=1]`: the worktree's `StackView`. Answers from git within its own
   * time; when GitHub has not answered within {@link GITHUB_WAIT_MS}, `pending` is true and the page asks again.
   */
  async stack(scope: TabsTarget, refresh: unknown = null, bases: Bases = NO_BASES): Promise<RouteReply<StackView & { scopeGen: number }>> {
    const read = await readInTarget(scope, (now) => this.#read(now, refresh === '1', bases));

    if (!('value' in read)) {
      return read;
    }

    const answer = read.value;

    if ('error' in answer) {
      return { status: 409, body: answer };
    }

    // Work items are looked up at each answer, after the cache, so a newly linked one shows at once.
    const links = answer.view.links.map((link) => {
      const worktree = answer.worktreeOf.get(link.name);
      const workItem = worktree === undefined ? null : (this.deps.workItemAt?.(worktree) ?? null);

      return workItem === null ? link : { ...link, workItem };
    });
    const body = { scopeGen: read.target.scopeGen, ...answer.view, links };

    return { status: 200, body, etag: etagOf(body) };
  }

  async #read(scope: TabsTarget, refresh: boolean, bases: Bases): Promise<Answer | { error: string }> {
    const root = scope.folder;
    const key = await this.#stateKey(root, bases);
    const flightKey = `${root}\n${scope.pullFor ?? ''}\n${refresh ? 'refresh' : ''}\n${key ?? Math.random()}`;
    const flying = this.#flights.get(flightKey);

    if (flying !== undefined) {
      return flying;
    }

    const flight = this.#fly(scope, key, refresh, bases).finally(() => this.#flights.delete(flightKey));

    this.#flights.set(flightKey, flight);
    return flight;
  }

  /** The worktree's git state (`stateKey`) with the bases the view and its repository name, which decide the answer too. */
  async #stateKey(root: string, bases: Bases): Promise<string | null> {
    const key = await stateKey(root, this.#git, bases);

    return key === null ? null : `${bases.view ?? ''}\n${bases.repository ?? ''}\n${key}`;
  }

  async #fly(scope: TabsTarget, key: string | null, refresh: boolean, bases: Bases): Promise<Answer | { error: string }> {
    const root = scope.folder;

    for (let attempt = 0; ; attempt++) {
      const kept = this.#kept.get(root);
      // While git's state is as kept, the kept answer is checked against GitHub alone, without reading the repository again.
      const hit = !refresh && kept !== undefined && key !== null && kept.key === key;
      const repo = hit ? null : await readRepo(root, this.#git, bases);

      if (repo !== null && 'error' in repo) {
        return repo;
      }

      const known = repo ?? kept!.repo;
      let target = this.#target(known, scope.pullFor);
      let { github, settled, used } = await this.#consult(target, refresh);

      // The linked pull request is another branch's: the worktree's branch's is read, as for a work item with none.
      if (target?.linked === true && used !== null && otherBranch(target.host, known, used.read)) {
        target = this.#target(known, null);
        ({ github, settled, used } = await this.#consult(target, refresh));
      }

      const pending = github instanceof Promise && settled === null;
      const state = this.#githubState(target, settled, pending, used);

      // The kept answer stands while it was built from the same observation: the same target's, of the same time.
      if (hit && !pending && kept!.githubAt === (used?.at ?? null) && kept!.githubKey === (target?.key ?? null)) {
        return { view: { ...kept!.built.view, ...state }, worktreeOf: kept!.built.worktreeOf };
      }

      const read = repo ?? (await readRepo(root, this.#git, bases));

      if ('error' in read) {
        return read;
      }

      const built = await this.#build(read, used?.read ?? null, target);
      const after = await this.#stateKey(root, bases);

      // git moved during the read: read once more, so the answer is never older than the request.
      if (after !== key && attempt === 0) {
        key = after;
        continue;
      }

      if (after !== null && !pending) {
        this.#kept.set(root, { key: after, built, githubAt: used?.at ?? null, githubKey: target?.key ?? null, repo: { remotes: read.remotes, branch: read.branch } });
      }

      return { view: { ...built.view, ...state }, worktreeOf: built.worktreeOf };
    }
  }

  /**
   * GitHub's answer for `target` within {@link GITHUB_WAIT_MS} (`settled`, null while it runs), and the answer used: that one, or while GitHub is
   * pending or unavailable a successful observation, as stale; only without one does the chain fall to the reflog.
   */
  async #consult(target: Target | null, refresh: boolean): Promise<{ github: Promise<GithubSeen> | GithubSeen | null; settled: GithubSeen | null; used: GithubSeen | null }> {
    const github = target === null ? null : this.#readGithub(target, refresh);
    const settled = github instanceof Promise ? await Promise.race([github, new Promise<null>((resolve) => setTimeout(() => resolve(null), GITHUB_WAIT_MS))]) : github;
    const observed = target === null ? null : (this.#github.get(target.key) ?? null);

    return { github, settled, used: settled !== null && settled.read.state !== 'unavailable' ? settled : observed };
  }

  /** The evidence owner supplies display text and the observation time; the page formats its age. */
  #githubState(target: Target | null, settled: GithubSeen | null, pending: boolean, used: GithubSeen | null): Pick<StackView, 'pending' | 'notice'> {
    if (target === null || pending) {
      return { pending, notice: null };
    }

    const failed = settled?.read.state === 'unavailable' ? settled.read : null;

    if (used !== null && failed === null) {
      return { pending: false, notice: null };
    }

    const reason = failed?.reason ?? t('changes.stack.hostUnread.error', { host: target.host.label });
    const text = used === null
      ? endSentence(t('changes.stack.hostUnreadWhy.error', { host: target.host.label, why: reason }))
      : t('changes.stack.stale.note', { host: target.host.label });

    return { pending: false, notice: { text, title: reason, at: used?.at ?? null } };
  }

  /** The links, from GitHub's stack or pull request base when GitHub found one, else from the reflog, measured against HEAD. */
  async #build(repo: Repo, github: StackResult | null, target: Target | null): Promise<Built> {
    const git = this.#git;
    const planned: Planned[] = [];
    let incomplete = false;
    let stop = false;
    let pr: StackView['pr'];
    const seen = new Set<string>(repo.branch === null ? [] : [repo.branch]);
    const isBase = (name: string) => name === repo.baseName || name === repo.baseRef;

    if (github?.state === 'found' && github.stack !== null) {
      const stack: PullStack = github.stack;
      const at = stack.members.findIndex((member) => member.number === github.pr.number);

      for (let index = at - 1; index >= 0; index--) {
        planned.push({ name: stack.members[index]!.head, relation: 'below', labels: [], pull: stack.members[index]! });
        seen.add(stack.members[index]!.head);
      }

      if (!isBase(stack.trunk) && !seen.has(stack.trunk)) {
        planned.push({ name: stack.trunk, relation: 'below', labels: [] });
      }

      for (const member of stack.members.slice(at + 1)) {
        planned.push({ name: member.head, relation: 'above', labels: [], pull: member });
      }

      incomplete ||= !stack.complete;
      stop = true;
    } else if (github?.state === 'found') {
      if (!isBase(github.pr.base)) {
        planned.push({ name: github.pr.base, relation: 'below', labels: [] });
        seen.add(github.pr.base);
      } else {
        stop = true;
      }
    } else if (github?.state === 'absent' && github.closed !== undefined) {
      pr = { number: github.closed.number, state: github.closed.state, url: github.closed.url };
    }

    if (github?.state === 'absent' && github.several === true) {
      incomplete = true;
      stop = true;
    }

    // Below the last link GitHub gave, or the current branch: the reflog, as historical evidence only.
    let from = planned.filter((one) => one.relation === 'below').at(-1)?.name ?? repo.branch;

    while (!stop && from !== null && repo.branches.has(from) && planned.filter((one) => one.relation === 'below').length < MAX_LINKS) {
      const found = await reflogParent(repo, from, git);

      if ('none' in found || 'base' in found) {
        break;
      }

      if ('unknown' in found) {
        incomplete = true;
        break;
      }

      if (isBase(found.name)) {
        break;
      }

      if (seen.has(found.name)) {
        incomplete = true;
        break;
      }

      planned.push({ name: found.name, relation: 'below', labels: [t('changes.stack.localHistory.label')] });
      seen.add(found.name);
      from = found.name;
    }

    if (planned.filter((one) => one.relation === 'below').length >= MAX_LINKS) {
      incomplete = true;
    }

    // A base this clone has only as a remote branch is read from the remote of the repository the pull request targets first.
    const remotes = [...repo.remotes].filter(([, url]) => target !== null && target.host.repositoryOf(url)?.toLowerCase() === target.repo.toLowerCase()).map(([name]) => name);
    const order = [...new Set([...remotes, 'origin', 'upstream'])];
    const links = await Promise.all(planned.map((one) => this.#measure(repo, one, order)));
    const below = links.filter((link) => link.relation === 'below');

    incomplete ||= below.some((link) => link.forkPoint === null && !link.branchDeleted && link.pr?.state !== 'merged');

    // Each link's commits run from the next lower link's fork point (or the merge base) to its own.
    const lower = (index: number) => below.slice(index + 1).find((link) => link.forkPoint !== null)?.forkPoint ?? repo.base;

    for (const [index, link] of below.entries()) {
      if (link.forkPoint === null) {
        continue;
      }

      const ids = await this.#ids(repo, lower(index), link.forkPoint);

      link.commitIds = ids.ids;
      link.more = ids.more;
      link.actions.expand = ids.ids.length > 0;
    }

    const ownFrom = below.find((link) => link.forkPoint !== null)?.forkPoint ?? repo.base;
    const own = await this.#ids(repo, ownFrom, 'HEAD');
    const listed = [...own.ids, ...below.flatMap((link) => link.commitIds)];
    // Each record starts with a record separator: the commit's fields, then the paths it changes, NUL-separated.
    // A merge's paths are those of its remerge diff, as the Changes tab shows the merge; git before 2.36 lists its first parent's.
    const logOf = (merges: string) => git(['log', '-z', '--no-walk=unsorted', '--no-color', '--no-show-signature', '--no-renames', `--diff-merges=${merges}`, '--name-only', '--format=%x1e%H%x1f%P%x1f%at%x1f%ct%x1f%s', ...listed, '--'], repo.root);
    const remerged = listed.length === 0 ? null : await logOf('remerge');
    const logged = remerged !== null && remerged.code !== 0 && remerged.stderr.includes('remerge') ? await logOf('first-parent') : remerged;
    const infos =
      logged === null || logged.code !== 0
        ? []
        : out(logged)
            .split('\x1e')
            .filter((record) => record.trim() !== '')
            .map((record) => {
              const [head = '', ...paths] = record.split('\0');
              const [sha = '', parents = '', authored = '0', committed = '0', ...subject] = head.split('\x1f');
              const files = paths.map((path) => path.replace(/^\n/, '')).filter((path) => path !== '');

              return { ...commitInfo(sha, parents, subject.join('\x1f'), authored, committed), files: files.slice(0, MAX_INFO_FILES) };
            });
    const [behindMain, fetched, upstream] = await Promise.all([
      repo.resolved.full === null ? null : git(['rev-list', '--count', `HEAD..${repo.resolved.full}`, '--'], repo.root),
      stat(repo.fetchHead).catch(() => null),
      this.#upstream(repo, ownFrom, own.ids),
    ]);
    const fetchedAt = fetched === null ? null : Math.floor(fetched.mtimeMs);
    const { ref: mainRef, source, missing, repository } = repo.resolved;

    return {
      chain: planned.map((one) => one.name),
      worktreeOf: repo.worktreeOf,
      view: {
        repo: repo.repo,
        root: repo.root,
        branch: repo.branch,
        head: repo.head,
        commitIds: own.ids,
        infos,
        more: own.more,
        incomplete,
        ...(pr === undefined ? {} : { pr }),
        links,
        main: { ref: mainRef, source, ...(missing === undefined ? {} : { missing }), repository, behind: behindMain !== null && behindMain.code === 0 ? Number(out(behindMain).trim()) : null, fetchedAt },
        upstream: upstream === null ? null : { ...upstream, fetchedAt },
        refs: {
          remote: [...repo.remoteRefs.keys()].filter((name) => !name.endsWith('/HEAD')).sort().slice(0, MAX_REFS),
          local: [...repo.branches.keys()].sort().slice(0, MAX_REFS),
        },
      },
    };
  }

  /**
   * The upstream's counts and the own commits not on it: `rev-list --left-right --count` against a tracked or untracked upstream, and, when HEAD
   * is ahead, the commits it has that the upstream lacks, at most {@link MAX_LINK_COMMITS} + 1. Without an upstream, or one that tracks the base,
   * every own commit is unpushed; a gone upstream is not measured. Which commits are unpushed is null when git could not list them.
   */
  async #upstream(repo: Repo, from: string | null, own: readonly string[]): Promise<Omit<StackUpstream, 'fetchedAt'> | null> {
    const upstream = repo.upstream;

    if (upstream === null) {
      return null;
    }

    if (upstream.state === 'gone') {
      return { ref: upstream.ref, state: upstream.state, ahead: null, behind: null, unpushed: [] };
    }

    if (upstream.state === 'none' || upstream.state === 'base') {
      return { ref: upstream.ref, state: upstream.state, ahead: own.length, behind: null, unpushed: [...own] };
    }

    const counted = await this.#git(['rev-list', '--left-right', '--count', `HEAD...${upstream.full}`, '--'], repo.root);
    const [ahead, behind] = counted.code === 0 ? out(counted).trim().split(/\s+/).map(Number) : [];
    const valid = (count: number | undefined): number | null => (count === undefined || !Number.isSafeInteger(count) ? null : count);
    // Over the own commits' interval, newest first as they are listed, so each listed one is classified: those the upstream lacks.
    const notOn = valid(ahead) === 0 ? null : await this.#git(['rev-list', `--max-count=${MAX_LINK_COMMITS + 1}`, from === null ? 'HEAD' : `${from}..HEAD`, `^${upstream.full}`, '--'], repo.root);
    const missing = notOn === null ? new Set<string>() : notOn.code === 0 ? new Set(out(notOn).split('\n').filter((sha) => SHA.test(sha))) : null;

    return { ref: upstream.ref, state: upstream.state, ahead: valid(ahead), behind: valid(behind), unpushed: missing === null ? null : own.filter((sha) => missing.has(sha)) };
  }

  /** The commits from `from` (exclusive) to `to`, newest first, at most {@link MAX_LINK_COMMITS}; all since the root without `from`. */
  async #ids(repo: Repo, from: string | null, to: string): Promise<{ ids: string[]; more: boolean }> {
    const read = await this.#git(['rev-list', `--max-count=${MAX_LINK_COMMITS + 1}`, from === null ? to : `${from}..${to}`, '--'], repo.root);
    const ids = read.code === 0 ? out(read).split('\n').filter((sha) => SHA.test(sha)) : [];

    return { ids: ids.slice(0, MAX_LINK_COMMITS), more: ids.length > MAX_LINK_COMMITS };
  }

  async #measure(repo: Repo, one: Planned, remotes: readonly string[]): Promise<StackLink> {
    const git = this.#git;
    const local = repo.branches.get(one.name);
    let tip: string | null = null;
    let localDiffers = false;

    if (one.pull !== undefined) {
      // GitHub's commit when this clone has it; else a same-named local branch only at that commit.
      if ((await git(['cat-file', '-e', `${one.pull.headSha}^{commit}`], repo.root)).code === 0) {
        tip = one.pull.headSha;
      } else if (local?.sha === one.pull.headSha) {
        tip = local.sha;
      }

      localDiffers = local !== undefined && local.sha !== one.pull.headSha;
    } else if (local !== undefined) {
      tip = local.sha;
    } else {
      // A pull request's base this clone has only as a remote branch, as in a clone that never checked it out.
      for (const remote of remotes) {
        const sha = repo.remoteRefs.get(`${remote}/${one.name}`);

        if (sha !== undefined) {
          tip = sha;
          break;
        }
      }
    }

    const base: StackLink = {
      name: one.name,
      relation: one.relation,
      labels: one.labels,
      ...(one.pull === undefined ? {} : { pr: { number: one.pull.number, state: one.pull.state, url: one.pull.url } }),
      tip,
      forkPoint: null,
      behind: null,
      upstreamMissing: local?.gone === true,
      // Only GitHub can say a branch was deleted; a base this clone lacks is only not in it.
      branchDeleted: one.pull?.branchDeleted ?? false,
      notInClone: tip === null,
      localDiffers,
      commitIds: [],
      more: false,
      actions: { expand: false, diffSince: false },
    };

    if (tip === null) {
      return one.relation === 'above' ? { ...base, lacks: null } : base;
    }

    if (one.relation === 'above') {
      const lacks = await git(['rev-list', '--count', `${tip}..HEAD`, '--'], repo.root);

      return { ...base, lacks: lacks.code === 0 ? Number(out(lacks).trim()) : null };
    }

    const [merged, behind] = await Promise.all([git(['merge-base', tip, 'HEAD'], repo.root), git(['rev-list', '--count', `HEAD..${tip}`, '--'], repo.root)]);
    const fork = out(merged).trim();
    // Only a commit the range routes accept as a start, so diff since never widens what they read.
    const forkPoint = merged.code === 0 && repo.starts.has(fork) ? fork : null;

    return { ...base, forkPoint, behind: behind.code === 0 ? Number(out(behind).trim()) : null, actions: { expand: false, diffSince: forkPoint !== null } };
  }
}
