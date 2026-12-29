// A worktree as the trees' REPOSITORIES section and the bars' worktree chip name it: its folder name, the new-changes dot, its
// branch with how far it is ahead of and behind its upstream, and its uncommitted files as a badge, or `session` for the session's own folder; the path in the tooltip.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Ref, VNode } from 'preact';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import { t } from '../language/pageTexts.js';
import { MachineIcon } from '../connection/machineIcon.js';
import type { Machine } from '../connection/machineIcon.js';
import { leafName, isOpen } from './repositoryModel.js';
import type { TreeChoices } from './repositoryModel.js';
import { ToggleRow, TreeRow } from './repositoryTree.js';

/** The worktrees a work item's tabs choose among, the one they show, the machine they are on while it needs naming, and choosing another. */
export interface WorktreeChoice {
  readonly rows: readonly WorktreeRow[];
  readonly selected: string | null;
  readonly machine?: Machine | null;
  choose(path: string): void;
}

export const WorktreeChoiceContext = createContext<WorktreeChoice | null>(null);

/** The worktrees the tabs choose among, when there are two or more to choose from; null otherwise. */
export function useWorktreeChoice(): WorktreeChoice | null {
  const choice = useContext(WorktreeChoiceContext);

  return choice !== null && choice.rows.length >= 2 ? choice : null;
}

/** What a row's second part names: its branch, or HEAD's commit when detached. */
export const branchOf = (row: Pick<WorktreeRow, 'branch' | 'head'>): string => row.branch ?? (row.head === null ? t('files.tree.detached.label') : t('files.tree.detachedAt.label', { commit: row.head.slice(0, 7) }));

/** {@link AheadBehind} as text: `↑2 ↓1`, `no upstream`, or empty. */
export function aheadBehind(row: { branch: string | null; upstream: string | null; ahead: number | null; behind: number | null }): string {
  if (row.branch === null) {
    return '';
  }

  if (row.upstream === null) {
    return t('files.repositories.noUpstream.note');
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
      <span class="ab">
        {t('files.repositories.noUpstream.note')}
      </span>
    );
  }

  const ahead = row.ahead ?? 0;
  const behind = row.behind ?? 0;

  if (ahead === 0 && behind === 0) {
    return null;
  }

  const title = [ahead > 0 ? t('files.repositories.notPushed.tip', { commits: t('changes.commits.label', { count: ahead }), branch: row.upstream }) : null, behind > 0 ? t('files.repositories.notHere.tip', { commits: t('changes.commits.label', { count: behind }), branch: row.upstream }) : null].filter((one) => one !== null).join('\n');

  return (
    <span class="ab" data-tip={`${title}\n${t('files.repositories.lastFetch.tip')}`}>
      {ahead > 0 ? <span class="up">↑{ahead}</span> : null}
      {ahead > 0 && behind > 0 ? ' ' : null}
      {behind > 0 ? <span class="down">↓{behind}</span> : null}
    </span>
  );
}

/** Whether any row but the one shown (`shown`, else the one chosen) has changes the operator has not seen, which the chip's dot says. */
export const freshElsewhere = (choice: WorktreeChoice, shown: string | null = choice.selected): boolean => choice.rows.some((row) => row.fresh && row.path !== shown);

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
          {row.fresh ? <span class="worktree-dot" role="img" aria-label={t('files.repositories.fresh.label')}></span> : null}
          <span class="worktree-branch">
            <span class="codicon codicon-git-branch" aria-hidden="true"></span>
            <span class="worktree-branch-name">{branchOf(row)}</span>
          </span>
        </>
      }
      onClick={() => onChoose(row.path)}
    >
      <AheadBehind row={row} />
      {row.session ? (
        <span class="worktree-tag" data-tip={t('files.repositories.session.tip')}>
          {t('files.repositories.session.label')}
        </span>
      ) : row.child !== undefined ? (
        <span class="worktree-tag" data-tip={t('files.repositories.child.tip')}>
          {row.child}
        </span>
      ) : row.changed !== null && row.changed > 0 ? (
        <span class="worktree-count" data-tip={t('files.repositories.uncommitted.tip')}>
          {row.changed}
        </span>
      ) : null}
    </TreeRow>
  );
}

/** REPOSITORIES, the first section of both tabs' trees: the work item's worktrees, newest report first, the session's folder last, when it has two or more; choosing one shows it in both tabs. */
export function RepositoriesSection({ state }: { state: TreeChoices }): VNode | null {
  const choice = useWorktreeChoice();

  if (choice === null) {
    return null;
  }

  const open = isOpen(state, 'repos');

  return (
    <>
      <div class="tree-section-head" data-section="repos">
        <ToggleRow
          depth={0}
          rowKey="repos"
          open={open}
          label={
            choice.machine == null ? (
              t('common.repositories.label').toUpperCase()
            ) : (
              <>
                {t('common.repositories.label').toUpperCase()}
                <span class="repos-machine" data-tip={t('files.repositories.on.tip', { environment: choice.machine.name })}>
                  <MachineIcon icon={choice.machine.icon} />
                  {choice.machine.name}
                </span>
              </>
            )
          }
          sub={String(choice.rows.length)}
          className="section"
        />
      </div>
      {!open ? null : (
        <div class="tree-section repos-section" role="group" aria-label={t('common.repositories.label')}>
          {choice.rows.map((row) => (
            <WorktreeRowView key={row.path} row={row} depth={1} selected={row.path === choice.selected} onChoose={choice.choose} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The bar's worktree chip, the one way to an unpinned tree in every repository bar (operator decision 2026-12-12): the folder shown, the dot when
 * another worktree has changes not seen, and a chevron. It shows and hides the tree, pressed while the tree is open. It names the
 * folder the tab shows (`folder`), which lags the choice while a chosen worktree is read, and names that folder alone before the worktrees are
 * read. `canPin` says whether Ctrl+B pins the tree here or shows and hides it.
 */
export function WorktreeChip({ choice, folder, canPin, pressed, onClick, buttonRef }: { choice: WorktreeChoice | null; folder: string; canPin: boolean; pressed: boolean; onClick: () => void; buttonRef?: Ref<HTMLButtonElement> }): VNode {
  const shown = choice?.rows.find((row) => row.path === folder) ?? choice?.rows.find((row) => row.path === choice.selected) ?? null;
  const name = shown?.name ?? (leafName(folder) || t('files.repositories.worktree.label'));
  const where = shown === null ? folder : shown.branch === null && shown.head === null ? shown.path : `${shown.path}\n${branchOf(shown)}`;

  return (
    <button {...(buttonRef === undefined ? {} : { ref: buttonRef })} class="bar-dropdown worktree-chip" type="button" data-action="tree-flyout" aria-pressed={pressed} data-tip={`${where === '' ? name : where}\n${t(canPin ? 'files.repositories.showTreePin.tip' : 'files.repositories.showTree.tip')}`} aria-label={t('files.repositories.showTree.label', { worktree: name })} onClick={onClick}>
      <span class="codicon codicon-repo" aria-hidden="true"></span>
      <span class="bar-dropdown-label worktree-chip-name">{name}</span>
      {choice !== null && choice.rows.length >= 2 && freshElsewhere(choice, shown?.path ?? choice.selected) ? <span class="worktree-dot" role="img" aria-label={t('files.repositories.freshOther.label')}></span> : null}
      <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
    </button>
  );
}
