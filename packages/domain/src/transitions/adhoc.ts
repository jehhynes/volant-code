import type { NewTicket, NewWorkItem, Outcome } from './domain.js';
import type { Ticket, WorkItem, Harness, SessionMode } from '../model.js';
import { adhocIdentity, isSession } from '../sources/builtInSources.js';
import type { ModelRef } from '@volant/shared/models';

/**
 * The ad-hoc source's work: a standalone session. Each transition takes the records it declares and the
 * event, and returns a refusal or the changes the caller writes in the event's transaction.
 */

/** A standalone session's title until its first message titles it. */
export const NEW_SESSION_TITLE = 'New session';

/**
 * A standalone session, empty or with `prompt` as its first message. `mode`: the mode of its next work session, for a harness whose modes switch
 * (`workItems.mode`). `effort`, `speed`: the model's, null or absent for the inherited ones. `project`: the project the work item is made in, the
 * page's; left out, the first project settings name. `by`: the session whose `session new` made it, in its own work item's project and folders;
 * the operator's otherwise. `title`: the title that session gave it, which the harness's own title does not replace.
 */
export type NewSessionEvent = { type: 'new-session'; project?: string; repoRoot: string; harness?: Harness; model?: ModelRef | null; effort?: string | null; speed?: string | null; prompt?: string; mode?: SessionMode; permissionMode?: string; by?: string; title?: string };
/** A title for a standalone session's conversation: its harness's, as `origin` says, from session `sessionId`, or its first message's when absent. */
export type ConversationTitleEvent = { type: 'conversation-title'; workItemId: number; text: string; origin?: 'harness-manual' | 'harness-auto'; sessionId?: string };

/** A short label while the harness has not named the conversation, or for a session that has no title of its own. */
export function summarizeMessage(message: string): string {
  const plain = message.replace(/^(?:\[voice\]\s*)+/i, '').replace(/\s+/g, ' ').trim();
  const sentence = plain.split(/(?<=[.!?])\s/, 1)[0] ?? '';
  const subject = sentence.replace(/^(?:please\s+|i(?:'d| would) like (?:you )?to\s+|can you\s+|could you\s+)/i, '').replace(/[.!]+$/, '').trim();
  return shortened(subject);
}

/** A title a session gives the work item its `session new` makes: one line, cut as a message's title is. */
export function givenTitle(title: string): string {
  return shortened(title.replace(/\s+/g, ' ').trim());
}

/** `subject` cut to 72 characters, at a word's end when it has one. */
function shortened(subject: string): string {
  if (subject.length <= 72) return subject;
  const short = subject.slice(0, 73).replace(/\s+\S*$/, '').trim();
  return short === '' ? subject.slice(0, 72) : short.slice(0, 72);
}

/** The next ad-hoc key after `keys`, the keys ad-hoc tickets hold or held before an earlier server moved them to a source, so none is used again. */
export function nextAdhocKey(keys: readonly string[]): string {
  return String(Math.max(0, ...keys.map(Number)) + 1);
}

/** An ad-hoc work item to add. */
export interface NewAdhoc {
  project: string;
  prompt: string | null;
  title: string;
  repoRoot: string;
  harness?: Harness | undefined;
}

/** An ad-hoc ticket and its work item, which the write links by the ticket's new ID. */
export interface AdhocInsert {
  ticket: NewTicket;
  item: Omit<NewWorkItem, 'ticketId'>;
}

/** An ad-hoc ticket under `key` and its running work item, whose session starts now. */
export function adhocInsert(key: string, adhoc: NewAdhoc, now: number): AdhocInsert {
  const { project, prompt, title, repoRoot, harness } = adhoc;

  return {
    ticket: { ...adhocIdentity(key, repoRoot), project, ref: `#${key}`, sourceId: null, title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: now, lastPolledAt: null },
    item: {
      model: null,
      effort: null,
      speed: null,
      playbook: null,
      ...(harness === undefined ? {} : { harness }),
      status: 'running',
      taskPrompt: prompt,
      guidance: null,
      warning: null,
      error: null,
      unassignedAt: null,
      queuedAt: null,
      createdAt: now,
      statusAt: now,
      readyAt: null,
      runStartedAt: now,
      arrivedAt: null,
      doneAt: null,
      doneReason: null,
    },
  };
}

/** What New session reads: the next ad-hoc key, and why the chosen harness cannot take it, or null. */
export interface AdhocRecords {
  key: string;
  /** The project the ticket belongs to. */
  project: string;
  harnessRefusal: string | null;
}

export interface AdhocChanges {
  insert: AdhocInsert;
  /** Written to the work item after its insert, as a change of its own in History: the operator's model with its effort and speed, and a standalone session's title origin. */
  set: Partial<NewWorkItem> | null;
}

/** Why a model the operator chose is refused: a blank name, or one of 200 characters or longer; null when absent or valid. */
export function modelRefusal(model: ModelRef | null | undefined): string | null {
  const name = model == null ? null : 'id' in model ? model.id : model.follow;

  return name !== null && (name.trim() === '' || name.length > 200) ? 'Choose a model name under 200 characters.' : null;
}

/** A reference with its name trimmed. */
export const trimmed = (model: ModelRef): ModelRef => ('id' in model ? { id: model.id.trim() } : { follow: model.follow.trim() });

function modelSet({ model, effort, speed, mode }: Pick<NewSessionEvent, 'model' | 'effort' | 'speed' | 'mode'>): Partial<NewWorkItem> {
  return { ...(model != null ? { model: trimmed(model) } : {}), ...(effort != null ? { effort: effort.trim() } : {}), ...(speed != null ? { speed: speed.trim() } : {}), ...(mode === undefined ? {} : { mode }) };
}

/**
 * a standalone session in its own running work item, empty or with its first message, which titles it until the harness names it.
 * The caller starts its session.
 */
export function newSession({ key, project, harnessRefusal }: AdhocRecords, event: NewSessionEvent, now: number): Outcome<AdhocChanges> {
  const refused = harnessRefusal ?? (event.repoRoot === '' ? 'Choose a folder for the session.' : null) ?? modelRefusal(event.model)
    ?? (event.permissionMode !== undefined && event.harness === undefined ? 'Choose a harness for the permission mode.' : null);

  if (refused !== null) {
    return { refused };
  }

  const message = event.prompt?.trim() ?? '';
  const given = event.title === undefined ? '' : givenTitle(event.title);
  const title = given !== '' ? given : message === '' ? NEW_SESSION_TITLE : summarizeMessage(message) || NEW_SESSION_TITLE;
  const insert = adhocInsert(key, { project, prompt: message === '' ? null : message, title, repoRoot: event.repoRoot, harness: event.harness }, now);

  return { changes: { insert, set: { ...modelSet(event), ...(event.permissionMode === undefined ? {} : { startChoice: { permission: { harness: event.harness!, mode: event.permissionMode } } }), ...(given !== '' ? { titleOrigin: 'session' as const } : title === NEW_SESSION_TITLE ? {} : { titleOrigin: 'generated' as const }) } } };
}

export interface TitleRecords {
  item: Pick<WorkItem, 'id' | 'playbook' | 'lastHarnessName' | 'titleOrigin'> | null;
  ticket: Pick<Ticket, 'id' | 'source' | 'title'> | null;
  /** The name a task session of the work item starts with, which a harness's own title of it repeats. */
  sessionName: string;
  /**
   * The event's session: whether it is the work item's current session, and whether it continues an earlier one, as a handoff or a new
   * session in the work item does. Null for an event that names no session.
   */
  session: { current: boolean; continues: boolean } | null;
}

export interface TitleChanges {
  ticket: { id: number; title: string };
  workItem: { id: number; patch: Pick<NewWorkItem, 'titleOrigin'> & Partial<Pick<NewWorkItem, 'lastHarnessName'>> };
}

/**
 * Keeps a standalone session's label current with its harness, preferring a manually chosen harness name; its first message titles it only
 * while it has the new session's title. Only the current session's harness titles it, and a session that continues an earlier one, whose
 * harness titles it from the handoff or its first message, replaces a title only with a name given in its harness. Null when the title stays.
 */
export function conversationTitle({ item, ticket, sessionName, session }: TitleRecords, event: ConversationTitleEvent): TitleChanges | null {
  if (item === null || ticket === null || !isSession(item, ticket)) return null;
  if (session !== null && (!session.current || (session.continues && event.origin === 'harness-auto' && ticket.title !== NEW_SESSION_TITLE))) return null;
  const { origin } = event;
  const title = origin === undefined ? summarizeMessage(event.text) : event.text.trim();
  if (title === '' || (title === item.lastHarnessName && origin === item.titleOrigin) || (origin !== undefined && title === sessionName) || (origin === undefined && ticket.title !== NEW_SESSION_TITLE)) return null;
  // A name given in the harness, or by the session that made the work item, outlasts the harness's own title.
  if (origin === 'harness-auto' && (item.titleOrigin === 'harness-manual' || item.titleOrigin === 'session')) return null;
  if (origin === undefined && (item.titleOrigin?.startsWith('harness') || item.titleOrigin === 'session')) return null;
  return { ticket: { id: ticket.id, title }, workItem: { id: item.id, patch: { titleOrigin: origin ?? 'generated', ...(origin === undefined ? {} : { lastHarnessName: title }) } } };
}
