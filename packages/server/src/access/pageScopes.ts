import { shownTitle } from '@volant/domain/model';
import { randomBytes } from 'node:crypto';
import type { Session, WorkItem } from '@volant/domain/model';
import { REFUSAL } from '@volant/shared/routes/route';
import { OTHER_PROJECT } from '@volant/shared/routes/selectionRoutes';
import type { ProjectInput, RefusalCode } from '@volant/shared/routes/route';
import { windowFolders } from './workspaces.js';
import { pathKeyOn } from '../db/work.js';
import { isWorktree } from '../git/worktrees.js';
import type { Snapshot } from '../read-model/snapshot.js';

/** Why the server refuses a page key that no connected page holds, as after the page's stream ended or the server restarted (403). */
export const PAGE_GONE = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
/** Why the server refuses a request about a work item or session from a connected page that has none open (403). */
export const NOTHING_OPEN = 'This page has no work item open, so that was not done. Open one and try again.';
/** Why the server refuses a request about a work item, session or message outside what the page shows, as after it opened another (403). */
export const NOT_SHOWN = 'This page now shows another work item or session, so that was not done. Check what it shows and try again.';
/** Why the server refuses to select a work item it does not have, as after it was deleted, or a session that is not that work item's (403). */
export const GONE_ITEM = 'Volant Code has no such work item, or that session is not one of its sessions.';
/** Why the server refuses a route that acts in the page's project when this environment runs none of the page's projects (403). */
export const NO_PROJECT_HERE = 'This environment does not run the project this page shows, so that was not done here.';
/** Why the server refuses to mark seen a reply that is not in the session the page shows (403). */
export const NOT_IN_SESSION = 'That reply is not in the session this page shows.';
/** Why the server refuses a page key that another browser sign-in or origin holds (403). */
export const OTHER_SIGN_IN = "This page's connection belongs to another sign-in or address. Reload the page.";

/** The 403 for a page whose connection ended. */
export function pageClosed(): { status: 403; body: { error: string; code: RefusalCode } } {
  return { status: 403, body: { error: PAGE_GONE, code: REFUSAL.pageClosed } };
}

/**
 * The 403 for a request outside a page's scope, saying which of the scope rule's facts failed: the key is no
 * connected page's (`known` false), the page has no work item open (`scope` null), or the request names something the page does not show.
 */
function outOfScope(known: boolean, scope: PageScope | null): ScopeRefusal {
  return !known ? pageClosed() : { status: 403, body: { error: scope === null ? NOTHING_OPEN : NOT_SHOWN, code: REFUSAL.outOfScope } };
}

const CONVERSATION_CHANGED = "You switched to another session, so that was not done. Try again.";

/** The 409 for a command or read for a scope generation that is no longer the page's, as after it opened another conversation. */
export function scopeChanged(): ScopeRefusal {
  return { status: 409, body: { error: CONVERSATION_CHANGED, code: REFUSAL.scopeChanged } };
}

/** Why the page cannot talk to or change an earlier session of its work item, which it shows read-only. */
export const EARLIER_SESSION = 'This is an earlier session of the work item, shown read-only.';
/** Why a `session` route that names no session is refused while the page's work item has none yet (409). */
const NO_SESSION = 'No session has started yet.';

/** Why the router refuses a scoped route: the page's scope does not hold what the route acts on. */
export type ScopeRefusal = { status: 403 | 409; body: { error: string; code?: RefusalCode } };

/** What a `work-item` or `session` route's input names of its scope, each checked against the page's scope when present. */
export interface ScopeIds {
  /** The scope generation the page showed; an upload's query gives it as digits. */
  scopeGen?: number | string;
  workItemId?: number;
  sessionId?: string | null;
}

/** The page's selected work item, as the router checked it for a `work-item` route. */
export interface WorkItemScope extends PageScope {
  workItemId: number;
  /**
   * Why the scope no longer holds after an await, or null. A route that names a session is checked again in full, so a page that moved is
   * refused 403; any other gets 409 once the page's work item or folder, for a `session` route or with `session` the session it shows, or the
   * scope generation it named, changed.
   */
  recheck(session?: boolean): ScopeRefusal | null;
  /** The same work item's scope now, as after its first session started in another folder; 409 once the page shows another work item. */
  follow(): ScopeRefusal | WorkItemScope;
}

/** The current session of the page's selected work item, as the router checked it for a `session` route. */
export interface SessionScope extends WorkItemScope {
  sessionId: string;
}

/** The pages' scopes, as the router reads them to check a route. */
export interface ScopeSource {
  isPage(key: string): boolean;
  scope(key: string): PageScope | null;
  /** The session as the store has it now: the work item's current session, an earlier one, or null for none of its sessions. */
  storedSession(workItemId: number, sessionId: string): 'current' | 'earlier' | 'child' | null;
  /** Whether an earlier session takes a reply: a task session whose view takes messages. */
  repliable?(sessionId: string): boolean;
  /** Why a `page` or `browse` route's input names something outside the page's projects ({@link ProjectInput}), or null. */
  projectRefusal?(key: string, declared: ProjectInput, input: unknown): ScopeRefusal | null;
}

/**
 * Checks a `work-item` or `session` route against the page's scope: 403 for a key no page holds, a page with
 * no work item open, or a work item or session the input names that the page does not show; 409 for a scope generation that is no longer the
 * page's; and for `session`, 409 for a work item with no session yet, and for an earlier session the page shows unless the route takes one
 * (`earlier`: a reply in it, which makes it the work item's session, and what goes with a reply). With `child`, a route that names a child
 * session acts on it while the page shows its work item's current session, whose conversation has the child's prompts too.
 */
export function checkScope(source: ScopeSource, key: string, need: 'session', ids: ScopeIds, earlier?: boolean, child?: boolean): ScopeRefusal | SessionScope;
export function checkScope(source: ScopeSource, key: string, need: 'work-item' | 'session', ids: ScopeIds, earlier?: boolean, child?: boolean): ScopeRefusal | WorkItemScope;
export function checkScope(source: ScopeSource, key: string, need: 'work-item' | 'session', ids: ScopeIds, earlier = false, child = false): ScopeRefusal | WorkItemScope {
  const known = source.isPage(key);
  const page = known ? source.scope(key) : null;
  const scope = page?.workItemId == null ? null : { ...page, workItemId: page.workItemId };
  const named = ids.sessionId ?? null;
  // A child whose prompts the shown current session's conversation has.
  const beside = child && scope !== null && named !== null && scope.earlier !== true && scope.sessionId !== null && source.storedSession(scope.workItemId, scope.sessionId) === 'current' && source.storedSession(scope.workItemId, named) === 'child';

  if (scope === null || (named !== null && scope.sessionId !== named && !beside) || (ids.workItemId !== undefined && scope.workItemId !== ids.workItemId)) {
    return outOfScope(known, scope);
  }

  if (ids.scopeGen !== undefined && scope.scopeGen !== Number(ids.scopeGen)) {
    return scopeChanged();
  }

  const sessionId = named ?? scope.sessionId;

  if (need === 'session') {
    if (sessionId === null) {
      return { status: 409, body: { error: NO_SESSION } };
    }

    // The store may have a newer session, or none, before the page's scope follows it. An earlier session the page shows may have become current.
    // A child session the page shows takes every session route, as the current one does.
    const stored = source.storedSession(scope.workItemId, sessionId);

    if (scope.earlier === true && !earlier && stored !== 'child') {
      return { status: 409, body: { error: EARLIER_SESSION } };
    }

    if (!beside && stored !== (scope.earlier === true ? 'earlier' : 'current') && stored !== 'current' && !(stored === 'child' && scope.earlier === true)) {
      return named !== null ? outOfScope(known, scope) : stored === null ? { status: 409, body: { error: NO_SESSION } } : scopeChanged();
    }

    // An earlier session that takes no reply, such as a setup session, stays read-only for every route.
    if (stored === 'earlier' && source.repliable?.(sessionId) !== true) {
      return { status: 409, body: { error: EARLIER_SESSION } };
    }
  }

  const recheck = (session = false): ScopeRefusal | null => {
    if (named !== null) {
      const again = checkScope(source, key, need, ids, earlier, child);

      return 'recheck' in again ? null : again;
    }

    const now = source.scope(key);
    const same = now !== null && now.workItemId === scope.workItemId && now.cwd === scope.cwd && ((need !== 'session' && !session) || now.sessionId === sessionId);

    if (!same || (ids.scopeGen !== undefined && now.scopeGen !== Number(ids.scopeGen))) {
      return scopeChanged();
    }

    // As at entry: the store may have a newer session, or none, before the page's scope follows it.
    const stored = need === 'session' ? source.storedSession(scope.workItemId, sessionId!) : 'current';

    return stored === 'current' || (stored === 'child' && scope.earlier === true) || (stored === 'earlier' && scope.earlier === true && earlier && source.repliable?.(sessionId!) === true) ? null : stored === null ? { status: 409, body: { error: NO_SESSION } } : scopeChanged();
  };
  const follow = (): ScopeRefusal | WorkItemScope => {
    const now = checkScope(source, key, 'work-item', {});

    return 'recheck' in now && now.workItemId === scope.workItemId ? now : scopeChanged();
  };

  return { ...scope, sessionId, recheck, follow };
}

/**
 * Runs a read that names no scope generation for the scope the router checked, and once more in the page's scope now when that scope moved
 * while it read but the page still shows the same work item in a folder, as when the work item's first session starts in its worktree. The
 * recheck's refusal (`recheck(session)`) when the scope moved to another work item or no folder, or moved again during the second read. `drop`
 * releases a value that is not answered.
 */
export async function readInScope<T>(scope: WorkItemScope, read: (scope: WorkItemScope) => Promise<T>, { session = false, drop }: { session?: boolean; drop?: (value: T) => void } = {}): Promise<{ scope: WorkItemScope; value: T } | ScopeRefusal> {
  const first = await read(scope);
  const moved = scope.recheck(session);

  if (moved === null) {
    return { scope, value: first };
  }

  drop?.(first);

  const now = scope.follow();

  if (!('recheck' in now)) {
    return now;
  }

  if (now.cwd === null) {
    return moved;
  }

  const again = await read(now);
  const still = now.recheck(session);

  if (still !== null) {
    drop?.(again);
    return still;
  }

  return { scope: now, value: again };
}

/** What a web page may see: its selected work item and session. */
export interface PageScope {
  /** The web page, bound to the work item it selected. */
  kind: 'page';
  /** The page key, which every conversation route names. */
  key: string;
  /** The folder the selected work item's window works in, where its sessions run; null before it is known. */
  folder: string | null;
  /** The selected work item's title (`shownTitle`). */
  title: string;
  /** Rises each time the page's selected conversation or its current session changes, so a command for the earlier one is refused. */
  scopeGen: number;
  /** The selected conversation's work item. */
  workItemId: number | null;
  /** The selected conversation's current session's folder, or the checkout before its first. */
  cwd: string | null;
  /**
   * The worktrees the Changes and Files tabs choose among (`tabsTarget`): the ticket's worktrees whose folders exist, newest report first, then
   * `cwd` when it is none of them, since a session can run in a main checkout and link the worktrees it made elsewhere.
   */
  worktrees: readonly string[];
  /** `cwd` when it ends `worktrees` as the session's own folder rather than one of the ticket's worktrees; left out otherwise. */
  sessionFolder?: string;
  /** The child sessions' own folders that end `worktrees`, each with the child it names; left out with none. */
  childFolders?: Readonly<Record<string, string>>;
  /** How many worktrees the ticket lists, whose folders exist or not; left out with none. */
  linked?: number;
  /** The worktree the operator picked for the work item, as `worktrees` spells it, while it is listed; left out while the tabs follow the newest. */
  pick?: string;
  /** The session the page shows: the current session, or an earlier session of the work item that the page chose (`earlier`); null before its first. */
  sessionId: string | null;
  /** The page shows an earlier session of its work item, read-only; left out for the current session. */
  earlier?: true;
}

/** How a page's projects are read and checked: the projects settings name, and the project of what a route's input names. */
export interface ProjectLookup {
  /** The keys of the projects this environment runs, in settings' order. */
  keys(): string[];
  /** A ticket's project; null for a ticket the store does not have. */
  ticket(ticketId: number): string | null;
  /** A session's work item; null for a session the store does not have. */
  session(sessionId: string): number | null;
  /** A source's or a schedule's project, as settings name it; null for one settings do not name. */
  source(name: string): string | null;
  schedule(name: string): string | null;
}

export interface PageScopesDeps {
  /** The pages' projects; left out, every page shows every project, with no check. */
  projects?: ProjectLookup;
  store: {
    workItem(id: number): Pick<WorkItem, 'id' | 'ticketId' | 'status' | 'name'> | null;
    ticket(id: number): { title: string; repoRoot: string } | null;
    sessionsFor(workItemId: number): Array<Pick<Session, 'id' | 'cwd'> & { shortId?: string | null | undefined; parentId?: string | null | undefined }>;
    /** The ticket's worktrees, newest report first, whether or not their folders exist. */
    worktreesFor(ticketId: number): Array<{ path: string }>;
    /** The worktree the operator picked for the work item (`worktreeViews`), or null. */
    worktreePick(workItemId: number): string | null;
  };
  newKey?(): string;
  /** Whether an earlier session takes a reply (`ScopeSource.repliable`); none does without it. */
  repliable?(sessionId: string): boolean;
  /** Whether a folder exists; tests replace it. */
  isFolder?(path: string): boolean;
  /** How two folder paths are compared (`pathKeyOn`); this computer's way without it. */
  platform?: NodeJS.Platform;
}

interface Page {
  key: string;
  title: string;
  folder: string | null;
  /** The work item's ticket's worktrees, newest report first, as the store had them at the latest snapshot. */
  stored: readonly string[];
  /** The worktree the operator picked for the work item, or null. */
  pick: string | null;
  scopeGen: number;
  selected: number | null;
  sessionId: string | null;
  /** An earlier session of the selected work item the page shows instead of the current one; null shows the current one. */
  pinned: string | null;
  cwd: string | null;
  /** The folders of the work item's child sessions with the child each names, as `session start --worktree` made them. */
  children: ReadonlyArray<{ path: string; child: string }>;
  /** The sign-in the page's stream was opened with, which holds the key for its operations; null on this computer without one. */
  signIn: string | null;
  /** The projects the page chose (`page-projects`), whole, as it sent them; null before it chose, when it shows the first project. */
  projects: readonly string[] | null;
}

/**
 * The scope rule: each web page's conversation stream gets a page key, bound to nothing until it selects a work
 * item, and then to that work item. Never kept in the store, so a reload starts unbound.
 */
export class PageScopes implements ScopeSource {
  readonly #pages = new Map<string, Page>();
  /** The latest snapshot, which a page's `select` reads its work item's window from. */
  #snapshot: Snapshot | null = null;

  constructor(private readonly deps: PageScopesDeps) {}

  /** Registers a web page's conversation stream, opened with `signIn`, and returns its page key. */
  openPage(signIn: string | null = null): string {
    const key = this.deps.newKey?.() ?? randomBytes(24).toString('hex');

    this.#pages.set(key, { key, title: '', folder: null, stored: [], pick: null, scopeGen: 0, selected: null, sessionId: null, pinned: null, cwd: null, children: [], signIn, projects: null });
    return key;
  }

  /** Who holds a page key for its operations: the sign-in its stream was opened with, or null once its stream closed. */
  signInOf(key: string): string | null {
    return this.#pages.get(key)?.signIn ?? null;
  }

  /**
   * The projects the page shows here: those it chose that this environment runs, in the order it sent them, or the first this environment
   * runs before it chose (so a page of an earlier build shows that one); with no lookup, those it chose. Empty for an unknown key.
   */
  projectsOf(key: string): readonly string[] {
    const page = this.#pages.get(key);
    const lookup = this.deps.projects;

    if (page === undefined) {
      return [];
    }

    if (lookup === undefined) {
      return page.projects ?? [];
    }

    const keys = lookup.keys();

    // With no project in settings, the page shows the work of none, whose tickets carry the empty key.
    if (keys.length === 0) {
      return [''];
    }

    return page.projects === null ? keys.slice(0, 1) : page.projects.filter((one) => keys.includes(one));
  }

  /** Whether `project` is among the page's projects; always, without a lookup. */
  #shows(key: string, project: string | null): boolean {
    return this.deps.projects === undefined || (project !== null && this.projectsOf(key).includes(project));
  }

  /** Whether the work item is in one of the page's projects; one the store does not have counts as in, so its own refusal answers. */
  showsWorkItem(key: string, workItemId: number): boolean {
    const item = this.deps.store.workItem(workItemId);

    return item === null || this.deps.projects === undefined || this.#shows(key, this.deps.projects.ticket(item.ticketId));
  }

  /**
   * Binds the page to `projects`, as it chose them (`page-projects`), raising its `scopeGen`; its selection ends when its work item's project
   * is not among them. False for an unknown key.
   */
  bindProjects(key: string, projects: readonly string[]): boolean {
    const page = this.#pages.get(key);

    if (page === undefined) {
      return false;
    }

    page.projects = [...projects];

    if (page.selected !== null && !this.showsWorkItem(key, page.selected)) {
      page.selected = null;
      page.pinned = null;
    }

    this.#place(page);
    this.#follow(page);
    page.scopeGen++;
    return true;
  }

  /** Why the input of a route declared with `declared` names something outside the page's projects, or null ({@link ProjectInput}). */
  projectRefusal(key: string, declared: ProjectInput, input: unknown): ScopeRefusal | null {
    const lookup = this.deps.projects;

    // The router refuses a key no open page holds before this check.
    if (lookup === undefined || declared === 'machine' || !this.#pages.has(key)) {
      return null;
    }

    const fields = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
    const value = (field: string | undefined): unknown => (field === undefined ? undefined : fields[field]);
    const number = (field: string | undefined): number | null => (typeof value(field) === 'number' ? (value(field) as number) : null);
    const text = (field: string | undefined): string | null => (typeof value(field) === 'string' ? (value(field) as string) : null);
    const inProject = declared === 'page' ? null : text(declared.inProject);

    if (declared === 'page' || (declared.inProject !== undefined && inProject === null)) {
      return this.projectsOf(key).length > 0 ? null : { status: 403, body: { error: NO_PROJECT_HERE, code: REFUSAL.outOfScope } };
    }

    // The project a route creates in or acts on must be one this environment runs, as well as one the page shows.
    if (inProject !== null && !lookup.keys().includes(inProject)) {
      return { status: 403, body: { error: NO_PROJECT_HERE, code: REFUSAL.outOfScope } };
    }
    const workItem = number(declared.workItem) ?? (text(declared.session) === null ? null : lookup.session(text(declared.session)!));
    const item = workItem === null ? null : this.deps.store.workItem(workItem);
    // Each named thing the store or settings do not have, and a project key this environment does not run, is left to the route's own
    // refusal; a stored ticket keeps its project after Remove project, so its work stays out of the projects the page shows.
    const projectKey = text(declared.key);
    const named = [
      item === null ? null : lookup.ticket(item.ticketId),
      number(declared.ticket) === null ? null : lookup.ticket(number(declared.ticket)!),
      text(declared.source) === null ? null : lookup.source(text(declared.source)!),
      text(declared.schedule) === null ? null : lookup.schedule(text(declared.schedule)!),
      projectKey !== null && lookup.keys().includes(projectKey) ? projectKey : null,
      inProject,
    ].filter((project): project is string => project !== null);

    return named.every((project) => this.#shows(key, project)) ? null : { status: 403, body: { error: OTHER_PROJECT, code: REFUSAL.outOfScope } };
  }

  /** Whether the key is a connected web page's. */
  isPage(key: string): boolean {
    return this.#pages.has(key);
  }

  close(key: string): void {
    this.#pages.delete(key);
  }

  keys(): string[] {
    return [...this.#pages.keys()];
  }

  /** Binds every page again in a new snapshot; returns the keys whose selected conversation, its current session, its worktrees or its pick changed. */
  update(snapshot: Snapshot): string[] {
    this.#snapshot = snapshot;

    return [...this.#pages.values()].filter((page) => this.#bind(page)).map((page) => page.key);
  }

  /**
   * A page's selected work item again: its title, folders and current session; true when its selection, session, pin, worktrees or pick
   * changed. Only a new selection, session or pin raises `scopeGen`: a worktree linked mid-session changes what the tabs may read, not the
   * conversation.
   */
  #bind(page: Page): boolean {
    const before = { selected: page.selected, sessionId: page.sessionId, pinned: page.pinned, stored: page.stored.join('\n'), pick: page.pick };

    // A work item deleted, or of a project the page no longer shows, as after Remove project, is no longer selected.
    if (page.selected !== null && (this.deps.store.workItem(page.selected) === null || !this.showsWorkItem(page.key, page.selected))) {
      page.selected = null;
    }

    this.#place(page);
    this.#follow(page);

    // An earlier session the page showed that became current, after a reply in it, is no longer pinned.
    const changed = page.selected !== before.selected || page.sessionId !== before.sessionId || page.pinned !== before.pinned;

    if (changed) {
      page.scopeGen++;
    }

    return changed || page.stored.join('\n') !== before.stored || page.pick !== before.pick;
  }

  /**
   * A page's work item's title, the folder its window works in, its ticket's worktrees and its pick. The worktrees are read from the store, so
   * a work item the snapshot leaves out, as an old done one, keeps them.
   */
  #place(page: Page): void {
    const id = page.selected;

    if (id === null) {
      page.stored = [];
      page.pick = null;
      return;
    }

    const item = this.deps.store.workItem(id);
    const ticket = item === null ? null : this.deps.store.ticket(item.ticketId);
    const shown = this.#snapshot?.workItems.find((one) => one.id === id);

    page.title = item === null || ticket === null ? page.title : shownTitle(item, ticket);
    // A ticket with no root of its own, as a GitHub issue's, stores ''; it has no folder until a session or worktree gives one.
    page.folder = (shown === undefined ? null : (windowFolders(shown)?.[0] ?? null)) ?? (ticket?.repoRoot || null);
    page.stored = item === null ? [] : this.deps.store.worktreesFor(item.ticketId).map((worktree) => worktree.path);
    page.pick = item === null ? null : this.deps.store.worktreePick(id);
  }

  /**
   * The selected conversation's current session and its folder, else the checkout; the earlier session the page pinned while that is still an
   * earlier session of the selected work item. The folder stays the current session's, so the work item's artifacts and changes stay its own
   * while an earlier session shows, such as a setup session that ran in the repository's root.
   */
  #follow(page: Page): void {
    const sessions = page.selected === null ? [] : this.deps.store.sessionsFor(page.selected);
    const latest = sessions.at(-1);
    const pinned = page.pinned === null ? undefined : sessions.find((one) => one.id === page.pinned && one !== latest);
    const shown = pinned ?? latest;

    page.pinned = pinned?.id ?? null;
    page.sessionId = shown?.id ?? null;
    page.cwd = page.selected === null ? null : (latest?.cwd ?? page.folder);
    page.children = sessions.filter((one) => one.parentId != null && one.cwd !== '').map((one) => ({ path: one.cwd, child: one.shortId ?? one.id }));
  }

  /**
   * The page's scope, or null for an unknown key or a page with no selection. Whether each worktree's folder exists is checked at each call,
   * so a route's recheck sees one deleted while it read, and one that comes back is listed again.
   */
  scope(key: string): PageScope | null {
    const page = this.#pages.get(key);

    if (page === undefined || page.selected === null) {
      return null;
    }

    const same = pathKeyOn(this.deps.platform);
    const exists = this.deps.isFolder ?? isWorktree;
    const live = page.stored.filter((path) => exists(path));
    const cwd = page.cwd;
    // A session in one of the ticket's worktrees is that row, listed while its folder exists and not again as the session's folder.
    const sessionFolder = cwd === null || cwd === '' || page.stored.some((path) => same(path) === same(cwd)) ? undefined : cwd;
    const base = sessionFolder === undefined ? live : [...live, sessionFolder];
    // A child's own worktree, which no other session starts in, is listed last under the child's name.
    const childFolders = page.children.filter((one) => exists(one.path) && !base.some((path) => same(path) === same(one.path)));
    const worktrees = [...base, ...childFolders.map((one) => one.path).filter((path, index, all) => all.findIndex((other) => same(other) === same(path)) === index)];
    const pick = page.pick === null ? undefined : worktrees.find((path) => same(path) === same(page.pick!));

    return {
      kind: 'page',
      key,
      folder: page.folder,
      title: page.title,
      scopeGen: page.scopeGen,
      workItemId: page.selected,
      cwd,
      worktrees,
      ...(sessionFolder === undefined ? {} : { sessionFolder }),
      ...(childFolders.length === 0 ? {} : { childFolders: Object.fromEntries(childFolders.map((one) => [one.path, one.child])) }),
      ...(pick === undefined ? {} : { pick }),
      ...(page.stored.length === 0 ? {} : { linked: page.stored.length }),
      sessionId: page.sessionId,
      ...(page.pinned === null ? {} : { earlier: true as const }),
    };
  }

  repliable(sessionId: string): boolean {
    return this.deps.repliable?.(sessionId) === true;
  }

  storedSession(workItemId: number, sessionId: string): 'current' | 'earlier' | 'child' | null {
    const sessions = this.deps.store.sessionsFor(workItemId);
    const session = sessions.find((one) => one.id === sessionId);

    return sessions.at(-1)?.id === sessionId ? 'current' : session === undefined ? null : session.parentId != null ? 'child' : 'earlier';
  }

  /** Whether the page has selected this work item. */
  holds(key: string, workItemId: number): boolean {
    const page = this.#pages.get(key);

    return page !== undefined && page.selected === workItemId && this.deps.store.workItem(workItemId) !== null;
  }

  /**
   * Selects any work item the store knows, raising the page's `scopeGen`; the scope rule then holds it to that work
   * item. `sessionId` names one of the work item's sessions, an earlier one to show it, which changes nothing until a reply in it, or the current one. False for an unknown
   * key, work item or session.
   */
  select(key: string, workItemId: number, sessionId: string | null = null): boolean {
    const page = this.#pages.get(key);

    if (page === undefined || this.deps.store.workItem(workItemId) === null || (sessionId !== null && !this.deps.store.sessionsFor(workItemId).some((one) => one.id === sessionId))) {
      return false;
    }

    page.selected = workItemId;
    page.pinned = sessionId;
    this.#place(page);
    this.#follow(page);
    page.scopeGen++;
    return true;
  }

  /** The keys of connected pages whose selected conversation's shown session is this one. */
  showing(sessionId: string): string[] {
    return [...this.#pages.values()].filter((page) => page.selected !== null && page.sessionId === sessionId).map((page) => page.key);
  }

  /**
   * The operator picked one of the work item's worktrees, or cleared the pick: each page that selected it holds the pick from now on, without a
   * new scope generation; the keys of those pages.
   */
  picked(workItemId: number, path: string | null): string[] {
    const keys = this.listing(workItemId);

    for (const key of keys) {
      this.#pages.get(key)!.pick = path;
    }

    return keys;
  }

  /** The keys of connected pages that selected the work item. */
  listing(workItemId: number, except: string | null = null): string[] {
    return [...this.#pages.keys()].filter((key) => key !== except && this.holds(key, workItemId));
  }
}
