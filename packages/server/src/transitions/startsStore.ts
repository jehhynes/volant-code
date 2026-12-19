import type { Session, SessionKind, SessionMode, Ticket, WorkItem, Worktree, PermissionMode, Harness } from '@volant/domain/model';
import type { Playbook } from '@volant/domain/settings/playbook';
import { inProject } from '@volant/domain/settings/playbook';
import type { Settings } from '@volant/domain/settings/settings';
import type { ModeSupport, SessionLaunch } from '@volant/domain/contract/harness';
import { harnessValues, startMode } from '@volant/domain/harnesses/harness';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { Registry } from '@volant/shared/registry';
import type { ReportTool } from '@volant/domain/reports/reports';
import { repoOf, ticketRoot } from '@volant/domain/git/repo';
import { isSession } from '@volant/domain/sources/builtInSources';
import { renderTaskPrompt, sessionContract, sessionPrompt } from '@volant/domain/settings/template';
import { itemHarness, nextStart, playbookHarness } from '@volant/domain/transitions/starts';
import type { LiveSession, QueuedItem, QueueRecords, StartRecords } from '@volant/domain/transitions/starts';
import { HOLDER_STOPPED } from '@volant/domain/transitions/observation';
import { retryOffered } from '@volant/domain/list/group';
import { SETUP_ONLY } from '@volant/domain/transitions/workItemCommands';
import { contractTerms } from '@volant/domain/transitions/approval';
import { Refusal } from '@volant/domain/transitions/domain';
import { launchOptions, modelLayers, preference, sessionName, sessionReports, templateValues } from '@volant/domain/transitions/sessionStart';
import { resolveChoice } from '@volant/domain/harnesses/models';
import type { ModelPreference, ModelRef } from '@volant/shared/models';
import type { HarnessModels } from '@volant/shared/models';
import type { StartSession } from '@volant/domain/transitions/sessionStart';
import { endHeldSessions, fail, setStatus } from './statusStore.js';
import type { StatusContext, StatusStore } from './statusStore.js';
import type { StopSession } from '@volant/domain/transitions/sessionStop';
import type { SessionQueries } from '../db/sessions.js';
import { pathKeyOn } from '../db/work.js';
import type { WorkQueries } from '../db/work.js';
import { CHILD_REPORTS, childStart } from '@volant/domain/transitions/sessionCommands';
import type { ChildStartEvent } from '@volant/domain/transitions/sessionCommands';
import { callerRefusal, itemRefusal } from '@volant/domain/transitions/sessionCommands';
import type { Applied } from '@volant/domain/transitions/domain';
import type { SessionFact } from '@volant/domain/transitions/sessionHistory';

/** What the queue reads: the work queries, the sessions that have not ended, and work items' sessions. */
export interface QueueStore {
  sessions: Pick<SessionQueries, 'activeSessions' | 'sessionsAmong'>;
  work: Pick<WorkQueries, 'ticket' | 'ticketsAmong' | 'workItemsAmong' | 'workItemsWithStatus' | 'approval'>;
}

/** Every session that has not ended, with its work item and ticket, in one read per table. */
export function liveSessions(store: QueueStore): LiveSession[] {
  const active = store.sessions.activeSessions();
  const items = new Map(store.work.workItemsAmong([...new Set(active.map((session) => session.workItemId))]).map((item) => [item.id, item]));
  const tickets = new Map(store.work.ticketsAmong([...new Set([...items.values()].map((item) => item.ticketId))]).map((ticket) => [ticket.id, ticket]));
  const latest = new Map(store.sessions.sessionsAmong([...items.keys()]).map((session) => [session.workItemId, session]));

  return active.map((session) => {
    const item = items.get(session.workItemId)!;

    return { ...session, item: { ...item, latest: latest.get(item.id)! }, ticket: tickets.get(item.ticketId)! };
  });
}

export function queueRecords(store: QueueStore, concurrency: number, playbooks: ReadonlyMap<string, Playbook>, harnessWaits: Readonly<Record<string, string>>): QueueRecords {
  return { concurrency, playbooks, live: liveSessions(store), harnessWaits };
}

/** A queued work item with its ticket and whether it is approved; `harness` is the harness its next session starts in. */
export function queuedItem(store: QueueStore, item: WorkItem, harness: Harness): QueuedItem {
  return { ...item, ticket: store.work.ticket(item.ticketId)!, harness, approved: store.work.approval(item.id)?.approved === true };
}

/** The queue's records for the scheduler; `harnessOf` names the harness a work item's next session starts in. */
export function startRecords(
  store: QueueStore,
  concurrency: number,
  playbooks: ReadonlyMap<string, Playbook>,
  harnessWaits: Readonly<Record<string, string>>,
  harnessOf: (item: WorkItem) => Harness,
): StartRecords {
  return { ...queueRecords(store, concurrency, playbooks, harnessWaits), queued: store.work.workItemsWithStatus('queued').map((item) => queuedItem(store, item, harnessOf(item))) };
}

/** The settings and harness choices a session's start reads. */
export interface StartConfig {
  settings: Settings;
  /** Why a queued start in each harness that is not Ready waits, by harness ID (HarnessDetection.waits). */
  harnessWaits: Readonly<Record<string, string>>;
  playbooks: ReadonlyMap<string, Playbook>;
  /** The report command prefix, `<sessions.nodePath> "<Volant Code folder>/server.js" report`. */
  report: string;
  /** The report tools, which decide the reports a session offers and apply those with a transition. */
  reports: Registry<ReportTool>;
  newSessionId(): string;
  /** The choices of `harness` for a new session of it in `mode`, such as IDs a restarted server finds it by (HarnessKind.prepare); none for an unknown one. */
  prepare(harness: Harness, mode: SessionMode): SessionLaunch;
  /** The modes `harness`'s sessions run in; none for an unknown one. */
  modes(harness: Harness): ModeSupport | undefined;
  /** The settings `harness` declares, which give a new session's permission mode and model; none for an unknown one. */
  harnessSettings(harness: Harness): HarnessSettings | undefined;
  /** `harness`'s model list as its last detection read it, which a start's model, effort and speed resolve against; null with none. */
  modelList(harness: Harness): HarnessModels | null;
  /** Whether a folder exists, so a worktree whose folder is gone neither counts as linked nor takes a session. */
  isFolder(path: string): boolean;
}

/** What a start reads besides the store, and where it adds its start and the releases it causes. */
export interface StartContext extends StartConfig, StatusContext {
  actions: { push(action: StartSession | StopSession): void };
}

/** What a start reads and writes. */
export interface StartStore extends StatusStore {
  work: StatusStore['work'] & Pick<WorkQueries, 'worktreesFor' | 'reposBySource' | 'triagesFor'>;
  sessions: StatusStore['sessions'] & Pick<SessionQueries, 'insertSession' | 'session'>;
}

/** Whether a session ended at its start, refused before its first message was taken, rather than after it ran (`sessionStartFailed`). */
function startFailed(session: Session): boolean {
  return session.outcome === 'failed' && session.outcomeDetail !== HOLDER_STOPPED;
}

/** Why New session in this work item… cannot start a task session where its playbook needs a worktree and none is linked. */
function setupRefusal(store: Pick<StartStore, 'sessions'>, item: WorkItem): string {
  if (item.status === 'unstarted') {
    return 'This playbook requires a worktree. Start the work item to set one up.';
  }

  return retryOffered({ ...item, sessions: store.sessions.sessionsFor(item.id) }) ? 'This playbook requires a worktree. Retry to start setup.' : 'This playbook requires a worktree, and none is linked.';
}

/**
 * The ticket's newest worktree whose folder exists, which a task session starts in and which counts as its linked worktree; null with none,
 * including when every linked worktree's folder is gone.
 */
export function liveWorktree(work: Pick<WorkQueries, 'worktreesFor'>, isFolder: (path: string) => boolean, ticketId: number): Worktree | null {
  return work.worktreesFor(ticketId).find((worktree) => isFolder(worktree.path)) ?? null;
}

/** Checks an explicit permission override against the modes the harness offers. */
export function permissionStartRefusal(context: StartConfig, harness: Harness, permissionMode: string | undefined): string | null {
  if (permissionMode === undefined) return null;
  const settings = context.harnessSettings(harness);
  if (settings === undefined) return 'This harness does not offer permission modes.';
  return settings.permissionModes.includes(permissionMode) ? null : `This harness does not offer permission mode ${permissionMode}.`;
}

/**
 * Why New session in this work item… cannot start in the work item in `harness` with `fresh`, checked before it stops anything: its playbook
 * moved to another project, needs a worktree and none is linked, or no model resolves (`resolveChoice`); else null.
 */
export function freshRefusal(store: Pick<StartStore, 'sessions' | 'work'>, context: StartConfig, item: WorkItem, harness: Harness, fresh: ModelPreference): string | null {
  const playbook = item.playbook === null ? null : (context.playbooks.get(item.playbook) ?? null);

  if (playbook !== null && !inProject(playbook, store.work.ticket(item.ticketId)!.project)) {
    return `Playbook ${playbook.name} has moved to another project. Move it back in Settings to start a session in this work item.`;
  }

  if (playbook?.kind === 'task' && playbook.requiresWorktree && liveWorktree(store.work, context.isFolder, item.ticketId) === null) return setupRefusal(store, item);

  const native = harness === playbookHarness(context.settings, context.playbooks, item);
  const choice = resolveChoice(harness, [fresh, ...modelLayers(context.settings, native ? playbook : null, 'task', harness, context.harnessSettings(harness))], context.modelList(harness));

  return 'error' in choice ? choice.error : null;
}

/**
 * Starts the work item's setup or task session. The task after a setup session takes the setup session's slot. `fresh`, from New
 * session in this work item… (`itemSession`), starts a task session with the operator's message as its prompt in that harness instead, never a setup,
 * with its model when not null. `setupIn`, from Retry in another harness, starts setup in that harness instead, never a task. `unattended`, for a
 * start no one asked for now, as the queue's, runs only in a Ready harness. Returns the session's ID, or null when the work item failed instead.
 */
export function startSession(store: StartStore, context: StartContext, item: WorkItem, fresh: { prompt: string; harness: Harness; model: ModelRef | null; effort?: string | null; speed?: string | null; permissionMode?: string } | null = null, setupIn: Harness | null = null, unattended = false): string | null {
  const { now, settings } = context;
  const ticket = store.work.ticket(item.ticketId)!;
  const source = settings.sources[ticket.source];
  const playbook = item.playbook === null ? null : (context.playbooks.get(item.playbook) ?? null);

  if (item.playbook !== null && playbook === null) {
    fail(store, now, item.id, `Playbook ${item.playbook} is not loaded.`);
    return null;
  }

  if (playbook !== null && playbook.kind !== 'task') {
    fail(store, now, item.id, `${playbook.name} is not a task playbook.`);
    return null;
  }

  if (playbook !== null && !inProject(playbook, ticket.project)) {
    fail(store, now, item.id, `Playbook ${playbook.name} has moved to another project. Move it back in Settings and Retry, or mark the work item done.`);
    return null;
  }

  const worktree = playbook?.requiresWorktree ? liveWorktree(store.work, context.isFolder, ticket.id) : null;
  const resolved = ticketRoot(settings, ticket);
  const repoRoot = 'root' in resolved ? resolved.root : '';
  // A start after Approve runs the approved prompt, as does every later one until the work item is done.
  const approval = store.work.approval(item.id);
  const approved = approval?.approved === true;
  const kind: SessionKind = playbook?.requiresWorktree === true && worktree === null ? 'setup' : 'task';

  if (kind === 'setup' && fresh !== null) {
    throw new Refusal(setupRefusal(store, item));
  }

  if (kind === 'task' && setupIn !== null) {
    throw new Refusal(SETUP_ONLY);
  }

  const cwd = worktree?.path ?? repoRoot;

  // A linked worktree does not lift a refusal, so an unlisted repository fails alike with and without one.
  if ('error' in resolved) {
    fail(store, now, item.id, resolved.error);
    return null;
  }

  const id = context.newSessionId();
  const values = templateValues(ticket, repoOf(settings, ticket), store.work.triagesFor(item.id).filter((entry) => entry.playbook !== null).at(-1)?.context ?? '', context.report);
  const session = isSession(item, ticket);
  let prompt: string;

  if (fresh !== null) {
    prompt = fresh.prompt;
  } else if (kind === 'setup') {
    const template = source?.setupPrompt ?? '';

    if (template === '') {
      fail(store, now, item.id, `sources.${ticket.source}.setupPrompt is not set.`);
      return null;
    }

    const rendered = renderTaskPrompt(template, values);

    if ('error' in rendered) {
      fail(store, now, item.id, `sources.${ticket.source}.setupPrompt: ${rendered.error}`);
      return null;
    }

    prompt = rendered.text;
  } else if (approval?.approved === true && approval.prompt !== null) {
    // The approvals table's CHECK keeps an approved review's prompt.
    prompt = approval.prompt;
  } else if (playbook === null) {
    // A conversation's first message starts only its first session that takes it: a retry after a failed start sends it again, one after a
    // session ran opens an empty conversation.
    prompt = session && store.sessions.sessionsFor(item.id).some((one) => !startFailed(one)) ? '' : (item.taskPrompt ?? '');
  } else if (kind === 'task' && item.startPrompt != null) {
    // Start's edited prompt replaces the playbook's template for this task session.
    prompt = item.startPrompt;
  } else {
    const rendered = renderTaskPrompt(playbook.template, values);

    if ('error' in rendered) {
      fail(store, now, item.id, `Playbook ${playbook.name}: ${rendered.error}`);
      return null;
    }

    prompt = rendered.text;
  }

  // A playbook runs its sessions in its own harness, else the default harness, the one its permission mode and model were checked against
  // (playbook.ts), unless Start chose another for its next task (`itemHarness`); an explicit choice applies only while the work item has no
  // playbook, through queued starts and retries. A setup session takes none of the playbook's launch options, so it can run in another.
  const harness = fresh?.harness ?? setupIn ?? itemHarness(settings, context.playbooks, item);
  // A playbook's permission mode and model, and the work item's model, were chosen for the work item's own harness, so a new session in
  // another takes the sessions' own.
  const native = harness === playbookHarness(settings, context.playbooks, item);
  const launchPlaybook = native ? playbook : null;
  const reports = sessionReports(context.reports, kind, approved && fresh === null, playbook);
  const support = context.modes(harness);
  const declared = context.harnessSettings(harness);
  // A fresh choice wins, then Start's choice for a task session in its harness, then the work item's own while it has no playbook, then the
  // playbook's and the harness's settings.
  const pending = native && playbook === null ? item : null;
  const started = kind === 'task' && item.startChoice != null && (item.startChoice.harness ?? harness) === harness ? item.startChoice : null;
  const choice = resolveChoice(
    harness,
    [
      fresh === null ? null : preference(fresh.model, fresh.effort, fresh.speed),
      started,
      pending === null ? null : preference(pending.model, pending.effort, pending.speed),
      ...modelLayers(settings, launchPlaybook, kind, harness, declared),
    ],
    context.modelList(harness),
  );

  // A start with no model to launch fails before anything is kept or prepared for it.
  if ('error' in choice) {
    fail(store, now, item.id, choice.error);
    return null;
  }

  // The mode kept on the work item for its next session, which a setup session leaves for the session after it. A harness that does not
  // switch modes ignores it.
  const chosen = kind === 'setup' ? null : (item.mode ?? null);
  // An unknown harness's start fails, so its mode is never used.
  const mode = support === undefined || declared === undefined ? 'terminal' : startMode(support, harnessValues(settings.harnesses, harness), declared, support.run === 'switch' ? chosen : null);

  // Every harness offers the same modes, so the start's mode holds in whichever harness it starts.
  const permission = fresh === null && kind === 'task' ? item.startChoice?.permission : undefined;
  const override = fresh === null ? permission?.mode : fresh.permissionMode;
  const permissionRefusal = permissionStartRefusal(context, harness, override);
  if (permissionRefusal !== null) {
    fail(store, now, item.id, permission ? permissionRefusal + ' Use Change start to choose another mode.' : permissionRefusal);
    return null;
  }
  const permissionMode = override ?? launchOptions(settings, launchPlaybook, kind, harness, declared).permissionMode;
  // The kept choice is used once, cleared with the session's row and record in this transaction.
  if (kind !== 'setup' && item.mode != null) {
    store.work.updateWorkItem(item.id, { mode: null });
  }
  // Stored before the start, so a server restarted during it finds the session.
  const launch = context.prepare(harness, mode);
  // The guidance waits through a setup session and a failed start for the task session, and an approved prompt does not take it.
  const guided = kind === 'task' && !approved && fresh === null;
  const full = sessionPrompt(prompt, id, guided ? item.guidance : null);

  if (kind === 'task' && playbook !== null && fresh === null) {
    store.work.updateWorkItem(item.id, { taskPrompt: full });
  }

  store.sessions.insertSession({
    id,
    workItemId: item.id,
    kind,
    harness,
    nativeSessionId: launch.nativeSessionId ?? null,
    shortId: null,
    cwd,
    state: 'starting',
    stateAt: now,
    turnAt: now,
    stateDetail: null,
    outcome: null,
    outcomeDetail: null,
    startedAt: now,
    endedAt: null,
    released: false,
    releasing: false,
    question: null,
    reports,
    retiredIds: [],
    harnessRecord: launch.harnessRecord ?? null,
    launchId: launch.launchId ?? null,
    permissionMode,
    promptless: session && prompt === '',
    requested: choice.requested,
    launched: choice.launched,
    effort: choice.effort,
    speed: choice.speed,
  });
  setStatus(store, now, item.id, { status: kind === 'task' ? 'running' : 'setup', queuedAt: null, error: null });
  // An older app-server thread leaves its subscription; an older held Code Mode session keeps running.
  endHeldSessions(store, context, item.id);
  context.actions.push({
    type: 'start-session',
    sessionId: id,
    workItemId: item.id,
    kind,
    harness,
    cwd,
    ...(resolved.repo !== null && cwd === repoRoot ? { clone: resolved.repo } : {}),
    prompt: full,
    contract: sessionContract(id, context.report, reports, context.reports, kind, contractTerms(kind, item, context.playbooks, approval)),
    name: session ? '' : sessionName(kind, item, ticket),
    permissionMode,
    model: choice.launched,
    effort: choice.effort,
    speed: choice.speed,
    mode,
    ...launch,
    ...(unattended ? { unattended: true as const } : {}),
  });

  return id;
}

/**
 * Why a session's command may not start a session in `folder`; null when it is one of the work item's own: a linked worktree whose folder
 * exists, or a folder one of its sessions runs in.
 */
export function foreignFolder(store: Pick<StartStore, 'work'>, context: Pick<StartContext, 'isFolder'>, item: Pick<WorkItem, 'ticketId'>, sessions: readonly Pick<Session, 'cwd'>[], folder: string): string | null {
  const key = pathKeyOn();
  const own = [...store.work.worktreesFor(item.ticketId).map((worktree) => worktree.path).filter((path) => context.isFolder(path)), ...sessions.map((one) => one.cwd)];

  return own.some((path) => key(path) === key(folder)) ? null : `${folder} is not one of this work item's folders: give a linked worktree or a folder one of its sessions runs in.`;
}

/**
 * Where `session new` from session `by` makes its work item: its own work item's project, in `folder`, one of that work item's folders, and
 * `harness` Ready; or why not, as `session start` refuses a child.
 */
export function sessionNewPlace(store: Pick<StartStore, 'work' | 'sessions'>, context: Pick<StartContext, 'isFolder'> & Pick<ChildStartContext, 'harnessRefusal'>, by: string, folder: string, harness: Harness): { project: string } | { refused: string } {
  const caller = store.sessions.session(by);
  const item = caller === null ? null : store.work.workItem(caller.workItemId);

  if (caller === null || item === null) {
    return { refused: `Unknown session ${by}.` };
  }

  const sessions = store.sessions.sessionsFor(item.id);
  const refused = callerRefusal(caller, sessions, 'new') ?? itemRefusal(item) ?? foreignFolder(store, context, item, sessions, folder) ?? context.harnessRefusal(harness, 'continue');

  return refused === null ? { project: store.work.ticket(item.ticketId)!.project } : { refused };
}

/** What `session start` reads besides `StartContext`: whether the harness takes a start that continues work now, and History's facts. */
export interface ChildStartContext extends StartContext {
  harnessRefusal(harness: Harness, kind: 'continue'): string | null;
}

/**
 * `session start`: starts a child session of the caller's work item, with the caller's message as its prompt, in a Ready harness, under that
 * harness's permission mode and model in Settings unless the event names a model, effort or speed. It changes neither the work item's status nor
 * its current session, and stops nothing. Its folder is the caller's, or one of the work item's own: a linked worktree whose folder exists, or a
 * folder one of its sessions runs in. Makes the child, or refuses with why not.
 */
export function applyChildStart(store: StartStore, context: ChildStartContext, event: ChildStartEvent): Applied<SessionFact> {
  const caller = store.sessions.session(event.sessionId);
  const item = caller === null ? null : store.work.workItem(caller.workItemId);
  const sessions = item === null ? [] : store.sessions.sessionsFor(item.id);
  const outcome = childStart({ caller, sessions, item }, event);

  if ('refused' in outcome) {
    return outcome;
  }

  const { now, settings } = context;
  const { folder } = outcome.changes;
  const foreign = event.worktree === true ? null : foreignFolder(store, context, item!, sessions, folder);

  if (foreign !== null) {
    return { refused: foreign };
  }

  const harness = event.harness;
  const refused = context.harnessRefusal(harness, 'continue');

  if (refused !== null) {
    return { refused };
  }

  const declared = context.harnessSettings(harness);
  const support = context.modes(harness);
  const choice = resolveChoice(harness, [preference(event.model === undefined ? null : { id: event.model }, event.effort, event.speed), ...modelLayers(settings, null, 'child', harness, declared)], context.modelList(harness));

  if ('error' in choice) {
    return { refused: choice.error };
  }

  // A check before `--worktree` adds the folder: everything but the folder holds, and nothing is written.
  if (event.check === true) {
    return { made: null, fact: null };
  }

  const mode = support === undefined || declared === undefined ? 'terminal' : startMode(support, harnessValues(settings.harnesses, harness), declared, null);
  const launch = context.prepare(harness, mode);
  const id = context.newSessionId();
  const reports = CHILD_REPORTS.filter((report) => context.reports.get(report) !== undefined);
  const ticket = store.work.ticket(item!.ticketId)!;

  const permissionMode = launchOptions(settings, null, 'child', harness, declared).permissionMode;
  store.sessions.insertSession({
    permissionMode,
    id,
    workItemId: item!.id,
    kind: 'child',
    parentId: caller!.id,
    name: event.name ?? null,
    harness,
    nativeSessionId: launch.nativeSessionId ?? null,
    shortId: null,
    cwd: folder,
    state: 'starting',
    stateAt: now,
    turnAt: now,
    stateDetail: null,
    outcome: null,
    outcomeDetail: null,
    startedAt: now,
    endedAt: null,
    released: false,
    releasing: false,
    question: null,
    reports,
    retiredIds: [],
    harnessRecord: launch.harnessRecord ?? null,
    launchId: launch.launchId ?? null,
    promptless: false,
    requested: choice.requested,
    launched: choice.launched,
    effort: choice.effort,
    speed: choice.speed,
  });
  context.actions.push({
    type: 'start-session',
    sessionId: id,
    workItemId: item!.id,
    kind: 'child',
    harness,
    cwd: folder,
    prompt: event.prompt,
    contract: sessionContract(id, context.report, reports, context.reports, 'child'),
    name: sessionName('child', item!, ticket),
    permissionMode,
    model: choice.launched,
    effort: choice.effort,
    speed: choice.speed,
    mode,
    ...launch,
  });

  return { made: { workItemId: item!.id, sessionId: id }, fact: { type: 'child-started', harness: event.label, child: id, model: choice.launched } };
}

/**
 * Starts queued work items in order while slots are free, skipping a ticket with another session in a turn. A session holds a
 * slot only while its work item runs, so a question, an approval, a block, Done and Snoozed do not stall the queue.
 */
export function scheduleStarts(store: StartStore & QueueStore, context: StartContext): void {
  const records = () => startRecords(store, context.settings.sessions.concurrency, context.playbooks, context.harnessWaits, (item) => itemHarness(context.settings, context.playbooks, item));

  // Each start leaves its work item running, set up or failed, so it is no longer queued.
  for (let id = nextStart(records(), context.now); id !== null; id = nextStart(records(), context.now)) {
    startSession(store, context, store.work.workItem(id)!, null, null, true);
  }
}
