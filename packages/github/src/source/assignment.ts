import { t } from '@volant/shared/language/serverTexts';
import { isRecord, checkNodes, ResponseError } from '../response.js';
import type { AssignmentLookup, TicketLookup } from '@volant/domain/contract/source';
import type { TicketBlocker } from '@volant/domain/model';
import type { GithubConfig } from '../config.js';
import { inAssignedStatus } from '../config.js';
import type { Gh } from '../gh.js';
import { keyOf, ownerName, refOf } from './keys.js';
import { boardItem } from './board.js';
import type { ProjectItem } from './board.js';
import type { IssueId } from './keys.js';

export const ASSIGNMENT_QUERY = `query($owner:String!, $name:String!, $number:Int!, $status:String!, $before:String){
  repository(owner:$owner,name:$name){issue(number:$number){
    id number title url state updatedAt
    assignees(first:100){nodes{login} pageInfo{hasNextPage}}
    blockedBy(first:50){nodes{number title url state repository{nameWithOwner}}}
    projectItems(first:100){pageInfo{hasNextPage} nodes{
      id project{number owner{... on Organization{login} ... on User{login}}}
      fieldValueByName(name:$status){... on ProjectV2ItemFieldSingleSelectValue{name updatedAt}}
    }}
    timelineItems(last:100,before:$before,itemTypes:[ASSIGNED_EVENT,UNASSIGNED_EVENT]){
      pageInfo{hasPreviousPage startCursor}
      nodes{__typename ... on AssignedEvent{id assignee{... on User{login} ... on Bot{login}}}
        ... on UnassignedEvent{id assignee{... on User{login} ... on Bot{login}}}}
    }
  }}
}`;

interface AssignmentIssue {
  id: string; number: number; title: string; url: string; state: string; updatedAt: string;
  assignees: { nodes: { login: string }[]; pageInfo: { hasNextPage: boolean } };
  /** Read for the ticket lookup alone; a claim's read ignores it. */
  blockedBy?: { nodes: (BlockerNode | null)[] };
  projectItems: { pageInfo: { hasNextPage: boolean }; nodes: ProjectItem[] };
  timelineItems: {
    pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
    nodes: { __typename: string; id: string; assignee: { login?: string } | null }[];
  };
}

/** An issue blocking another, as `blockedBy` lists it; GitHub answers null for one the token cannot see. */
export interface BlockerNode {
  number: number;
  title: string;
  url: string;
  state: string;
  repository: { nameWithOwner: string };
}

/** The open issues among `blockedBy`'s, none while `waitForBlockers` is off: the poll's rule and the lookup's. */
export function openBlockers(config: Pick<GithubConfig, 'repo' | 'waitForBlockers'>, nodes: readonly (BlockerNode | null)[]): TicketBlocker[] {
  if (!config.waitForBlockers) {
    return [];
  }

  return nodes.flatMap((issue) => {
    if (issue === null || issue.state !== 'OPEN') {
      return [];
    }

    const repo = issue.repository.nameWithOwner;

    return [{ url: issue.url, ref: repo.toLowerCase() === config.repo ? `#${issue.number}` : `${repo}#${issue.number}`, title: issue.title }];
  });
}

/** Whether `blockedBy` holds a list of blockers, each null or with its number, title, link, state and repository. */
export function isBlockerList(value: unknown): value is { nodes: (BlockerNode | null)[] } {
  return (
    isRecord(value) &&
    Array.isArray(value.nodes) &&
    value.nodes.every((blocker: unknown) => blocker === null || (isRecord(blocker) && typeof blocker.number === 'number' && typeof blocker.title === 'string' && typeof blocker.url === 'string' && typeof blocker.state === 'string' && isRecord(blocker.repository) && typeof blocker.repository.nameWithOwner === 'string'))
  );
}

/** gh's stderr for an issue number the repository does not have, or that is a pull request. */
const NO_ISSUE = /Could not resolve to an Issue/;

type IssueRead = { issue: AssignmentIssue | null; names: string[]; assigned: boolean; onBoard: boolean; statusKey: string | null } | { error: string };

/**
 * One read of the issue in its own repository: its assignees, whether it is on the source's board, whether it is in the assigned state, and,
 * with `requireAssignee` off, its status assignment's key (`statusAssignment`); `issue` is null when GitHub has no such issue.
 */
async function readIssue(config: GithubConfig, gh: Gh, { repo, number }: IssueId, before: string | null): Promise<IssueRead> {
  const { owner, name } = ownerName(repo);
  const result = await gh(ASSIGNMENT_QUERY, { owner, name, number, status: config.project.statusField, ...(before === null ? {} : { before }) });
  if ('error' in result) return result;
  const issue = (result.json as { data: { repository: { issue: AssignmentIssue | null } } }).data.repository.issue;
  if (issue === null) return { issue, names: [], assigned: false, onBoard: false, statusKey: null };
  const ref = refOf(config.repo, repo, number);
  for (const [list, name] of [['assignees', 'the assignees'], ['projectItems', 'the project items'], ['timelineItems', 'the assignment events']] as const) {
    if (!isRecord(issue[list]) || !isRecord(issue[list].pageInfo)) throw new ResponseError(`GitHub returned ${name} of ${ref} without their page state.`);
  }
  if (typeof issue.id !== 'string' || issue.number !== number || typeof issue.title !== 'string' || typeof issue.url !== 'string' || !['OPEN', 'CLOSED'].includes(issue.state) || typeof issue.updatedAt !== 'string' || issue.assignees.pageInfo.hasNextPage !== false) {
    return { error: t('github.assignment.incomplete.error') };
  }
  checkNodes(issue.assignees, `the assignees of ${ref}`, `an assignee of ${ref}`, 'login', (assignee) => typeof assignee.login === 'string');
  checkNodes(issue.timelineItems, `the assignment events of ${ref}`, `an assignment event of ${ref}`, 'type, ID or assignee', (event) => {
    const assignee = event.assignee;
    // An assignee that is neither a user nor a bot has no login.
    return ['AssignedEvent', 'UnassignedEvent'].includes(event.__typename as string) && typeof event.id === 'string' && (assignee === null || (isRecord(assignee) && (assignee.login === undefined || typeof assignee.login === 'string')));
  });
  const names = issue.assignees.nodes.map(({ login }) => login.toLowerCase()).sort();
  if (issue.projectItems.pageInfo.hasNextPage !== false) return { error: t('github.assignment.noProjects.error') };
  const item = boardItem(issue.projectItems, (project) => {
    // A project the token cannot see could be the board, so it fails the read.
    if (project === null) throw new Error('GitHub returned a project the token cannot see.');
    return project.number === config.project.number && project.owner.login.toLowerCase() === config.project.owner.toLowerCase();
  });
  return { issue, names, assigned: inAssignedState(config, issue.state, item, names), onBoard: item !== undefined, statusKey: config.requireAssignee ? null : keyOfStatus(issue.id, statusAssignment(config, item, ref)) };
}

/**
 * Whether an issue is in the assigned state, from its own state, its item on the source's board and its assignees' lowercase logins. The poll's
 * search and the direct read both apply it, because the index behind the search's qualifiers can lag the fields the search returns by minutes.
 */
export function inAssignedState(config: GithubConfig, state: string, item: ProjectItem | undefined, names: readonly string[]): boolean {
  return (state === 'OPEN' || config.includeClosed) && item !== undefined && inAssignedStatus(config, item.fieldValueByName?.name) && (!config.requireAssignee || hasOperator(config, names));
}

/**
 * The key of an assignment by board status alone, without the issue's ID: null unless the board item is in an assigned status. The item's ID
 * names the issue's place on the board, which GitHub is expected to replace when the issue is removed and added back; the status value's
 * `updatedAt` changes when the status does, so leaving an assigned status and coming back gives a new key, as does a move between two assigned
 * statuses. The status-change timeline event would key only moves into the assigned statuses, but GitHub has not logged it reliably since about
 * 2026-09-25. With no status configured, any status is assigned, so the item alone keys it. The poll's search, the confirming read and the
 * lookup all apply it, so they agree on whether an assignment has a key.
 */
export function statusAssignment(config: GithubConfig, item: ProjectItem | undefined, ref: string): string | null {
  if (item === undefined || !inAssignedStatus(config, item.fieldValueByName?.name)) return null;
  if (typeof item.id !== 'string' || item.id === '') throw new ResponseError(`GitHub returned the board item of ${ref} without its ID.`);
  if (config.assignedStatuses.length === 0) return item.id;
  const updatedAt = item.fieldValueByName?.updatedAt;
  if (typeof updatedAt !== 'string' || updatedAt === '') throw new ResponseError(`GitHub returned the status of ${ref} without when it changed.`);
  return `${item.id}:${updatedAt}`;
}

function keyOfStatus(issueId: string, assignment: string | null): string | null {
  return assignment === null ? null : `${issueId}:${assignment}`;
}

/** Whether the issue is in the assigned state, read from the issue itself rather than issue search; a missing issue is not. */
export async function readAssigned(config: GithubConfig, gh: Gh, id: IssueId): Promise<{ assigned: boolean; keyed: boolean } | { error: string }> {
  try {
    const read = await readIssue(config, gh, id, null);
    if ('error' in read) {
      // gh reports every GraphQL error; another one beside the missing issue leaves the read failed.
      const lines = read.error.split('\n').filter((line) => line.trim() !== '');
      return lines.length > 0 && lines.every((line) => NO_ISSUE.test(line)) ? { assigned: false, keyed: false } : read;
    }
    return { assigned: read.assigned, keyed: config.requireAssignee ? hasOperator(config, read.names) : read.statusKey !== null };
  } catch (error) {
    return { error: error instanceof ResponseError ? error.message : t('github.assignment.unexpected.error') };
  }
}

/** Whether one of the operator's logins is among the lowercase logins of the issue's assignees, so its assignment has a key while `requireAssignee` is on. */
export function hasOperator(config: Pick<GithubConfig, 'logins'>, names: readonly string[]): boolean {
  const own = new Set(config.logins.map((login) => login.toLowerCase()));

  return names.some((login) => own.has(login));
}

/**
 * The ticket lookup's read of one issue: whether it is in the assigned state, by `readIssue`, the poll's one-issue rule, its open blockers by the
 * poll's rule, and the key of the current assignment; `missing` for an issue GitHub does not have. The caller checks the status field.
 */
export async function readLookup(config: GithubConfig, gh: Gh, id: IssueId): Promise<TicketLookup> {
  const walked = await walkAssignment(config, gh, id, false);

  if (walked === null) {
    return { error: t('github.assignment.none.error') };
  }

  if ('error' in walked || 'missing' in walked) {
    return walked;
  }

  const { lookup, issue } = walked;

  if (!isBlockerList(issue.blockedBy)) {
    return { error: `GitHub returned the blockers of ${lookup.ticket.ref} without their number, title, link, state or repository.` };
  }

  const { ticket } = lookup;

  return {
    ticket: { sourceKey: ticket.sourceKey, ref: ticket.ref, number: ticket.number!, repo: ticket.repo, sourceId: null, title: ticket.title, url: ticket.url, assigned: lookup.assigned, pool: false, sortAt: null, enteredAt: null, blockers: openBlockers(config, issue.blockedBy.nodes), keyed: lookup.assignmentKey !== null },
    assignmentKey: lookup.assignmentKey,
  };
}

/**
 * The current assignment and its key. With `requireAssignee` on, walks assignment events backward to the beginning of the current continuous
 * operator assignment, whose AssignedEvent keys it; with it off, the board status keys it (`statusAssignment`). With `onBoard`, an issue that is not on
 * the source's board is null, so another source can answer for it; a claimed ticket is read without it, so leaving the board
 * does not fail its source's poll.
 */
export async function readAssignment(config: GithubConfig, gh: Gh, id: IssueId, onBoard = false): Promise<AssignmentLookup | null> {
  const walked = await walkAssignment(config, gh, id, onBoard);

  if (walked === null || 'error' in walked) {
    return walked;
  }

  return 'missing' in walked ? { error: t('github.issueNotFound.error', { issue: refOf(config.repo, id.repo, id.number) }) } : walked.lookup;
}

type Walked = { lookup: Exclude<AssignmentLookup, { error: string }>; issue: AssignmentIssue } | { missing: true } | { error: string } | null;

/** `readAssignment`'s walk, with the issue it read last; `missing` for an issue GitHub does not have. */
async function walkAssignment(config: GithubConfig, gh: Gh, id: IssueId, onBoard: boolean): Promise<Walked> {
  const { repo, number } = id;
  const ref = refOf(config.repo, repo, number);
  const own = new Set(config.logins.map((login) => login.toLowerCase()));
  let held: Set<string> | null = null;
  let snapshot: string | null = null;
  let before: string | null = null;

  try {
    for (let page = 0; page < config.maxPages; page++) {
      const read = await readIssue(config, gh, id, before);
      if ('error' in read) {
        const lines = read.error.split('\n').filter((line) => line.trim() !== '');
        return before === null && lines.length > 0 && lines.every((line) => NO_ISSUE.test(line)) ? { missing: true } : read;
      }
      const { issue, names, assigned } = read;
      if (issue === null) return { missing: true };
      if (onBoard && !read.onBoard) return null;
      const ticket = { sourceKey: keyOf(config.repo, repo, number), ref, number: String(number), repo, title: issue.title, url: issue.url, open: issue.state === 'OPEN' || config.includeClosed };
      if (!config.requireAssignee) return { lookup: { ticket, assignmentKey: read.statusKey, assigned }, issue };
      const current = JSON.stringify([issue.updatedAt, names]);
      if (snapshot !== null && snapshot !== current) return { error: t('github.assignment.changed.error', { ticket: ref }) };
      snapshot = current;
      held ??= new Set(names.filter((login) => own.has(login)));
      if (held.size === 0) return { lookup: { ticket, assignmentKey: null, assigned }, issue };

      const info: Record<string, unknown> = issue.timelineItems.pageInfo;
      for (const event of [...issue.timelineItems.nodes].reverse()) {
        const login = event.assignee?.login?.toLowerCase();
        if (login === undefined || !own.has(login)) continue;
        if (event.__typename === 'UnassignedEvent') held.add(login);
        else {
          held.delete(login);
          if (held.size === 0) return { lookup: { ticket, assignmentKey: `${issue.id}:${event.id}`, assigned }, issue };
        }
      }
      if (info.hasPreviousPage !== true || typeof info.startCursor !== 'string' || !info.startCursor || info.startCursor === before) break;
      before = info.startCursor;
    }
    return { error: t('github.assignment.historyCut.error', { ticket: ref }) };
  } catch (error) {
    return { error: error instanceof ResponseError ? error.message : t('github.assignment.unexpected.error') };
  }
}
