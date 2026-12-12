// A worktree as the Changes tree's REPOSITORIES section and the tabs' worktree chips list it: its folder name, the new-changes dot, its
// branch with how far it is ahead of and behind its upstream, and its uncommitted files as a badge, or `session` for the session's own folder; the path in the tooltip.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { VNode } from 'preact';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import { Menu } from '../shell/menu.js';
import { TreeRow } from './repositoryTree.js';

/** The worktrees a work item's tabs choose among, the one they show, and choosing another. */
export interface WorktreeChoice {
  readonly rows: readonly WorktreeRow[];
  readonly selected: string | null;
  choose(path: string): void;
}

export const WorktreeChoiceContext = createContext<WorktreeChoice | null>(null);

/** The worktrees the tabs choose among, when there are two or more to choose from; null otherwise. */
export function useWorktreeChoice(): WorktreeChoice | null {
  const choice = useContext(WorktreeChoiceContext);

  return choice !== null && choice.rows.length >= 2 ? choice : null;
}

/** What a row's second part names: its branch, or HEAD's commit when detached. */
export const branchOf = (row: Pick<WorktreeRow, 'branch' | 'head'>): string => row.branch ?? (row.head === null ? 'detached' : `detached at ${row.head.slice(0, 7)}`);

/** {@link AheadBehind} as text: `↑2 ↓1`, `no upstream`, or empty. */
export function aheadBehind(row: { branch: string | null; upstream: string | null; ahead: number | null; behind: number | null }): string {
  if (row.branch === null) {
    return '';
  }

  if (row.upstream === null) {
    return 'no upstream';
  }

  return [(row.ahead ?? 0) > 0 ? `↑${row.ahead}` : null, (row.behind ?? 0) > 0 ? `↓${row.behind}` : null].filter((one) => one !== null).join(' ');
}

/**
 * How far a branch is ahead of (`↑2`) and behind (`↓1`) its upstream as of the last fetch or push, or `no upstream` for a branch that has none;
 * nothing for a detached HEAD or a branch level with its upstream.
 */
export function AheadBehind({ row }: { row: { branch: string | null; upstream: string | null; ahead: number | null; behind: number | null } }): VNode | null {
  if (row.branch === null) {
    return null;
  }

  if (row.upstream === null) {
    return (
      <span class="ab" title="This branch has no upstream">
        no upstream
      </span>
    );
  }

  const ahead = row.ahead ?? 0;
  const behind = row.behind ?? 0;

  if (ahead === 0 && behind === 0) {
    return null;
  }

  const title = [ahead > 0 ? `${ahead} ${ahead === 1 ? 'commit' : 'commits'} not pushed to ${row.upstream}` : null, behind > 0 ? `${behind} ${behind === 1 ? 'commit' : 'commits'} on ${row.upstream} not here` : null].filter((one) => one !== null).join('\n');

  return (
    <span class="ab" title={`${title}\nAs of the last fetch`}>
      {ahead > 0 ? <span class="up">↑{ahead}</span> : null}
      {ahead > 0 && behind > 0 ? ' ' : null}
      {behind > 0 ? <span class="down">↓{behind}</span> : null}
    </span>
  );
}

/** Whether any row but the one shown has changes the operator has not seen, which the chips' dot says. */
export const freshElsewhere = (choice: WorktreeChoice): boolean => choice.rows.some((row) => row.fresh && row.path !== choice.selected);

/** One worktree's row, which shows it in both tabs when chosen. */
export function WorktreeRowView({ row, selected, depth, onChoose }: { row: WorktreeRow; selected: boolean; depth: number; onChoose: (path: string) => void }): VNode {
  return (
    <TreeRow
      depth={depth}
      action="worktree-choose"
      data={{ path: row.path }}
      className="worktree-row"
      selected={selected}
      title={row.path}
      icon={<span class="codicon codicon-repo" aria-hidden="true"></span>}
      label={
        <>
          <span class="worktree-name">{row.name}</span>
          {row.fresh ? <span class="worktree-dot" role="img" aria-label="New changes since you last looked"></span> : null}
          <span class="worktree-branch">
            <span class="codicon codicon-git-branch" aria-hidden="true"></span>
            {branchOf(row)}
          </span>
        </>
      }
      onClick={() => onChoose(row.path)}
    >
      <AheadBehind row={row} />
      {row.session ? (
        <span class="worktree-tag" title="The session's folder">
          session
        </span>
      ) : row.changed !== null && row.changed > 0 ? (
        <span class="worktree-count" title={`${row.changed} uncommitted ${row.changed === 1 ? 'change' : 'changes'}`}>
          {row.changed}
        </span>
      ) : null}
    </TreeRow>
  );
}

/** The bar's worktree name where there is no other to choose, in the chip's place: the folder shown, its path and branch in the tooltip. Only a phone's bar shows it (changes.css). */
export function WorktreeLabel({ row }: { row: Pick<WorktreeRow, 'path' | 'name' | 'branch' | 'head'> }): VNode {
  return (
    <span class="worktree-label" title={row.branch === null && row.head === null ? row.path : `${row.path}\n${branchOf(row)}`}>
      <span class="codicon codicon-repo" aria-hidden="true"></span>
      <span class="worktree-label-name">{row.name}</span>
    </span>
  );
}

/**
 * The bar's worktree chip: the folder shown, a chevron and the dot when another worktree has changes not seen. In the Changes tab it opens
 * the tree's flyout at REPOSITORIES (`open`); in the Files tab it opens a menu of the same rows.
 */
export function WorktreeChip({ choice, open }: { choice: WorktreeChoice; open?: () => void }): VNode {
  const shown = choice.rows.find((row) => row.path === choice.selected);
  const chip = (expanded: boolean, onClick: (event: Event) => void): VNode => (
    <button class={`bar-dropdown worktree-chip${expanded ? ' open' : ''}`} type="button" data-action="worktree-chip" aria-expanded={expanded} title={`Worktree: ${choice.selected ?? ''}`} aria-label={`Worktree ${shown?.name ?? ''}, choose another`} onClick={onClick}>
      <span class="codicon codicon-repo" aria-hidden="true"></span>
      <span class="bar-dropdown-label worktree-chip-name">{shown?.name ?? 'Worktree'}</span>
      {freshElsewhere(choice) ? <span class="worktree-dot" role="img" aria-label="Another worktree has new changes"></span> : null}
      <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
    </button>
  );

  if (open !== undefined) {
    return chip(false, open);
  }

  return (
    <Menu as="span" class="worktree-chip-anchor" place={underChip} rows=".worktree-row .tree-row" button={(expanded, toggle) => chip(expanded, toggle)}>
      {(close) => (
        <div class="menu worktree-menu glass" role="menu" aria-label="Worktrees">
          <p class="menu-head">WORKTREES</p>
          {choice.rows.map((row) => (
            <WorktreeRowView
              key={row.path}
              row={row}
              depth={0}
              selected={row.path === choice.selected}
              onChoose={(path) => {
                close(true);
                choice.choose(path);
              }}
            />
          ))}
        </div>
      )}
    </Menu>
  );
}

/** The chip's menu opens under it, which the bar's CSS places. */
const underChip = (): void => undefined;
