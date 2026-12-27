import { openReview } from '../list/group.js';
import type { Approval, Session, SessionKind, Ticket, WorkItem, PermissionMode } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';
import type { Settings } from '../settings/settings.js';
import type { TemplateVariable } from '../settings/template.js';
import type { Registry } from '@volant/shared/registry';
import type { ReportTool } from '../reports/reports.js';
import type { StartAction } from '../contract/harness.js';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { ModelPreference, ModelRef } from '@volant/shared/models';
import { modelRefOf } from '@volant/shared/models';
import { EFFORT_KEY, SPEED_KEY } from '../harnesses/harness.js';
import { restoreApproval, status } from './observation.js';
import type { SessionStep } from './observation.js';

/** A session's start as the flow issues it: what its harness runs, and what the server checks before. */
export type StartSession = {
  type: 'start-session';
  /** The `repos` entry whose checkout `cwd` must be, when its folder is the start's; the server refuses a folder that is not a checkout. */
  clone?: string;
  /** A start no one asked for now, as the queue's, which runs only in a Ready harness; a manual start leaves it out. */
  unattended?: true;
} & StartAction;

/** A session's start as its harness reported it (HarnessKind.start, reconcile). */
export type StartEvent =
  /** `startPrompt`: the state detail of a session waiting on a prompt before it starts, in its harness's words; `launchId`: its process's launch. */
  | { type: 'session-started'; sessionId: string; nativeSessionId: string | null; shortId: string; startPrompt?: string; launchId?: string }
  | { type: 'session-start-failed'; sessionId: string; message: string }
  /** A start a restarted server cannot settle yet, with why, which its work item shows until it settles. */
  | { type: 'session-start-pending'; sessionId: string; message: string }
  /**
   * A start this server ran that it could not confirm, as one its harness answered unconfirmed or one past its deadline, with why, which its work
   * item shows as its error until the roster reads settle it.
   */
  | { type: 'session-start-unconfirmed'; sessionId: string; message: string };

const START_EVENTS: ReadonlySet<string> = new Set<StartEvent['type']>(['session-started', 'session-start-failed', 'session-start-pending', 'session-start-unconfirmed']);

export function isStartEvent(event: { type: string }): event is StartEvent {
  return START_EVENTS.has(event.type);
}

const patch = (item: WorkItem, fields: Partial<Omit<WorkItem, 'id'>>): SessionStep => ({ type: 'work', item, step: { type: 'patch', patch: fields } });

/**
 * The session runs: its state, and the work item's warning, error and guidance its start settled. `item` is its latest open work item, null
 * when a newer session replaced it, whose own start the work item shows.
 */
export function sessionStarted(session: Session, item: WorkItem | null, event: Extract<StartEvent, { type: 'session-started' }>, now: number): SessionStep[] {
  if (session.state !== 'starting') {
    return [];
  }

  // A session started with no prompt waits for the operator's first message.
  const state = event.startPrompt !== undefined ? { state: 'waiting' as const, stateDetail: event.startPrompt } : { state: session.promptless === true ? ('idle' as const) : ('running' as const), stateDetail: null };
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { nativeSessionId: event.nativeSessionId, shortId: event.shortId, ...state, stateAt: now, ...(event.launchId === undefined ? {} : { launchId: event.launchId }) } }];

  if (item === null) {
    return steps;
  }

  if (session.stateDetail !== null && item.warning === session.stateDetail) steps.push(patch(item, { warning: null }));
  if (item.error !== null) steps.push(patch(item, { error: null }));

  // The started task session's prompt holds the guidance or Start's edited prompt, and it runs with Start's choice.
  return session.kind === 'task' && (item.guidance !== null || item.startChoice != null || item.startPrompt != null) ? [...steps, patch(item, { guidance: null, startChoice: null, startPrompt: null })] : steps;
}

/** A start a restarted server cannot settle yet: the session and its latest work item show why. */
export function startPending(session: Session, item: WorkItem | null, message: string): SessionStep[] {
  if (session.state !== 'starting') {
    return [];
  }

  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { stateDetail: message } }];

  return item === null ? steps : [...steps, patch(item, { warning: message })];
}

/** A start this server could not confirm: its latest open work item shows why while the session still starts. */
export function startUnconfirmed(session: Session, item: WorkItem | null, message: string): SessionStep[] {
  return session.state === 'starting' && item !== null ? [patch(item, { error: message })] : [];
}

/**
 * The start failed. One that failed before its harness confirmed it, under a launch its harness chose, has no session to resume, so the IDs
 * chosen for it go; Retry starts a new session. `item` is the session's latest work item. A start that held the work item's approval, as New
 * session in this work item… and a handoff to another harness do, returns it to that approval with the cause, as a run that ends without a
 * report does.
 */
export function startFailed(session: Session, item: WorkItem | null, approval: Pick<Approval, 'state' | 'sending' | 'approved'> | null, cause: string, now: number): SessionStep[] {
  const unused = session.shortId === null && session.launchId != null ? { nativeSessionId: null, launchId: null } : {};
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { state: 'ended', stateDetail: null, stateAt: now, endedAt: now, outcome: 'failed', outcomeDetail: cause, released: true, ...unused } }];

  if (item === null) {
    return steps;
  }

  if (item.unassignedAt !== null) {
    return [...steps, { type: 'work', item, step: { type: 'done' } }];
  }

  if (session.stateDetail !== null && item.warning === session.stateDetail) steps.push(patch(item, { warning: null }));

  return [...steps, openReview(item, approval) ? restoreApproval(item, cause) : status(item, { status: 'failed', error: cause, queuedAt: null })];
}

/**
 * The reports a session's prompt offers. A playbook's task session gets stage, link and the playbook's own; a setup or approved
 * session finishes with done, and an ad-hoc prompt has no playbook to narrow them. Every task session names itself.
 */
export function sessionReports(tools: Registry<ReportTool>, kind: SessionKind, approved: boolean, playbook: TaskPlaybook | null): string[] {
  const offered = (report: string, offer: ReportTool['offer']): boolean => {
    switch (offer) {
      case 'always':
        return true;
      case 'playbook':
        // An ad-hoc work item has no playbook to change.
        return kind !== 'task' || approved ? SETUP_REPORTS.has(report) : playbook === null ? report !== 'playbook' : playbook.reports.includes(report);
      case 'task':
        return kind === 'task';
    }
  };

  return tools.all().filter(([report, entry]) => offered(report, entry.offer)).map(([report]) => report);
}

/** The reports a playbook could list that a setup or approved session gets. */
const SETUP_REPORTS: ReadonlySet<string> = new Set(['worktree', 'done']);

/**
 * The permission mode a session of this kind starts with: a task session's playbook's, else the settings of harness `id`, at the key its
 * declaration `harness` names; empty for a harness that is not registered.
 */
export function launchOptions(settings: Pick<Settings, 'harnesses'>, playbook: Playbook | null, kind: SessionKind, id: string, harness: HarnessSettings | undefined): { permissionMode: PermissionMode } {
  const own = kind === 'task' && playbook?.kind === 'task' ? playbook : null;
  const key = harness?.launch.permissionMode;
  const value = key === undefined ? undefined : settings.harnesses[id]?.[key];

  return { permissionMode: own?.permissionMode ?? (typeof value === 'string' ? value : '') };
}

/**
 * The model preferences a session of this kind starts from after any fresh or pending choice, first wins: a task session's playbook's model,
 * then the settings of harness `id` (its model at the key its declaration `harness` names, its effort and speed).
 */
export function modelLayers(settings: Pick<Settings, 'harnesses'>, playbook: Playbook | null, kind: SessionKind, id: string, harness: HarnessSettings | undefined): ModelPreference[] {
  const own = kind === 'task' && playbook?.kind === 'task' ? playbook : null;
  const values = settings.harnesses[id] ?? {};
  const text = (key: string): string => {
    const value = values[key];

    return typeof value === 'string' ? value.trim() : '';
  };
  const model = harness === undefined ? undefined : modelRefOf(values[harness.launch.model]);

  return [
    own === null ? {} : preference(own.model, own.effort, own.speed),
    preference(model ?? null, text(EFFORT_KEY) || null, text(SPEED_KEY) || null),
  ];
}

/** A preference of the fields set: each null or absent one left out, so it inherits. */
export function preference(model: ModelRef | null | undefined, effort: string | null | undefined, speed: string | null | undefined, harness?: string | null): ModelPreference {
  return { ...(harness == null ? {} : { harness }), ...(model == null ? {} : { model }), ...(effort == null || effort === '' ? {} : { effort }), ...(speed == null || speed === '' ? {} : { speed }) };
}

/** What a task playbook's Run as gives a start: its harness, else the default harness, and its model, effort and speed. */
export function runAs(settings: Pick<Settings, 'models'>, playbook: TaskPlaybook | null): ModelPreference {
  return preference(playbook?.model, playbook?.effort, playbook?.speed, playbook?.harness ?? settings.models.default.harness);
}

/** The template variables of a session's prompt but its ID and report command, from its ticket, the ticket's repository and its triage's context. */
export function templateValues(ticket: Ticket, repo: string, context: string): Record<Exclude<TemplateVariable, 'session.id' | 'report'>, string> {
  return {
    'ticket.source': ticket.source,
    'ticket.sourceKey': ticket.sourceKey,
    'ticket.ref': ticket.ref,
    'ticket.repo': repo,
    'ticket.number': ticket.number,
    'ticket.title': ticket.title,
    'ticket.url': ticket.url,
    'ticket.context': context,
  };
}

const SESSION_NAME_PREFIX = 'volant · ';

/** The name a session starts with, which a Code Mode session's holder label also carries. */
export function sessionName(kind: SessionKind, item: Pick<WorkItem, 'playbook'>, ticket: Pick<Ticket, 'source' | 'sourceKey'>): string {
  return `${SESSION_NAME_PREFIX}${kind === 'task' ? (item.playbook ?? 'ad-hoc') : kind} · ${ticket.source} ${ticket.sourceKey}`;
}

/** Whether a name a CLI recorded is one Volant Code gave the session (`sessionName`), under any playbook, or a fork's copy of it, not the operator's. */
export function isSessionName(name: string): boolean {
  return name.startsWith(SESSION_NAME_PREFIX);
}
