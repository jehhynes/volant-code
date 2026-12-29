// What the Changes tab compares: a range's kind and names, the order of a branch's points,
// which ranges Compare can show, and what its picker offers, as pure functions of the list and the stack read.
import { t, timeAgo } from '../language/pageTexts.js';
import type { ChangesList, CommitInfo, StackData } from '@volant/shared/routes/changeRoutes';
import { commitTime } from './commitDate.js';
import { short } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';

/** A point the Compare picker offers: a commit or a base, and whether it can be compared with the point chosen first. */
export interface ComparePoint {
  point: string;
  kind: 'commit' | 'branch';
  label: string;
  sub: string;
  valid: boolean;
}

/** The range a list's viewed ticks are kept under in the server: empty for a range to disk, else `<from>..<to>` by commit IDs. */
export function tickRange(list: ChangesList): string {
  return list.to === 'worktree' ? '' : `${list.from === 'base' ? (list.base ?? list.head) : list.from}..${list.to === 'HEAD' ? list.head : list.to}`;
}

/**
 * Which of the range menu's choices a range is: every change since the base, what is not on the upstream, the uncommitted ones, one commit's
 * own, or two points compared.
 */
export type RangeKind = 'all' | 'outgoing' | 'uncommitted' | 'commit' | 'compare';

/** The commit a range ends at, HEAD being the newest of `commits`; undefined for the working tree or a commit not listed. */
export function rangeEnd(range: ChangeRange, commits: readonly CommitInfo[]): CommitInfo | undefined {
  const to = range.to === 'HEAD' ? commits[0]?.sha : range.to;

  return commits.find((one) => one.sha === to);
}

export function rangeKind(range: ChangeRange, commits: readonly CommitInfo[], base: string | null = null): RangeKind {
  if (range.to === 'worktree') {
    return range.from === 'base' ? 'all' : range.from === 'upstream' ? 'outgoing' : range.from === 'HEAD' ? 'uncommitted' : 'compare';
  }

  const commit = rangeEnd(range, commits);
  const from = range.from === 'base' ? base : range.from;

  return commit !== undefined && commit.parent !== null && commit.parent === from ? 'commit' : 'compare';
}

/** Whether a range is a merge commit alone, which the server reads as its remerge diff: each file's patch alone, with no whole sides. */
export function mergeAlone(range: ChangeRange, commits: readonly CommitInfo[], base: string | null): boolean {
  return rangeKind(range, commits, base) === 'commit' && rangeEnd(range, commits)?.merge === true;
}

/** A point of a range by name: the base, the working tree, HEAD, or a commit by its short ID. */
export function pointLabel(point: string, base: string | null): string {
  return point === 'base' || point === base ? t('changes.base.label') : point === 'upstream' ? t('changes.point.upstream.label') : point === 'worktree' ? t('changes.point.worktree.label') : point === 'HEAD' ? 'HEAD' : short(point);
}

/** What the range button says: the range in a few words, a commit's as its short SHA and its subject. */
export function rangeLabel(range: ChangeRange, commits: readonly CommitInfo[], base: string | null): { sha: string | null; text: string } {
  const kind = rangeKind(range, commits, base);
  const commit = rangeEnd(range, commits);

  return kind === 'commit' ? { sha: short(commit!.sha), text: commit!.subject } : { sha: null, text: kind === 'all' ? t('changes.range.all.label') : kind === 'outgoing' ? t('changes.range.outgoing.label') : kind === 'uncommitted' ? t('changes.range.uncommitted.label') : `${pointLabel(range.from, base)} → ${pointLabel(range.to, base)}` };
}

/** What a count of commits says: `1 commit`, `3 commits`, `200+ commits`. */
export const commitCount = (count: number, more = false): string => t(more ? 'changes.commitsMore.label' : 'changes.commits.label', { count });

/** The branch a ref names, without its remote: `origin/main` is `main`, a local `release/2.4` is itself. */
export const branchName = (ref: string, local: readonly string[] = []): string => (local.includes(ref) ? ref : ref.slice(ref.indexOf('/') + 1));

/**
 * What Outgoing compares, in full: the changes not on the upstream, how many commits and the working tree, and what the upstream has that
 * this branch lacks; for a branch with no upstream yet, that everything since the base is outgoing.
 */
export function outgoingTitle(stack: StackData | null): string {
  const upstream = stack?.upstream ?? null;
  const base = stack?.main.ref == null ? t('changes.base.the.label') : branchName(stack.main.ref, stack.refs.local);

  if (upstream === null || upstream.state === 'gone') {
    return t('changes.range.outgoing.tip');
  }

  if (upstream.state === 'none' || upstream.state === 'base') {
    return t('changes.range.outgoingNoUpstream.tip', { base });
  }

  const commits = upstream.ahead === null ? t('changes.range.itsCommits.label') : commitCount(upstream.ahead);

  return upstream.behind === null || upstream.behind === 0 ? t('changes.range.outgoingFrom.tip', { branch: upstream.ref, commits }) : t('changes.range.outgoingDiverged.tip', { branch: upstream.ref, commits, behind: commitCount(upstream.behind) });
}

/** The range in full, for the range button's tooltip and the bar note's; `stack` names the upstream for Outgoing. */
export function rangeTitle(range: ChangeRange, commits: readonly CommitInfo[], base: string | null, stack: StackData | null = null): string {
  const kind = rangeKind(range, commits, base);
  const commit = rangeEnd(range, commits);

  return kind === 'outgoing'
    ? outgoingTitle(stack)
    : kind === 'all'
    ? base === null
      ? t('changes.range.noBase.tip')
      : t('changes.range.all.tip', { base: short(base) })
    : kind === 'uncommitted'
      ? t('changes.range.uncommitted.tip')
      : kind === 'commit'
        ? commit!.merge === true
          ? t('changes.range.merge.tip', { commit: short(commit!.sha), subject: commit!.subject })
          : t('changes.range.commit.tip', { commit: short(commit!.sha), subject: commit!.subject })
        : t('changes.range.points.tip', { from: pointLabel(range.from, base), to: pointLabel(range.to, base) });
}

/**
 * Where a point stands in the branch's history, so a range's end must be newer than its start: the working tree, then each commit since the
 * base, newest first, then the base.
 */
export function pointOrder(point: string, commits: readonly CommitInfo[], base: string | null): number {
  const at = commits.findIndex((one) => one.sha === point);

  return point === 'worktree' ? -1 : point === 'HEAD' ? 0 : at !== -1 ? at : point === 'base' || point === base ? commits.length : Number.NaN;
}

/** Whether Compare can show a range: its end newer than its start. */
export function compareValid(range: ChangeRange, commits: readonly CommitInfo[], base: string | null): boolean {
  return pointOrder(range.to, commits, base) < pointOrder(range.from, commits, base);
}

/** This branch's commits newest first, as the stack orders them past the list's 200, else as the list does. */
export function branchCommits(list: ChangesList | null, stack: StackData | null): readonly CommitInfo[] {
  const listed = list?.commits ?? [];

  if (stack === null) {
    return listed;
  }

  const infos = new Map([...(stack.infos ?? []), ...listed].map((one) => [one.sha, one]));
  const order = [...stack.commitIds, ...stack.links.filter((link) => link.relation === 'below').flatMap((link) => link.commitIds)];

  return order.map((sha) => infos.get(sha)).filter((one): one is CommitInfo => one !== undefined);
}

/**
 * What the Compare picker offers for `point`: this branch's commits, then each base by name followed by its commits, then the default branch,
 * leaving out `point` itself under any name, as HEAD is the newest commit; a point that is no commit or base of the branch's line cannot be compared. `now` and `useCommitterDate` date
 * the commits.
 */
export function comparePoints(list: ChangesList | null, stack: StackData | null, point: string, now: number, useCommitterDate: boolean): { label: string; points: ComparePoint[] } {
  const commits = branchCommits(list, stack);
  const base = list?.base ?? null;
  const infos = new Map<string, CommitInfo>([...(list?.commits ?? []), ...(stack?.infos ?? [])].map((one) => [one.sha, one]));
  const all: ComparePoint[] = [];
  const seen = new Set<string>();
  const add = (one: Omit<ComparePoint, 'valid'>) => {
    if (seen.has(one.point)) {
      return;
    }

    seen.add(one.point);
    all.push({ ...one, valid: compareValid({ from: one.point, to: point }, commits, base) || compareValid({ from: point, to: one.point }, commits, base) });
  };
  const commit = (sha: string) => {
    const info = infos.get(sha);

    add({ point: sha, kind: 'commit', label: info?.subject ?? short(sha), sub: info === undefined ? short(sha) : `${short(sha)} · ${timeAgo(commitTime(info, useCommitterDate), now)}` });
  };

  (stack?.commitIds ?? list?.commits.map((one) => one.sha) ?? []).forEach(commit);

  for (const link of stack?.links ?? []) {
    if (link.relation !== 'below') {
      continue;
    }

    if (link.forkPoint !== null) {
      add({ point: link.forkPoint, kind: 'branch', label: link.name, sub: short(link.forkPoint) });
    }

    link.commitIds.forEach(commit);
  }

  const main = stack?.main.ref;

  add({ point: 'base', kind: 'branch', label: main == null ? t('changes.point.defaultBranch.label') : branchName(main, stack?.refs.local ?? []), sub: t('changes.base.point.note') });

  const chosen = all.find((one) => one.point === point);

  return { label: chosen?.label ?? short(point), points: all.filter((one) => one.point !== point && pointOrder(one.point, commits, base) !== pointOrder(point, commits, base)) };
}

/** The range Compare shows for two points, whichever is older the start; null when they cannot be compared. */
export function compareRange(first: string, second: string, commits: readonly CommitInfo[], base: string | null): ChangeRange | null {
  const forward = { from: first, to: second };
  const range = compareValid(forward, commits, base) ? forward : { from: second, to: first };

  return compareValid(range, commits, base) ? range : null;
}
