import { RepositoryTree, ToggleRow, TreeHandlersContext, TreeRow } from '../files/repositoryTree.js';
import { handlersContext } from '../shell/handlersContext.js';
import { MenuButton } from '../shell/menu.js';
import { DelayedRead } from '../shell/readDelay.js';
import { baseName, dirName, matches, isOpen, sameRange, UNCOMMITTED } from '../files/repositoryModel.js';
import type { TreeState, TreeRange, TreeMode } from '../files/repositoryModel.js';
// The trees of the Changes and Files tabs: the repository and worktree and a
// search box, then, in the Changes tab, modelled on VS Code's Source Control, CHANGES (the uncommitted files with their Viewed ticks) and COMMITS
// (this branch's commits, then each branch it is stacked on, collapsed, then the remote default branch), and in the Files tab, modelled on its
// Explorer, every file of the worktree as folders, and text search. Rows toggle, but a commit's row shows its diff and its chevron toggles it;
// links choose what the diffs compare. Pinned beside the view or
// opened as a flyout from the bar. Read-only: nothing here writes to git or GitHub.
import type { ComponentChildren, VNode } from 'preact';
import type { ChangeRow, ChangesList, CommitInfo, SearchData, StackData, StackLink, StackUpstream, TreeData } from '@volant/shared/routes/changeRoutes';
import { branchName, commitCount } from './rangeModel.js';
import { commitDates, commitTime } from './commitDate.js';
import { FileIcon } from '../files/fileIcons.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';
import { timeAgo as ago } from '@volant/shared/time';

const short = (sha: string): string => sha.slice(0, 7);

/** What the Changes tab's tree does beyond every tab's: choose what the diffs compare, show a file's diff, tick an uncommitted file viewed, and a row's `…` menu. */
export interface ChangesTreeHandlers {
  /** Shows a range's diffs. */
  range(range: TreeRange): void;
  /** Shows a file's diff in a commit's range. */
  fileDiff(path: string, range: TreeRange): void;
  /** Shows an uncommitted file's diff. */
  fileChange(path: string): void;
  /** Ticks an uncommitted file viewed, or clears its tick. */
  viewed(path: string): void;
  /** Opens the Compare picker for a point. */
  compare(point: string): void;
}

export const ChangesTreeHandlersContext = handlersContext<ChangesTreeHandlers>("The Changes tab's tree");

/** Whether a commit shows under the typed filter: by its subject, its ID, or a path it changes. */
export function commitMatches(state: TreeState, sha: string, info: (CommitInfo & { files?: string[] }) | undefined): boolean {
  return matches(state, info?.subject ?? '', sha, ...(info?.files ?? []));
}

/** Whether the typed filter is on, so a base with a matching commit opens to show it. */
const filtering = (state: TreeState): boolean => !state.text && state.query.trim() !== '';

/** A link at the end of a row that sets what the diffs compare. */
/** The diff icon that sets what the diffs compare, the same on every row that has one. */
function RangeLink({ range, title, disabled }: { range: TreeRange; title: string; disabled?: boolean }): VNode {
  const handlers = ChangesTreeHandlersContext.use();

  return (
    <button class="tree-link icon" type="button" data-action="tree-range" data-from={range.from} data-to={range.to} data-tip={title} aria-label={title} disabled={disabled} onClick={() => handlers.range(range)}>
      <span class="codicon codicon-diff" aria-hidden="true"></span>
    </button>
  );
}

function BranchIcon(): VNode {
  return <span class="codicon codicon-git-branch tree-branch-icon" aria-hidden="true"></span>;
}

/** A row's `…` menu: what the diffs compare from this point, or with another chosen in the picker under the bar. */
function PointMenu({ point, close }: { point: string; close: () => void }): VNode {
  const handlers = ChangesTreeHandlersContext.use();
  const then = (act: () => void) => () => {
    close();
    act();
  };

  return (
    <div class="glass tree-menu" role="menu">
      <button type="button" role="menuitem" data-action="tree-range" data-from={point} data-to="worktree" onClick={then(() => handlers.range({ from: point, to: 'worktree' }))}>
        Changes since this
      </button>
      <button type="button" role="menuitem" data-action="tree-compare" data-point={point} onClick={then(() => handlers.compare(point))}>
        Compare with…
      </button>
    </div>
  );
}

/** The row's menu hangs under its button, where its CSS puts it. */
const inRow = (): void => undefined;

function PointMore({ point, label }: { point: string; label: string }): VNode {
  return (
    <MenuButton as="span" anchor="tree-more" place={inRow} closeOn={point} look="icon" class="tree-link" action="tree-menu" data={{ 'data-point': point }} name={`More for ${label}`} title="More" icon="ellipsis">
      {(close) => <PointMenu point={point} close={close} />}
    </MenuButton>
  );
}

/** A commit's row: subject and age; the row shows its whole diff and its chevron opens it to its files, each showing its diff in the commit. */
function CommitRow({ sha, info, depth, state, now, shown, selectedPath, useCommitterDate }: { sha: string; info: CommitInfo | undefined; depth: number; state: TreeState; now: number; shown: TreeRange; selectedPath: string | null; useCommitterDate: boolean }): VNode | null {
  const subject = info?.subject ?? short(sha);

  if (!commitMatches(state, sha, info)) {
    return null;
  }

  const open = state.open.has(`commit:${sha}`);
  // A commit found by a path it changes lists only the paths that match; one found by its subject or ID lists them all.
  const byName = matches(state, info?.subject ?? '', sha);
  const range = { from: info?.parent ?? 'base', to: sha };
  const peek = state.peeks.get(sha);
  const chosen = shown.to === sha && shown.from === range.from;
  const rows = open && peek !== undefined && peek !== 'loading' && !('error' in peek) ? peek.rows.filter((row) => byName || matches(state, row.path)) : null;
  const childSelected = chosen && rows !== null && selectedPath !== null && rows.some((row) => row.path === selectedPath);
  const handlers = ChangesTreeHandlersContext.use();
  const tree = TreeHandlersContext.use();
  const key = `commit:${sha}`;

  return (
    <>
      <TreeRow
        depth={depth}
        action="tree-range"
        data={{ key, sha, from: range.from, to: range.to }}
        open={open}
        label={subject}
        sub={info === undefined ? '' : `${info.merge === true ? 'merge · ' : ''}${ago(commitTime(info, useCommitterDate), now)}`}
        title={info === undefined ? sha : `${sha}\n${subject}\n${commitDates(info, useCommitterDate)}${info.merge === true ? '\nA merge: shows only what it changed itself' : ''}`}
        selected={chosen}
        current={chosen && !childSelected}
        className="commit"
        onClick={() => handlers.range(range)}
        onToggle={() => tree.toggle(key, sha)}
      >
        <PointMore point={sha} label={short(sha)} />
      </TreeRow>
      {!open ? null : peek === undefined || peek === 'loading' ? (
        <DelayedRead class="tree-note" style={`--depth: ${depth + 1}`}>
          Reading the commit…
        </DelayedRead>
      ) : 'error' in peek ? (
        <p class="tree-note error" style={`--depth: ${depth + 1}`}>
          {peek.error}
        </p>
      ) : (
        rows!.map((row) => (
          <TreeRow depth={depth + 1} action="tree-file-diff" data={{ path: row.path, from: range.from, to: range.to }} label={baseName(row.path)} sub={dirName(row.path)} status={row.status} title={row.path} selected={chosen && row.path === selectedPath} className={`file status-${row.status}`} icon={<FileIcon path={row.path} />} onClick={() => handlers.fileDiff(row.path, range)} />
        ))
      )}
    </>
  );
}

/** A fact a base's header lists after its name: text, or the title of the work item that uses the branch. */
type LinkFact = string | { readonly workItem: string };

/** What a base's header says after its name: its commits, how far this branch is behind it, its pull request and why it is not measured. */
export function linkInfo(link: StackLink): string {
  return linkFacts(link)
    .map((fact) => (typeof fact === 'string' ? fact : fact.workItem))
    .join(' · ');
}

/** `linkInfo` drawn, with the work item's briefcase before its title. */
function LinkInfo({ link }: { link: StackLink }): VNode {
  return (
    <>
      {linkFacts(link).map((fact, at) => (
        <>
          {at === 0 ? null : ' · '}
          {typeof fact === 'string' ? fact : <><WorkItemIcon class="tree-work-item" />{fact.workItem}</>}
        </>
      ))}
    </>
  );
}

/** The facts `linkInfo` joins, in order. */
function linkFacts(link: StackLink): LinkFact[] {
  const parts: LinkFact[] = [];

  if (link.relation === 'above') {
    parts.push(link.lacks == null ? 'not measured' : `lacks ${link.lacks} of this branch's commits`);
  } else {
    parts.push(`${link.commitIds.length}${link.more ? '+' : ''} ${link.commitIds.length === 1 && !link.more ? 'commit' : 'commits'}`);

    if (link.behind !== null && link.behind > 0) {
      parts.push(`behind ${link.behind}`);
    }
  }

  if (link.pr !== undefined) {
    parts.push(`#${link.pr.number}${link.pr.state === 'open' ? '' : ` ${link.pr.state}`}`);
  }

  if (link.workItem !== undefined) {
    parts.push({ workItem: link.workItem.title });
  }

  if (link.notInClone) {
    parts.push('not in this clone');
  } else if (link.branchDeleted) {
    parts.push('branch deleted');
  }

  if (link.localDiffers) {
    parts.push('local branch differs');
  }

  if (link.upstreamMissing) {
    parts.push('upstream missing');
  }

  parts.push(...link.labels);

  return parts;
}

/** The tree's sections drawn from what has been read; `list` is the list the diffs show. */
export function ChangesTreeView({ state, list, shown, selectedPath = null, now, pinned, canPin, mode = 'changes', loading = false, useCommitterDate = false, outline }: { state: TreeState; list: ChangesList | null; shown: TreeRange; selectedPath?: string | null; now: number; pinned: boolean; canPin: boolean; mode?: TreeMode; loading?: boolean; /** Commits show their committer dates rather than their author dates. */ useCommitterDate?: boolean; /** The intent outline, which takes CHANGES' place while the diffs are grouped by intent. */ outline?: VNode | undefined }): VNode {
  const stack = state.stack;
  // The stack names every commit it groups, past the list's 200 too.
  const commits = new Map<string, CommitInfo & { files?: string[] }>([...(list?.commits ?? []), ...(stack?.infos ?? [])].map((commit) => [commit.sha, commit]));
  return <RepositoryTree state={state} pinned={pinned} canPin={canPin} mode={mode} loading={loading} changes={() => <Sections state={state} list={list} shown={shown} selectedPath={selectedPath} now={now} commits={commits} useCommitterDate={useCommitterDate} outline={outline} />} />;
}


function Sections({ state, list, shown, selectedPath, now, commits, useCommitterDate, outline }: { state: TreeState; list: ChangesList | null; shown: TreeRange; selectedPath: string | null; now: number; commits: Map<string, CommitInfo & { files?: string[] }>; useCommitterDate: boolean; outline?: VNode | undefined }): VNode {
  const stack = state.stack;
  const uncommitted = state.uncommitted;
  const filesOpen = isOpen(state, 'files');
  const commitsOpen = isOpen(state, 'commits');
  const changed = uncommitted?.rows.length ?? 0;
  const own = stack?.commitIds ?? list?.commits.map((one) => one.sha) ?? [];
  const below = stack?.links.filter((link) => link.relation === 'below') ?? [];
  const above = stack?.links.filter((link) => link.relation === 'above') ?? [];
  // A branch on no other: its name and the default branch say nothing COMMITS does not, so its commits sit under COMMITS alone.
  const stacked = below.length > 0 || above.length > 0;
  const ownDepth = stacked ? 2 : 1;

  return (
    <>
      <div class="tree-section-head">
        {outline === undefined ? (
          <ToggleRow depth={0} rowKey="files" open={filesOpen} label="CHANGES" sub={String(changed)} className="section">
            <RangeLink range={{ from: 'HEAD', to: 'worktree' }} title="Show the uncommitted changes" />
          </ToggleRow>
        ) : (
          <ToggleRow depth={0} rowKey="files" open={filesOpen} label="INTENTS" className="section" />
        )}
      </div>
      {!filesOpen ? null : (outline ?? <ChangedFiles state={state} shown={shown} selectedPath={selectedPath} />)}
      <div class="tree-section-head">
        <ToggleRow depth={0} rowKey="commits" open={commitsOpen} label="COMMITS" className="section" />
      </div>
      {!commitsOpen ? null : (
        <div class="tree-section" role="group" aria-label="Commits">
          {state.stackError !== null ? <p style="--depth: 1" class="tree-note error">{state.stackError}</p> : null}
          {above.map((link) => (
            <UpperRow link={link} />
          ))}
          {!stacked ? null : <ToggleRow depth={1} rowKey="branch" open={isOpen(state, 'branch')} label={stack?.branch ?? (stack === null ? 'This branch' : 'Detached HEAD')} sub={`this branch · ${own.length}${stack?.more === true ? '+' : ''} ${own.length === 1 ? 'commit' : 'commits'}${stack?.pr === undefined ? '' : ` · #${stack.pr.number} ${stack.pr.state}`}`} className="branch current" before={<BranchIcon />} />}
          {stacked && !isOpen(state, 'branch') ? null : own.length === 0 && (stack?.upstream == null || stack.upstream.state === 'gone') ? (
            <p class="tree-note" style={`--depth: ${ownDepth}`}>
              No commits on this branch yet. They appear here when the session commits.
            </p>
          ) : stack?.upstream == null || stack.upstream.state === 'gone' ? (
            own.map((sha) => <CommitRow sha={sha} info={commits.get(sha)} depth={ownDepth} state={state} now={now} shown={shown} selectedPath={selectedPath} useCommitterDate={useCommitterDate} />)
          ) : (
            <PushGroups stack={stack} own={own} depth={ownDepth} state={state} now={now} shown={shown} selectedPath={selectedPath} commits={commits} useCommitterDate={useCommitterDate} />
          )}
          {stack?.upstream?.state === 'gone' ? (
            <p class="tree-note" style={`--depth: ${ownDepth}`} data-tip="It was deleted from the remote, as of the last fetch.">{stack.upstream.ref} is gone</p>
          ) : null}
          {below.map((link) => (
            <LinkRows link={link} state={state} now={now} shown={shown} selectedPath={selectedPath} commits={commits} useCommitterDate={useCommitterDate} />
          ))}
          {stack?.incomplete === true ? <p style="--depth: 1" class="tree-note" data-tip="A base could not be found or measured, so the stack ends at the default branch.">Stack incomplete</p> : null}
          {stack?.notice != null ? (
            <p style="--depth: 1" class="tree-note" data-tip={stack.notice.title}>
              {stack.notice.at === null ? stack.notice.text : `${stack.notice.text} ${ago(stack.notice.at, now)}.`}
            </p>
          ) : null}
          {!(stacked || stack?.upstream?.state === 'none' || stack?.upstream?.state === 'base') || stack?.main.ref == null ? null : (
            <TreeRow depth={1} action="tree-noop" label={branchName(stack.main.ref, stack.refs.local)} sub={[stack.main.behind === null ? null : `behind ${stack.main.behind}`, stack.main.fetchedAt === null ? 'never fetched here' : `last fetch here ${ago(stack.main.fetchedAt, now)}`].filter((one) => one !== null).join(' · ')} className="branch default-branch" before={<BranchIcon />}>
              <RangeLink range={{ from: 'base', to: 'worktree' }} title="Show every change since the default branch" />
            </TreeRow>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The branch's own commits split by its upstream: Not pushed, the commits the upstream lacks, then Pushed, each a group that folds and is left
 * out when empty, then the upstream's row with its counts as of the last fetch and the way to Outgoing; a branch never pushed, or one that tracks
 * the base, has every commit in Not pushed and says so. While every commit is pushed, or git could not tell which are, the commits list ungrouped.
 */
function PushGroups({ stack, own, depth, state, now, shown, selectedPath, commits, useCommitterDate }: { stack: StackData; own: readonly string[]; depth: number; state: TreeState; now: number; shown: TreeRange; selectedPath: string | null; commits: Map<string, CommitInfo & { files?: string[] }>; useCommitterDate: boolean }): VNode {
  const upstream = stack.upstream!;
  const unpushed = new Set(upstream.unpushed ?? []);
  const out = own.filter((sha) => unpushed.has(sha));
  const pushed = own.filter((sha) => !unpushed.has(sha));
  const never = upstream.state === 'none' || upstream.state === 'base';
  const base = stack.main.ref === null ? 'the base' : branchName(stack.main.ref, stack.refs.local);
  const grouped = upstream.unpushed !== null && out.length > 0;
  const group = (key: string, label: string, ids: readonly string[], icon: string, sub: string | undefined) => {
    const open = isOpen(state, key);
    const outgoing = key === 'push:out';

    return ids.length === 0 ? null : (
      <>
        <ToggleRow depth={depth} rowKey={key} open={open} label={label} sub={sub} title={`${label}: ${commitCount(ids.length)}`} className={`push-group${outgoing ? ' out' : ''}`} before={<span class={`codicon codicon-${icon} group-icon`} aria-hidden="true"></span>}>
          <span class={`push-count${outgoing ? ' out' : ''}`} aria-label={commitCount(ids.length)}>
            {ids.length}
          </span>
        </ToggleRow>
        {open ? ids.map((sha) => <CommitRow sha={sha} info={commits.get(sha)} depth={depth + 1} state={state} now={now} shown={shown} selectedPath={selectedPath} useCommitterDate={useCommitterDate} />) : null}
      </>
    );
  };

  return (
    <>
      {grouped ? null : own.map((sha) => <CommitRow sha={sha} info={commits.get(sha)} depth={depth} state={state} now={now} shown={shown} selectedPath={selectedPath} useCommitterDate={useCommitterDate} />)}
      {grouped ? group('push:out', 'Not pushed', out, 'cloud-upload', upstream.state === 'none' ? 'no upstream' : upstream.state === 'base' ? `tracks ${upstream.ref}` : undefined) : null}
      {grouped ? group('push:in', 'Pushed', pushed, 'cloud', undefined) : null}
      {!never ? <UpstreamRow upstream={upstream} depth={depth} now={now} /> : own.length === 0 ? <p class="tree-note outgoing-note" style={`--depth: ${depth}`}>Nothing to push: no commits since {base}.</p> : null}
    </>
  );
}

/** What the upstream's row says after its name: not tracked, up to date or ahead and behind (behind in the warning colour), and the fetch age. */
export function upstreamInfo(upstream: StackUpstream, now: number): VNode {
  const ahead = upstream.ahead ?? 0;
  const behind = upstream.behind ?? 0;
  const counts = upstream.ahead === null ? 'not measured' : ahead === 0 && behind === 0 ? 'up to date' : null;

  return (
    <>
      {upstream.state === 'untracked' ? 'not tracked · ' : null}
      {counts ?? (
        <>
          {ahead > 0 ? `ahead ${ahead}` : null}
          {ahead > 0 && behind > 0 ? ' · ' : null}
          {behind > 0 ? <span class="warn">behind {behind}</span> : null}
        </>
      )}
      {` · ${upstream.fetchedAt === null ? 'never fetched here' : `last fetch here ${ago(upstream.fetchedAt, now)}`}`}
    </>
  );
}

/** The upstream's row, with the way to Outgoing; a diverged upstream's own commits show only as its count, with a note. */
function UpstreamRow({ upstream, depth, now }: { upstream: StackUpstream; depth: number; now: number }): VNode {
  const behind = upstream.behind ?? 0;
  const title = `${upstream.ref}${upstream.state === 'untracked' ? ', not tracked: pushed without setting it as the upstream' : ''}\nCounts are as of the last fetch or push; nothing is fetched here.`;

  return (
    <>
      <TreeRow depth={depth} action="tree-noop" label={upstream.ref} sub={upstreamInfo(upstream, now)} title={title} className="upstream" before={<span class="codicon codicon-cloud up-icon" aria-hidden="true"></span>}>
        <RangeLink range={{ from: 'upstream', to: 'worktree' }} title={`Show the changes not on ${upstream.ref}`} />
      </TreeRow>
      {behind > 0 && (upstream.ahead ?? 0) > 0 ? (
        <p class="tree-note outgoing-note" style={`--depth: ${depth + 1}`}>
          {upstream.ref} has {commitCount(behind)} this branch lacks, as of the last fetch. Outgoing shows this side's changes since they parted.
        </p>
      ) : null}
    </>
  );
}

function ChangedFiles({ state, shown, selectedPath }: { state: TreeState; shown: TreeRange; selectedPath: string | null }): VNode {
  const handlers = ChangesTreeHandlersContext.use();
  const rows = (state.uncommitted?.rows ?? []).filter((row) => matches(state, row.path));
  const inUncommitted = sameRange(shown, UNCOMMITTED);

  if (state.uncommitted === null) {
    return <DelayedRead class="tree-note">Reading the changes…</DelayedRead>;
  }

  if (state.uncommitted.rows.length === 0) {
    return <p class="tree-note">No uncommitted changes.</p>;
  }

  return (
    <div class="tree-section" role="group" aria-label="Uncommitted files">
      {rows.map((row: ChangeRow) => (
        <TreeRow
          depth={1}
          action="tree-file-change"
          data={{ path: row.path }}
          onClick={() => handlers.fileChange(row.path)}
          label={baseName(row.path)}
          sub={dirName(row.path)}
          status={row.status}
          title={row.path}
          selected={inUncommitted && row.path === selectedPath}
          className={`file status-${row.status}${row.viewed === true ? ' viewed' : ''}`}
          before={
            row.viewed === undefined ? undefined : (
              <label class="tree-viewed" data-tip={row.viewed === true ? 'Viewed; untick to read it again' : 'Mark viewed'}>
                <input type="checkbox" data-action="tree-viewed" data-path={row.path} checked={row.viewed === true} aria-label={`Viewed ${row.path}`} onClick={() => handlers.viewed(row.path)} />
              </label>
            )
          }
        />
      ))}
    </div>
  );
}

function LinkRows({ link, state, now, shown, selectedPath, commits, useCommitterDate }: { link: StackLink; state: TreeState; now: number; shown: TreeRange; selectedPath: string | null; commits: Map<string, CommitInfo & { files?: string[] }>; useCommitterDate: boolean }): VNode {
  const key = `link:${link.name}`;
  // While filtering, a base opens to show its commits that match, as their branch's do.
  const open = link.actions.expand && (state.open.has(key) || (filtering(state) && link.commitIds.some((sha) => commitMatches(state, sha, commits.get(sha)))));

  return (
    <>
      {link.actions.expand ? (
        <ToggleRow depth={1} rowKey={key} open={open} label={link.name} sub={<LinkInfo link={link} />} title={link.tip ?? link.name} className="branch base" before={<BranchIcon />}>
          <LinkTools link={link} state={state} />
        </ToggleRow>
      ) : (
        <TreeRow depth={1} action="tree-noop" data={{ key }} label={link.name} sub={<LinkInfo link={link} />} title={link.tip ?? link.name} className="branch base" before={<BranchIcon />}>
          <LinkTools link={link} state={state} />
        </TreeRow>
      )}
      {open ? link.commitIds.map((sha) => <CommitRow sha={sha} info={commits.get(sha)} depth={2} state={state} now={now} shown={shown} selectedPath={selectedPath} useCommitterDate={useCommitterDate} />) : null}
      {open && link.more ? (
        <p class="tree-note" style="--depth: 2">
          Only the latest {link.commitIds.length} commits are listed.
        </p>
      ) : null}
    </>
  );
}

/** A base's tools after its name: the diff since it, its `…` menu, and its pull request. */
function LinkTools({ link, state }: { link: StackLink; state: TreeState }): VNode {
  return (
    <>
      {link.forkPoint === null ? null : <RangeLink range={{ from: link.forkPoint, to: 'worktree' }} title={`Show every change since ${link.name}`} disabled={!link.actions.diffSince} />}
      {link.forkPoint === null ? null : <PointMore point={link.forkPoint} label={link.name} />}
      {link.pr === undefined ? null : (
        <a class="tree-link" href={link.pr.url} target="_blank" rel="noopener noreferrer" data-tip={`Pull request #${link.pr.number}, ${link.pr.state}`}>
          #{link.pr.number}
        </a>
      )}
    </>
  );
}

/** A branch stacked on this one in a GitHub stack: a summary that links out, with no comparison, since its commits are not on this branch. */
function UpperRow({ link }: { link: StackLink }): VNode {
  return (
    <TreeRow depth={1} action="tree-noop" label={link.name} sub={<LinkInfo link={link} />} title={`${link.name}, stacked on this branch`} className="branch above" before={<BranchIcon />}>
      {link.pr === undefined ? null : (
        <a class="tree-link" href={link.pr.url} target="_blank" rel="noopener noreferrer" data-tip={`Pull request #${link.pr.number}, ${link.pr.state}`}>
          #{link.pr.number}
        </a>
      )}
    </TreeRow>
  );
}
