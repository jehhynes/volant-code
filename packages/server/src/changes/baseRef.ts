import type { Git } from '../git/command.js';

export { validBaseName } from '@volant/domain/git/baseName';

/**
 * The branch a worktree's changes are compared against (its base) and the branch it pushes to (its upstream), read from the refs this clone
 * has, for the `changes` and `stack` routes alike. Nothing is fetched: a ref is as the last fetch or push left it.
 */

/** Refs tried in order for the base when neither the view nor the repository names one. */
export const BASE_REFS = ['origin/HEAD', 'origin/main', 'origin/master'];

/** One ref as `for-each-ref` printed it: its commit, its configured upstream's full name (empty for none) and a symbolic ref's target. */
interface RefLine {
  sha: string;
  upstream: string;
  symref: string;
}

/** The refs read for an answer: the branches, those the named bases could mean, and the current branch. */
export interface RefTable {
  refs: Map<string, RefLine>;
  /** The current branch's short name; null for a detached HEAD. */
  branch: string | null;
}

/** The bases a view and its repository name, each a `validBaseName` or null. */
export interface Bases {
  view: string | null;
  repository: string | null;
}

export const NO_BASES: Bases = { view: null, repository: null };

/**
 * The full refs a base name may mean, in git's order for a short name (gitrevisions § SPECIFYING REVISIONS); a full name (`refs/…`), as the
 * Change base list sends, means itself alone.
 */
export function refsNamed(ref: string): string[] {
  return ref.startsWith('refs/') ? [ref] : [`refs/${ref}`, `refs/tags/${ref}`, `refs/heads/${ref}`, `refs/remotes/${ref}`, `refs/remotes/${ref}/HEAD`];
}

/** Every name a base could be given by: the view's and the repository's, then {@link BASE_REFS}. */
export function baseNames(bases: Bases): string[] {
  return [...new Set([...(bases.view === null ? [] : [bases.view]), ...(bases.repository === null ? [] : [bases.repository]), ...BASE_REFS])];
}

const FORMAT = '--format=%(refname)%00%(objectname)%00%(upstream)%00%(symref)';

/** Runs `for-each-ref` over `patterns` with `symbolic-ref HEAD` beside it; null when git could not list the refs. */
async function listRefs(root: string, git: Git, patterns: string[]): Promise<RefTable | null> {
  const [listed, head] = await Promise.all([git(['for-each-ref', FORMAT, ...patterns], root), git(['symbolic-ref', '-q', 'HEAD'], root)]);

  if (listed.code !== 0) {
    return null;
  }

  const refs = new Map<string, RefLine>();

  for (const line of listed.stdout.toString('utf8').split('\n')) {
    const [name = '', sha = '', upstream = '', symref = ''] = line.split('\0');

    if (name !== '') {
      refs.set(name, { sha, upstream, symref });
    }
  }

  const symbolic = head.stdout.toString('utf8').trim();

  return { refs, branch: head.code === 0 && symbolic.startsWith('refs/heads/') ? symbolic.slice('refs/heads/'.length) : null };
}

/**
 * Every local and remote branch and the refs `bases` could name, in two git commands run side by side: `for-each-ref` (without
 * `%(upstream:track)`, which walks every branch's history) and `symbolic-ref HEAD`. Null when git could not list the refs.
 */
export function readRefs(root: string, git: Git, bases: Bases): Promise<RefTable | null> {
  return listRefs(root, git, refPatterns(bases));
}

/** The `for-each-ref` patterns {@link readRefs} lists: every branch, and each other ref (a tag, say) a base could name. */
export function refPatterns(bases: Bases): string[] {
  const named = baseNames(bases)
    .flatMap(refsNamed)
    .filter((full) => !full.startsWith('refs/heads/') && !full.startsWith('refs/remotes/'));

  return ['refs/heads', 'refs/remotes', ...named];
}

/** Only the refs a stamp names (`refStamp`), to check a kept read without listing every branch. */
export function readNamedRefs(root: string, git: Git, names: readonly string[]): Promise<RefTable | null> {
  return listRefs(root, git, [...names]);
}

/** A full ref's short name, as the page shows it: `origin/main`, `main`, a tag's name. */
export function shortRef(full: string): string {
  return full.replace(/^refs\/(heads|remotes|tags)\//, '').replace(/^refs\//, '');
}

/** The full ref a base name resolves to in the table, git's order, a symbolic ref followed once; null when the clone has none. */
export function resolveName(table: RefTable, name: string): string | null {
  for (const full of refsNamed(name)) {
    const line = table.refs.get(full);

    if (line !== undefined) {
      return line.symref !== '' && table.refs.has(line.symref) ? line.symref : full;
    }
  }

  return null;
}

/** Where the base came from: this view's override, the repository's `base` in Settings, or {@link BASE_REFS}. */
export type BaseSource = 'view' | 'repository' | 'default';

export interface ResolvedBase {
  /** The base's short name (`origin/main`) and full ref, and the merge base with HEAD; all null when no base shares history with HEAD. */
  ref: string | null;
  full: string | null;
  mergeBase: string | null;
  source: BaseSource;
  /** The base the view or repository names when this clone lacks it or it shares no history with HEAD, so a default one was used. */
  missing?: string;
  /** The base without the view's override: what Use the repository's base returns to. */
  repository: string | null;
}

const SHA = /^[0-9a-f]{40,64}$/;

/** The first of `names` that resolves here and shares history with HEAD, with its merge base; null for none. */
async function firstBase(root: string, table: RefTable, names: readonly string[], git: Git): Promise<{ full: string; mergeBase: string } | null> {
  for (const name of names) {
    const full = resolveName(table, name);

    if (full === null) {
      continue;
    }

    const merged = await git(['merge-base', 'HEAD', full], root);
    const sha = merged.stdout.toString('utf8').trim();

    if (merged.code === 0 && SHA.test(sha)) {
      return { full, mergeBase: sha };
    }
  }

  return null;
}

/** The base one name gives: that name (`view` or `repository`) when it resolves and shares history, else the first of {@link BASE_REFS}. */
async function baseOf(root: string, table: RefTable, name: string | null, source: 'view' | 'repository', git: Git): Promise<Omit<ResolvedBase, 'repository'>> {
  const named = name === null ? null : await firstBase(root, table, [name], git);

  if (named !== null) {
    return { ref: shortRef(named.full), full: named.full, mergeBase: named.mergeBase, source };
  }

  const fallback = await firstBase(root, table, BASE_REFS, git);
  const missing = name === null ? {} : { missing: name };

  return fallback === null ? { ref: null, full: null, mergeBase: null, source: 'default', ...missing } : { ref: shortRef(fallback.full), full: fallback.full, mergeBase: fallback.mergeBase, source: 'default', ...missing };
}

/**
 * The base: the view's override when it has one, else the repository's `base`, else the first of {@link BASE_REFS} that exists here and shares
 * history with HEAD (`merge-base`). A named base that does not falls back to {@link BASE_REFS} and is reported as `missing`.
 */
export async function resolveBase(root: string, table: RefTable, bases: Bases, git: Git): Promise<ResolvedBase> {
  const repository = await baseOf(root, table, bases.repository, 'repository', git);

  if (bases.view === null) {
    return { ...repository, repository: repository.ref };
  }

  return { ...(await baseOf(root, table, bases.view, 'view', git)), repository: repository.ref };
}

/** How the current branch relates to a branch on its remote. */
export type UpstreamState = 'tracking' | 'untracked' | 'none' | 'gone' | 'base';

export interface ResolvedUpstream {
  /** Its short and full names; for `none`, the `origin/<branch>` it would be. */
  ref: string;
  full: string;
  state: UpstreamState;
}

/**
 * The current branch's upstream, null for a detached HEAD: its configured upstream (`branch.<name>.merge`), `gone` when that ref is no longer
 * here and `base` when it is the base itself (as `checkout -b x origin/main` sets it); without one, `origin/<branch>` when this clone has it,
 * as after a push without `-u` (`untracked`), else `none`.
 */
export function resolveUpstream(table: RefTable, base: Pick<ResolvedBase, 'full'>): ResolvedUpstream | null {
  if (table.branch === null) {
    return null;
  }

  const configured = table.refs.get(`refs/heads/${table.branch}`)?.upstream ?? '';

  if (configured !== '') {
    return { ref: shortRef(configured), full: configured, state: !table.refs.has(configured) ? 'gone' : configured === base.full ? 'base' : 'tracking' };
  }

  const same = `refs/remotes/origin/${table.branch}`;

  return { ref: shortRef(same), full: same, state: table.refs.has(same) ? 'untracked' : 'none' };
}

/**
 * What a read of the changes depends on among the refs, and their names: each ref a base name could mean, the current branch with its configured
 * upstream, and the upstream it reads; so a moved base or upstream reads again while a fetch of other branches does not.
 */
export function refStamp(table: RefTable, bases: Bases): { names: string[]; stamp: string } {
  const names = new Set(baseNames(bases).flatMap(refsNamed));

  if (table.branch !== null) {
    const own = `refs/heads/${table.branch}`;

    names.add(own);
    names.add(`refs/remotes/origin/${table.branch}`);

    const upstream = table.refs.get(own)?.upstream ?? '';

    if (upstream !== '') {
      names.add(upstream);
    }
  }

  // A symbolic base, such as origin/HEAD, depends on its target too.
  for (const name of [...names]) {
    const target = table.refs.get(name)?.symref ?? '';

    if (target !== '') {
      names.add(target);
    }
  }

  const sorted = [...names].sort();
  const lines = sorted.flatMap((name) => {
    const line = table.refs.get(name);

    return line === undefined ? [] : [`${name} ${line.sha} ${line.upstream} ${line.symref}`];
  });

  return { names: sorted, stamp: `${table.branch ?? '(detached)'}\n${lines.join('\n')}` };
}
