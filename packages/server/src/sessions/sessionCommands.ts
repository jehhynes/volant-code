import { t } from '@volant/shared/language/serverTexts';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Registry } from '@volant/shared/registry';
import type { Session } from '@volant/domain/model';
import type { ProjectSettings } from '@volant/domain/settings/settings';
import { shownTitle } from '@volant/domain/model';
import { waitsOnCard } from '@volant/domain/list/group';
import { callerRefusal, itemRefusal } from '@volant/domain/transitions/sessionCommands';
import { redactCredentials } from '@volant/domain/reports/credential';
import { VOLANT_LINE, activityNote, otherLine, parentLine } from '@volant/domain/conversation/sender';
import type { SessionVerb } from '@volant/domain/transitions/sessionCommands';
import { CHILD_START, NEW_ITEM_ELSEWHERE, NEW_ITEM_START, SESSION_LIST, SESSION_SEND, SESSION_STOP } from '@volant/shared/routes/controlRoutes';
import type { AnswerBy, ChildStart, NewItemAnswer, NewItemStart, SendOutcome, SessionCaller, SessionList, SessionSend, SessionStop } from '@volant/shared/routes/controlRoutes';
import type { LinkSessionLine, LinkSessionMessageAnswer, LinkSessionMessageInput, LinkSessionNewAnswer, LinkSessionNewInput } from '@volant/shared/routes/linkRoutes';
import type { MessageSender } from '@volant/domain/conversation/conversation';
import { MAX_MESSAGE_CHARS } from '@volant/shared/routes/route';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Activity } from '../activity.js';
import { handleRoute, handleSessionRoute } from '../routes/routeHandler.js';
import { Repeats } from '../routes/repeats.js';
import type { RepeatPorts } from '../routes/repeats.js';
import { MESSAGE_APPROVAL_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import { callerRefused, COMMAND_WORDS } from './callerCheck.js';
import type { CallerCheckDeps } from './callerCheck.js';
import type { LinkSender } from '../link/linkSender.js';
import type { MessageApproval, MessageApprovalQueries, NewWorkOptions } from '../db/messageApprovals.js';
import type { ServerRequest } from '@volant/shared/routes/sessionRoutes';

/** How long the caller check may wait for a roster read, inside the session command's 10-second wait. */
export const COMMAND_CHECK_MS = 5_000;

/**
 * How long a session command that reaches a paired environment may take from when the server receives it, caller check included, so it answers
 * inside the CLI's 10-second wait.
 */
export const PEER_COMMAND_MS = 9_000;

/** How long before the CLI stops waiting (`answerBy`) work with a paired environment ends, so the answer reaches the CLI. */
export const ANSWER_MARGIN_MS = 500;

/** What a restart onto a new build names while it waits for a session command. */
const COMMANDING = 'a session command is being handled';

/** What the session commands read. */
export interface SessionCommandsDeps extends CallerCheckDeps {
  harnesses: Pick<Registry<Pick<HarnessKind, 'session' | 'modes'>>, 'get'>;
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor' | 'sessionByShortId'>;
  work: Pick<WorkQueries, 'workItem' | 'workItems' | 'ticket'>;
  /** A harness's name as the page shows it, such as Claude; its ID for an unknown one. */
  harnessLabel(harness: string): string;
  send(event: FlowEvent): FlowResult;
  /** Adds a note to the session's conversation. */
  note(sessionId: string, text: string): void;
  /** Adds a worktree detached at the HEAD of `folder` for a child (`addChildWorktree`): its path, or git's error line. */
  addWorktree(folder: string): Promise<{ path: string } | { error: string }>;
  /** Why a harness takes no start or message that continues work now, with its status; null while it is Ready. */
  harnessRefusal(harness: string): string | null;
  /** The headline of the session's latest state, as its `stage` report or a reply set it; null with none. */
  stage(sessionId: string): string | null;
  /** Sends `text` from session `from`, or a paired environment's session, to session `to` on the operator's message path (`ConversationService.sessionMessage`). */
  message(from: string | MessageSender, to: string, text: string): { queued: boolean; id: string } | { refused: string };
  /** The parent's start (`messageId` null) or message opened or joined its child's result (`ChildResults.opened`). */
  opened(childId: string, parentId: string, messageId: string | null): void;
  /** The parent stopped its child: its open result ends with nothing pushed (`ChildResults.stoppedByParent`). */
  stoppedByParent(childId: string): void;
  /** The paired environments, which list and take messages for their sessions (`LinkSender`). */
  peers: Pick<LinkSender, 'named' | 'sessionList' | 'sessionMessage' | 'sessionNew'>;
  /** Whether session `sessionId` exchanged a message with session `peerSession` of the paired environment `environment` (`ConversationQueries.mayReply`). */
  mayReply(sessionId: string, environment: string, peerSession: string): boolean;
  /** Lets session `sessionId` message session `peerSession` of the paired environment `environment` without the operator's Allow (`ConversationQueries.addReplyGrant`). */
  addReplyGrant(sessionId: string, environment: string, peerSession: string, started?: boolean): void;
  /** Whether session `sessionId` messaged that session first (`ConversationQueries.startedWith`). */
  startedWith(sessionId: string, environment: string, peerSession: string): boolean;
  /** The projects in settings. */
  projects(): Record<string, ProjectSettings>;
  /** The harnesses registered here, by ID. */
  harnessIds(): string[];
  /** The folder a paired environment's `session new` in project `project` runs in, `typed` or the project's first repository here (`remoteNewFolder`), or why not. */
  remoteFolder(project: string, typed: string | undefined): { folder: string } | { refused: string };
  /** The messages held for the operator's Allow and the environments each work item may message. */
  approvals: Pick<MessageApprovalQueries, 'hold' | 'forSession' | 'all' | 'consume' | 'grant' | 'granted'>;
  /** Runs `fn` in one store transaction. */
  transaction<T>(fn: () => T): T;
  /** The held messages changed, so the list and the conversation show them again. */
  changed(): void;
  /** Runs `work` after the answer, as an operation a server restart waits for. */
  background(work: () => Promise<void>): void;
}

/** What a paired environment's `session new` came to without a started session: made but blocked, surely not made, or maybe made. */
type NewNotMade = { blocked: string } | { notSent: string } | { unknown: string };

/** The commands a session runs through `server.js session <verb>`, each as that session, checked by its credential. */
export class SessionCommands {
  constructor(private readonly deps: SessionCommandsDeps) {}

  /**
   * The live sessions on this environment, one line each: every work item's current session that is not done and started, then the caller's own
   * child sessions. Child sessions of other sessions are left out, since only their parent can message them.
   */
  async list(caller: SessionCaller & SessionList): Promise<{ lines: string[] } | { refused: string }> {
    if (caller.targetEnvironment !== undefined) {
      return this.#peerList(caller, caller.targetEnvironment);
    }

    const refused = await this.#refused(caller, 'list');

    if (refused !== null) {
      return { refused };
    }

    const { sessions, work } = this.deps;
    const current = work
      .workItems(Number.MAX_SAFE_INTEGER)
      .filter((item) => item.status !== 'done')
      .flatMap((item) => {
        const session = sessions.sessionsFor(item.id).at(-1);

        return session === undefined || session.shortId === null ? [] : [this.#line(session, shownTitle(item, work.ticket(item.ticketId)!), session.id === caller.sessionId ? ' (you)' : '')];
      });
    const own = sessions.session(caller.sessionId)!;
    const children = sessions.sessionsFor(own.workItemId).filter((one) => one.parentId === own.id);

    return { lines: [...current, ...children.map((child) => this.#line(child, `your child session${this.#stageOf(child.id)}`, ''))] };
  }

  /** `: <headline>` of the session's latest state, or nothing. */
  #stageOf(sessionId: string): string {
    const stage = this.deps.stage(sessionId);

    return stage === null ? '' : `: ${stage}`;
  }

  /**
   * Starts a child session of the caller's work item, with the caller's message, in the harness named or the caller's own, and answers its ID
   * at once. The message starts with the line that names the parent, so the child does not take it for the operator's.
   */
  async start(input: SessionCaller & ChildStart): Promise<{ id: string } | { refused: string }> {
    const refused = await this.#refused(input, 'start');

    if (refused !== null) {
      return { refused };
    }

    let caller = this.deps.sessions.session(input.sessionId)!;
    const harness = input.harness ?? caller.harness;
    const label = this.deps.harnessLabel(harness);
    // A credential in the message, as from pasted output, goes nowhere: not into the child, its conversation or the parent's note.
    const text = redactCredentials(input.text);
    // The name shows on one line of the page.
    const name = input.name === undefined ? '' : redactCredentials(input.name).replace(/\s+/g, ' ').trim();
    const event = (folder: string | undefined, extra: { worktree?: true; check?: true }) =>
      this.deps.send({
        type: 'child-start',
        sessionId: caller.id,
        prompt: `${parentLine(this.deps.harnessLabel(caller.harness), caller.id)}\n${text}`,
        ...(name === '' ? {} : { name }),
        harness,
        label,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        ...(input.speed === undefined ? {} : { speed: input.speed }),
        ...(folder === undefined ? {} : { folder }),
        ...extra,
      });
    let folder = input.folder;

    if (input.worktree === true) {
      // Everything but the folder is checked before git adds one, so a start refused for its caller, work item, harness or model adds none.
      const checked = event(undefined, { worktree: true, check: true });

      if (checked.refused !== null) {
        return { refused: checked.refused };
      }

      const added = await this.deps.addWorktree(caller.cwd);

      if ('error' in added) {
        return { refused: `git could not add a worktree: ${added.error}` };
      }

      // The caller may have ended, been relaunched or replaced while git ran: its credential and place are checked again.
      const again = await this.#refused(input, 'start');

      if (again !== null) {
        return { refused: `${again} The worktree git added stays at ${added.path}.` };
      }

      caller = this.deps.sessions.session(input.sessionId)!;
      folder = added.path;
    }

    const result = event(folder, input.worktree === true ? { worktree: true } : {});
    const id = result.made?.sessionId;

    if (result.refused !== null || id === undefined) {
      const kept = input.worktree === true && folder !== undefined ? ` The worktree git added stays at ${folder}.` : '';

      return { refused: `${result.refused ?? 'The session was not started.'}${kept}` };
    }

    this.deps.opened(id, caller.id, null);
    this.deps.note(caller.id, activityNote(`Started a ${label} session, ${id}`, text));

    return { id };
  }

  /**
   * Makes a work item in the caller's project, as New session does, under the title given or else one from the message, and starts its session with the caller's message, in the harness named or
   * the caller's own and the folder named or the caller's own; answers the session's ID. The message starts with the line that names the caller
   * and its work item, and both work items' History record it. The new work item is no child: its session's replies stay in it.
   */
  async newItem(input: SessionCaller & NewItemStart): Promise<NewItemAnswer | { refused: string }> {
    if (input.targetEnvironment !== undefined) {
      return this.#peerNew(input, input.targetEnvironment);
    }

    const refused = await this.#refused(input, 'new');

    if (refused !== null) {
      return { refused };
    }

    const caller = this.deps.sessions.session(input.sessionId)!;
    const text = redactCredentials(input.text);
    const from = otherLine(this.deps.harnessLabel(caller.harness), caller.id, this.#title(caller));
    // A harness whose sessions run in one mode ignores it, so a skill can name it for any harness.
    const mode = this.deps.harnesses.get(input.harness ?? caller.harness)?.modes?.run === 'switch' ? input.mode : undefined;
    const result = this.deps.send({
      type: 'new-session',
      by: caller.id,
      repoRoot: input.folder ?? caller.cwd,
      ...(input.title === undefined ? {} : { title: redactCredentials(input.title) }),
      harness: input.harness ?? caller.harness,
      ...(input.model === undefined ? {} : { model: { id: input.model } }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.speed === undefined ? {} : { speed: input.speed }),
      ...(mode === undefined ? {} : { mode }),
      // A title from the message leaves out the line naming the sender, which the session gets.
      prompt: text,
      attachPrompt: () => `${from}\n${text}`,
    });

    if (result.refused !== null || result.made === undefined) {
      return { refused: result.refused ?? 'The work item was not made.' };
    }

    const item = this.deps.work.workItem(result.made.workItemId)!;
    const title = shownTitle(item, this.deps.work.ticket(item.ticketId)!);
    const id = result.made.sessionId;

    if (id === undefined) {
      return { refused: `Made the work item "${title}", but its session did not start: ${item.error ?? 'no session started.'}` };
    }

    const label = this.deps.harnessLabel(input.harness ?? caller.harness);

    this.deps.send({ type: 'session-messaged', sessionId: caller.id, sent: true, other: `${label} session ${id}`, title });
    this.deps.send({ type: 'session-messaged', sessionId: id, sent: false, other: `${this.deps.harnessLabel(caller.harness)} session ${caller.id}`, title: this.#title(caller) });
    this.deps.note(caller.id, activityNote(`Started a ${label} session, ${id}, in a new work item · ${title}`, text));

    return { id };
  }

  /**
   * Sends the caller's message to its child session, or to another work item's current session, named by its ID or the short ID the page shows,
   * under the line that names the sender: `[from parent Claude session s1]` to a child, else `[from Claude session s1 · <work item title>]`. It
   * starts a turn of an idle session (`sent`), or joins or waits for its running one (`queued`). Only a message to a child opens a result; a
   * message between work items is recorded in both work items' History.
   */
  async send(input: SessionCaller & SessionSend): Promise<{ outcome: SendOutcome } | { refused: string }> {
    const remote = /^([^:]+):(.+)$/.exec(input.target);

    if (remote !== null) {
      return this.#peerSend(input, remote[1]!, remote[2]!);
    }

    const refused = await this.#refused(input, 'send');

    if (refused !== null) {
      return { refused };
    }

    const caller = this.deps.sessions.session(input.sessionId)!;
    const closed = itemRefusal(this.deps.work.workItem(caller.workItemId)!);

    if (closed !== null) {
      return { refused: closed };
    }

    const target = this.#target(caller, input.target);

    if ('refused' in target) {
      return target;
    }

    if (target.state === 'starting') {
      return { refused: `${target.id} is still starting; send again once \`list\` shows it running.` };
    }

    const unready = this.deps.harnessRefusal(target.harness);

    if (unready !== null) {
      return { refused: unready };
    }

    const text = redactCredentials(input.text);
    const child = target.parentId === caller.id;
    const name = (session: Session) => `${this.deps.harnessLabel(session.harness)} session ${session.id}`;
    const label = this.deps.harnessLabel(caller.harness);
    const sent = this.deps.message(caller.id, target.id, `${child ? parentLine(label, caller.id) : otherLine(label, caller.id, this.#title(caller))}\n${text}`);

    if ('refused' in sent) {
      return sent;
    }

    if (child) {
      this.deps.opened(target.id, caller.id, sent.id);
      this.deps.note(caller.id, activityNote(`Sent a message to the ${name(target)}`, text));
    } else {
      this.deps.send({ type: 'session-messaged', sessionId: caller.id, sent: true, other: name(target), title: this.#title(target) });
      this.deps.send({ type: 'session-messaged', sessionId: target.id, sent: false, other: name(caller), title: this.#title(caller) });
      this.deps.note(caller.id, activityNote(`Sent a message to the ${name(target)} · ${this.#title(target)}`, text));
    }

    return { outcome: sent.queued ? 'queued' : 'sent' };
  }

  /**
   * The session a message goes to, by its ID or short ID: the caller's own child, or another work item's current session that is not done; or
   * why not.
   */
  #target(caller: Session, id: string): Session | { refused: string } {
    const own = this.#child(caller, id);

    if (own !== undefined) {
      return own;
    }

    const target = this.deps.sessions.session(id) ?? this.deps.sessions.sessionByShortId(id);

    if (target === null) {
      return { refused: `Volant Code has no session ${id}; \`list\` names the live ones.` };
    }

    if (target.id === caller.id) {
      return { refused: 'A session cannot message itself.' };
    }

    return this.#messageable(target);
  }

  /** The session, when another work item's session may message it: not a child, its work item's current session, and that work item not done; or why not. */
  #messageable(target: Session): Session | { refused: string } {
    if (target.kind === 'child') {
      return { refused: `${target.id} is a child session; only its parent can message it.` };
    }

    const current = this.deps.sessions.sessionsFor(target.workItemId).at(-1)!;

    if (current.id !== target.id) {
      return { refused: `${target.id} is not current; its work item's current session is ${current.id}.` };
    }

    return itemRefusal(this.deps.work.workItem(target.workItemId)!) === null ? target : { refused: `${target.id}'s work item is done, or Volant Code is triaging, queueing or setting it up.` };
  }

  /** Whether sessions of project `from` on a paired environment may message those of project `project` here: the same project, or one its settings name (`messagesFrom`). */
  #takesFrom(project: string, from: string): boolean {
    const settings = this.deps.projects()[project];

    return settings !== undefined && (project === from || settings.messagesFrom?.includes(from) === true);
  }

  /**
   * The sessions a session of project `project` on a paired environment may message, as `list` reads them: each work item's current session that
   * is not done and started; never a child. Refused when no project here takes messages from that project.
   */
  peerList(project: string): { sessions: LinkSessionLine[] } | { refused: string } {
    const { sessions, work } = this.deps;

    if (!Object.keys(this.deps.projects()).some((key) => this.#takesFrom(key, project))) {
      return { refused: `This environment does not run project ${project}, and no project here takes messages from it. Name it on a project's General page in Settings here.` };
    }

    const listed = work
      .workItems(Number.MAX_SAFE_INTEGER)
      .filter((item) => item.status !== 'done' && this.#takesFrom(work.ticket(item.ticketId)!.project, project))
      .flatMap((item) => {
        const session = sessions.sessionsFor(item.id).at(-1);

        return session === undefined || session.shortId === null ? [] : [{ id: session.id, harness: this.deps.harnessLabel(session.harness), state: this.#state(session), title: shownTitle(item, work.ticket(item.ticketId)!) }];
      });

    return { sessions: listed };
  }

  /**
   * A message from session `input.from` of the paired environment `peer` on `machine` to session `input.target` here, which must take a
   * message from another work item's session and be in a project that takes messages from `input.project`, or have messaged that session
   * first, so its reply arrives though no project here names its project. It goes on the message path under the line that names the sender with
   * its machine, and the receiving work item's History records it.
   */
  peerMessage(peer: string, machine: string, input: Omit<LinkSessionMessageInput, 'token' | 'protocol'>): LinkSessionMessageAnswer | { refused: string } {
    const found = this.deps.sessions.session(input.target) ?? this.deps.sessions.sessionByShortId(input.target);

    // Nothing is said of a session the sender may not message, not even that it exists.
    if (found === null || !(this.#takesFrom(this.#project(found), input.project) || this.deps.startedWith(found.id, peer, input.from.session))) {
      return { refused: `This environment has no session ${input.target} that project ${input.project} may message.` };
    }

    const target = this.#messageable(found);

    if ('refused' in target) {
      return target;
    }

    if (target.state === 'starting') {
      return { refused: `${target.id} is still starting; send again once \`list\` shows it running.` };
    }

    const unready = this.deps.harnessRefusal(target.harness);

    if (unready !== null) {
      return { refused: unready };
    }

    const other = `${input.from.harness} session ${input.from.session} on ${machine}`;
    const label = `${input.from.harness} ${input.from.session} on ${machine}`;
    const sent = this.deps.message({ peer: { environment: peer, session: input.from.session, label } }, target.id, `${otherLine(input.from.harness, input.from.session, input.from.title, machine)}\n${redactCredentials(input.text)}`);

    if ('refused' in sent) {
      return sent;
    }

    this.deps.send({ type: 'session-messaged', sessionId: target.id, sent: false, other, title: input.from.title });
    return { outcome: sent.queued ? 'queued' : 'sent', session: target.id, harness: this.deps.harnessLabel(target.harness), title: this.#title(target) };
  }

  /**
   * A session work item of project `input.project` made for session `input.from` of the paired environment `peer` on `machine`, as its `session new`
   * makes one here: in a registered, Ready harness and an allowed folder, checked before anything is made. Its session gets the message under
   * the line that names the maker with its machine, its History names the maker, and the two sessions may message each other without an Allow.
   */
  peerNew(peer: string, machine: string, input: Omit<LinkSessionNewInput, 'token' | 'protocol'>): LinkSessionNewAnswer | { refused: string } {
    const offered = this.deps.harnessIds();

    if (!offered.includes(input.harness)) {
      return { refused: `This environment has no harness ${input.harness}; it offers ${offered.join(', ')}.` };
    }

    const unready = this.deps.harnessRefusal(input.harness);

    if (unready !== null) {
      return { refused: `${unready} This environment offers ${offered.join(', ')}.` };
    }

    const place = this.deps.remoteFolder(input.project, input.folder);

    if ('refused' in place) {
      return place;
    }

    const text = redactCredentials(input.text);
    const from = otherLine(input.from.harness, input.from.session, input.from.title, machine);
    const result = this.deps.send({
      type: 'new-session',
      remote: `${input.from.harness} session ${input.from.session} on ${machine} (${input.from.title})`,
      project: input.project,
      repoRoot: place.folder,
      harness: input.harness,
      ...(input.title === undefined ? {} : { title: redactCredentials(input.title) }),
      ...(input.model === undefined ? {} : { model: { id: input.model } }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.speed === undefined ? {} : { speed: input.speed }),
      prompt: text,
      attachPrompt: () => `${from}\n${text}`,
    });

    if (result.refused !== null || result.made === undefined) {
      return { refused: result.refused ?? 'The work item was not made.' };
    }

    const item = this.deps.work.workItem(result.made.workItemId)!;
    const title = shownTitle(item, this.deps.work.ticket(item.ticketId)!);
    const id = result.made.sessionId;

    if (id === undefined) {
      return { outcome: 'blocked', title, reason: item.error ?? 'No session started.' };
    }

    this.deps.addReplyGrant(id, peer, input.from.session);
    this.deps.send({ type: 'session-messaged', sessionId: id, sent: false, other: `${input.from.harness} session ${input.from.session} on ${machine}`, title: input.from.title });
    return { outcome: 'made', session: id, harness: this.deps.harnessLabel(input.harness), title };
  }

  /** The title of the session's work item, as the page shows it. */
  #title(session: Session): string {
    const item = this.deps.work.workItem(session.workItemId)!;

    return shownTitle(item, this.deps.work.ticket(item.ticketId)!);
  }

  /**
   * Stops the caller's child session, named by its ID or short ID, as the page's Stop does, ending its process even while it is idle, so nothing
   * of it holds its folder; a later message resumes it. A parent another session replaced may still stop its children. The result of a stopped
   * turn goes nowhere.
   */
  async stop(input: SessionCaller & SessionStop): Promise<{ outcome: 'stopped' | 'already ended' } | { refused: string }> {
    const refused = await this.#refused(input, 'stop');

    if (refused !== null) {
      return { refused };
    }

    const caller = this.deps.sessions.session(input.sessionId)!;
    const target = this.#child(caller, input.target);

    if (target === undefined) {
      return { refused: `${input.target} is not one of your child sessions; \`list\` names them.` };
    }

    if (target.state === 'ended') {
      return { outcome: 'already ended' };
    }

    const result = this.deps.send({ type: 'stop', workItemId: target.workItemId, sessionId: target.id });

    if (result.refused !== null) {
      return { refused: result.refused };
    }

    this.deps.stoppedByParent(target.id);
    this.deps.note(caller.id, `Stopped the ${this.deps.harnessLabel(target.harness)} session ${target.id}.`);

    return { outcome: 'stopped' };
  }

  /** The caller's child session with the ID or short ID. */
  #child(caller: Session, id: string): Session | undefined {
    return this.deps.sessions.sessionsFor(caller.workItemId).find((one) => one.parentId === caller.id && (one.id === id || one.shortId === id));
  }

  #line(session: Session, title: string, mark: string): string {
    return `${session.id} · ${this.deps.harnessLabel(session.harness)} · ${this.#state(session)} · ${title}${mark}`;
  }

  #state(session: Session): string {
    return waitsOnCard(session) ? 'asking the operator' : session.state;
  }

  /** The project of the session's work item. */
  #project(session: Session): string {
    return this.deps.work.ticket(this.deps.work.workItem(session.workItemId)!.ticketId)!.project;
  }

  /** The moment work with a paired environment must end: 9 s after the command arrived, and in time for the CLI that waits until `answerBy`. */
  #deadline(input: AnswerBy): number {
    return Math.min(this.deps.now() + PEER_COMMAND_MS, (input.answerBy ?? Infinity) - ANSWER_MARGIN_MS);
  }

  /** `list --environment <name>`: the sessions on the paired environment `name` names that the caller's project may message, as `<machine>:<id>` lines. */
  async #peerList(caller: SessionCaller & SessionList, name: string): Promise<{ lines: string[] } | { refused: string }> {
    const deadline = this.#deadline(caller);
    const refused = await this.#refused(caller, 'list', deadline);

    if (refused !== null) {
      return { refused };
    }

    const peer = this.deps.peers.named(name);

    if ('error' in peer) {
      return { refused: peer.error };
    }

    const listed = await this.deps.peers.sessionList(peer.environment, this.#project(this.deps.sessions.session(caller.sessionId)!), deadline);

    if ('error' in listed) {
      return { refused: `${peer.machine}'s sessions could not be listed: ${listed.error}` };
    }

    return { lines: listed.sessions.map((one) => `${peer.machine}:${one.id} · ${one.harness} · ${one.state} · ${one.title}`) };
  }

  /**
   * `send <name>:<id>`: the caller's message, redacted, to session `id` of the paired environment `name` names, sent once. It goes now when the
   * operator allowed the work item to message that environment or it replies to that session's own message to the caller, and is otherwise held
   * for the operator's Allow (`waiting`); History and a note record a sent one on the caller's work item, naming the session with its machine.
   */
  async #peerSend(input: SessionCaller & SessionSend, name: string, id: string): Promise<{ outcome: SendOutcome } | { refused: string }> {
    const deadline = this.#deadline(input);
    const refused = await this.#refused(input, 'send', deadline);

    if (refused !== null) {
      return { refused };
    }

    const caller = this.deps.sessions.session(input.sessionId)!;
    const closed = itemRefusal(this.deps.work.workItem(caller.workItemId)!);

    if (closed !== null) {
      return { refused: closed };
    }

    const peer = this.deps.peers.named(name);

    if ('error' in peer) {
      return { refused: peer.error };
    }

    const text = redactCredentials(input.text);

    if (text.length > MAX_MESSAGE_CHARS) {
      return { refused: `The message has ${text.length} characters; a message to another environment holds at most ${MAX_MESSAGE_CHARS}.` };
    }

    // The operator allowed this work item to message the environment, or the session there messaged the caller first.
    if (this.deps.approvals.granted(caller.workItemId, peer.environment, 'message') || this.deps.mayReply(caller.id, peer.environment, id)) {
      const sent = await this.#deliver(caller, peer, id, text, deadline);

      return 'notSent' in sent ? { refused: `The message was not sent: ${sent.notSent}` } : 'unknown' in sent ? { refused: `${sent.unknown}; the message may have arrived.` } : sent;
    }

    const held = this.deps.approvals.hold({ sessionId: caller.id, workItemId: caller.workItemId, environment: peer.environment, machine: peer.machine, kind: 'message', target: id, options: null, text, at: this.deps.now() });

    if (held === null) {
      return { refused: this.#alreadyHeld(caller.id, peer.machine) };
    }

    this.deps.changed();
    return { outcome: 'waiting' };
  }

  /**
   * Sends the message once to session `id` of the paired environment, and records it in the caller's History and conversation: its outcome, or
   * why it surely did not arrive (`notSent`), or that it may have (`unknown`).
   */
  async #deliver(caller: Session, peer: { environment: string; machine: string }, id: string, text: string, deadline: number): Promise<{ outcome: 'sent' | 'queued' } | { notSent: string } | { unknown: string }> {
    const title = this.#title(caller);
    const sent = await this.deps.peers.sessionMessage(peer.environment, { project: this.#project(caller), from: { session: caller.id, harness: this.deps.harnessLabel(caller.harness), title }, target: id, text }, deadline);

    if ('notSent' in sent || 'unknown' in sent) {
      return sent;
    }

    const other = `${sent.harness} session ${sent.session} on ${peer.machine}`;

    // `peerMessage` takes that session's reply by this record.
    this.deps.addReplyGrant(caller.id, peer.environment, sent.session, true);
    this.deps.send({ type: 'session-messaged', sessionId: caller.id, sent: true, other, title: sent.title });
    this.deps.note(caller.id, activityNote(`Sent a message to the ${other} · ${sent.title}`, text));
    return { outcome: sent.outcome };
  }

  /** Why the caller's request cannot be held: another of its requests already waits for the operator's Allow. */
  #alreadyHeld(sessionId: string, machine: string): string {
    const held = this.deps.approvals.forSession(sessionId);

    return `${held?.kind === 'new' ? 'A new work item' : 'A message'} to ${held?.machine ?? machine} already waits for the operator's Allow.`;
  }

  /**
   * `new --environment <name>`: a work item of the caller's project on the paired environment `name` names, with the caller's message, redacted,
   * sent once. It goes now when the operator allowed the work item to make work items there, and is otherwise held for the operator's Allow
   * (`waiting`). Its folder is a path there, which that environment checks.
   */
  async #peerNew(input: SessionCaller & NewItemStart, name: string): Promise<NewItemAnswer | { refused: string }> {
    const deadline = this.#deadline(input);
    const refused = await this.#refused(input, 'new', deadline);

    if (refused !== null) {
      return { refused };
    }

    const caller = this.deps.sessions.session(input.sessionId)!;
    const closed = itemRefusal(this.deps.work.workItem(caller.workItemId)!);

    if (closed !== null) {
      return { refused: closed };
    }

    const peer = this.deps.peers.named(name);

    if ('error' in peer) {
      return { refused: peer.error };
    }

    const text = redactCredentials(input.text);

    if (text.length > MAX_MESSAGE_CHARS) {
      return { refused: `The message has ${text.length} characters; a message to another environment holds at most ${MAX_MESSAGE_CHARS}.` };
    }

    const options: NewWorkOptions = {
      harness: input.harness ?? caller.harness,
      ...(input.title === undefined ? {} : { title: redactCredentials(input.title) }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.speed === undefined ? {} : { speed: input.speed }),
      ...(input.folder === undefined ? {} : { folder: input.folder }),
    };

    if (this.deps.approvals.granted(caller.workItemId, peer.environment, 'new')) {
      const made = await this.#deliverNew(caller, peer, options, text, deadline);

      return 'id' in made ? made : { refused: this.#newOutcome(made, peer.machine) };
    }

    const held = this.deps.approvals.hold({ sessionId: caller.id, workItemId: caller.workItemId, environment: peer.environment, machine: peer.machine, kind: 'new', target: null, options, text, at: this.deps.now() });

    if (held === null) {
      return { refused: this.#alreadyHeld(caller.id, peer.machine) };
    }

    this.deps.changed();
    return { outcome: 'waiting' };
  }

  /**
   * Asks the paired environment once for the caller's work item, and records what it made in the caller's History and conversation; the caller
   * and the made session may message each other from then on. Answers the made session as `<machine>:<id>`; `blocked` when the work item was
   * made but its session did not start, with why; `notSent` when surely nothing was made; `unknown` when something may have been.
   */
  async #deliverNew(caller: Session, peer: { environment: string; machine: string }, options: NewWorkOptions, text: string, deadline: number): Promise<{ id: string } | NewNotMade> {
    const made = await this.deps.peers.sessionNew(peer.environment, { project: this.#project(caller), from: { session: caller.id, harness: this.deps.harnessLabel(caller.harness), title: this.#title(caller) }, ...options, text }, deadline);

    if ('notSent' in made || 'unknown' in made) {
      return made;
    }

    if (made.outcome === 'blocked') {
      const blocked = `Made the work item "${made.title}" on ${peer.machine}, but its session did not start: ${made.reason}`;

      this.deps.note(caller.id, blocked);
      return { blocked };
    }

    const other = `${made.harness} session ${made.session} on ${peer.machine}`;

    this.deps.addReplyGrant(caller.id, peer.environment, made.session);
    this.deps.send({ type: 'session-messaged', sessionId: caller.id, sent: true, other, title: made.title });
    this.deps.note(caller.id, activityNote(`Started a ${other} in a new work item · ${made.title}`, text));
    return { id: `${peer.machine}:${made.session}` };
  }

  /** What a `new --environment` that made no session tells its caller. */
  #newOutcome(made: NewNotMade, machine: string): string {
    return 'blocked' in made ? made.blocked : 'notSent' in made ? `The work item was not made: ${made.notSent}` : `${made.unknown}; the work item may have been made, so check ${machine}'s work items on the page before you run it again.`;
  }

  /** Why a held message can no longer be answered: its session is gone or no longer its work item's current one, or the work item is done; else null. */
  #stale(approval: MessageApproval): string | null {
    const session = this.deps.sessions.session(approval.sessionId);
    const item = this.deps.work.workItem(approval.workItemId);

    if (session === null || item === null || this.deps.sessions.sessionsFor(approval.workItemId).at(-1)?.id !== session.id) {
      return t('session.approval.notCurrent.note');
    }

    return item.status === 'done' ? t('session.approval.itemDone.note') : null;
  }

  /** What the session's conversation asks the operator to decide: its held message, while it can be answered. */
  serverRequests(session: Session): ServerRequest[] {
    const held = this.deps.approvals.forSession(session.id);

    if (held === null || this.#stale(held) !== null) {
      return [];
    }

    const [first = '', ...rest] = held.text.split('\n');
    const shown = { id: held.id, machine: held.machine, summary: first, detail: rest.join('\n').trim() === '' ? null : held.text, since: held.at };

    return [held.kind === 'message' ? { kind: 'message-approval', target: held.target, ...shown } : { kind: 'new-approval', options: this.#optionsLine(held.options), ...shown }];
  }

  /** A held new work item's options as the card shows them: its harness, model, effort and speed, then its folder and title. */
  #optionsLine(options: NewWorkOptions): string {
    const model = [this.deps.harnessLabel(options.harness), options.model, options.effort, options.speed].filter((one) => one !== undefined).join(' · ');

    return [model, options.folder === undefined ? t('session.approval.firstRepository.label') : t('session.approval.inFolder.label', { folder: options.folder }), ...(options.title === undefined ? [] : [t('session.approval.titled.label', { title: options.title })])].join(', ');
  }

  /**
   * The operator's answer to session `sessionId`'s held message `approvalId`. The message is taken out, and for Allow the work item's grant written,
   * in one transaction before anything is sent, so a second answer finds nothing and the message goes once. Allow sends it after the answer; the
   * session then hears the outcome, as it hears a Deny, in a message from Volant Code. A held message whose session is no longer current, or whose
   * work item is done, is dropped with a note.
   */
  answerApproval(sessionId: string, approvalId: number, decision: 'allow' | 'deny'): { answered: true } | { refused: string } {
    const taken = this.deps.transaction(() => {
      const one = this.deps.approvals.consume(approvalId, sessionId);
      const stale = one === null ? null : this.#stale(one);

      // The grant is of the request's kind only: allowing a new work item lets the work item message no one there, and the reverse.
      if (one !== null && stale === null && decision === 'allow') {
        this.deps.approvals.grant(one.workItemId, one.environment, one.kind, this.deps.now());
      }

      return one === null ? null : { approval: one, stale };
    });

    if (taken === null) {
      return { refused: t('session.approval.answered.error') };
    }

    this.deps.changed();

    const { approval, stale } = taken;

    if (stale !== null) {
      this.deps.note(approval.sessionId, t('session.approval.dropped.note', { request: this.#heldName(approval), why: stale }));
      return { refused: t(approval.kind === 'new' ? 'session.approval.requestDropped.error' : 'session.approval.messageDropped.error', { why: stale }) };
    }

    if (approval.kind === 'new') {
      return this.#answerNew(approval, decision);
    }

    const named = `${approval.machine}:${approval.target}`;

    if (decision === 'deny') {
      this.#tell(approval, `The operator did not allow your message to ${named}.`);
      return { answered: true };
    }

    this.deps.background(async () => {
      const caller = this.deps.sessions.session(approval.sessionId);
      const sent = caller === null ? { notSent: 'its session is gone.' } : await this.#deliver(caller, approval, approval.target, approval.text, this.deps.now() + PEER_COMMAND_MS);

      this.#tell(
        approval,
        'notSent' in sent
          ? `The operator allowed your message to ${named}, but it was not sent: ${sent.notSent}`
          : 'unknown' in sent
            ? `The operator allowed your message to ${named}; ${sent.unknown}, so it may have arrived.`
            : `Your message to ${named} was ${sent.outcome === 'queued' ? 'sent; it waits for that session\'s turn' : 'sent'}.`,
      );
    });
    return { answered: true };
  }

  /** Drops each held message that can no longer be answered, with a note on its session, as after a newer session or Mark done. */
  sweep(): void {
    for (const held of this.deps.approvals.all()) {
      const stale = this.#stale(held);

      if (stale !== null && this.deps.approvals.consume(held.id, held.sessionId) !== null) {
        this.deps.note(held.sessionId, t('session.approval.dropped.note', { request: this.#heldName(held), why: stale }));
        this.deps.changed();
      }
    }
  }

  /** A held request as a note names it: the message to `<machine>:<id>`, or the new work item on `<machine>`. */
  #heldName(held: MessageApproval): string {
    return held.kind === 'message' ? t('session.approval.message.label', { machine: held.machine, session: held.target }) : t('session.approval.workItem.label', { machine: held.machine });
  }

  /** The operator's answer to a held new work item, taken out already: Deny tells the session; Allow asks for the work item and tells it what came of it. */
  #answerNew(approval: MessageApproval & { kind: 'new' }, decision: 'allow' | 'deny'): { answered: true } {
    if (decision === 'deny') {
      this.#tell(approval, `The operator did not allow your new work item on ${approval.machine}.`);
      return { answered: true };
    }

    this.deps.background(async () => {
      const caller = this.deps.sessions.session(approval.sessionId);
      const made = caller === null ? { notSent: 'its session is gone.' } : await this.#deliverNew(caller, approval, approval.options, approval.text, this.deps.now() + PEER_COMMAND_MS);

      this.#tell(approval, 'id' in made ? `Your work item on ${approval.machine} started; its session is ${made.id}.` : this.#newOutcome(made, approval.machine));
    });
    return { answered: true };
  }

  /** Tells the held message's session `text` in a message from Volant Code, which resumes a session the idle release ended; a note when it cannot. */
  #tell(approval: MessageApproval, text: string): void {
    const sent = this.deps.message({ server: true }, approval.sessionId, `${VOLANT_LINE}\n${text}`);

    if ('refused' in sent) {
      this.deps.note(approval.sessionId, t('session.notToldSession.error', { note: text, why: sent.refused }));
    }
  }

  /**
   * Why `caller` may not run `verb`: an unknown session, its credential, or its place among its work item's sessions (`callerRefusal`). The
   * harness's check waits at most `COMMAND_CHECK_MS`, and never past `deadline`.
   */
  async #refused(caller: SessionCaller, verb: SessionVerb, deadline = Infinity): Promise<string | null> {
    const session = this.deps.sessions.session(caller.sessionId);

    if (session === null) {
      return `Volant Code has no session ${caller.sessionId}. Use the session ID in your instructions.`;
    }

    const refused = await callerRefused(this.deps, COMMAND_WORDS, caller.sessionId, caller.credential, caller.environment, Math.min(this.deps.now() + COMMAND_CHECK_MS, deadline));

    return refused ?? callerRefusal(session, this.deps.sessions.sessionsFor(session.workItemId), verb);
  }
}

/** A command's answer: its result, or 409 with why not. */
function replyOf<O>(outcome: O | { refused: string }): RouteReply<O> {
  return typeof outcome === 'object' && outcome !== null && 'refused' in outcome ? { status: 409, body: { error: outcome.refused } } : { status: 200, body: outcome };
}

/** The session commands' control routes, each tracked as activity, so a restart onto a new build waits for it. */
export function sessionCommandRoutes(commands: Pick<SessionCommands, 'list' | 'start' | 'newItem' | 'send' | 'stop'>, activity: Pick<Activity, 'run'>): RouteHandler[] {
  return [
    handleRoute(SESSION_STOP, async (input) => replyOf(await activity.run(COMMANDING, () => commands.stop(input)))),
    handleRoute(SESSION_SEND, async (input) => replyOf(await activity.run(COMMANDING, () => commands.send(input)))),
    handleRoute(SESSION_LIST, async (caller) => replyOf(await activity.run(COMMANDING, () => commands.list(caller)))),
    handleRoute(CHILD_START, async (input) => replyOf(await activity.run(COMMANDING, () => commands.start(input)))),
    handleRoute(NEW_ITEM_START, async (input) => replyOf(await activity.run(COMMANDING, () => commands.newItem(input)))),
    handleRoute(NEW_ITEM_ELSEWHERE, async (input) => replyOf(input.targetEnvironment === undefined ? { refused: 'Name the paired environment with --environment.' } : await activity.run(COMMANDING, () => commands.newItem(input)))),
  ];
}

/**
 * The `message-approval-answer` route, for the page's current session: a repeat of an `opId` from the same sign-in gets the first answer, so an
 * answer is never applied twice; another operation's answer finds the message already taken.
 */
export function messageApprovalRoutes(commands: Pick<SessionCommands, 'answerApproval'>, ports: RepeatPorts): RouteHandler[] {
  const repeats = new Repeats<{ answered: true }>('message-approval-answer', ports);

  return [
    handleSessionRoute(MESSAGE_APPROVAL_ANSWER, (input, scope) =>
      repeats.run(scope.key, input.opId, [input.sessionId, input.approvalId, input.decision], () => {
        const moved = scope.recheck();

        return Promise.resolve(moved ?? replyOf(commands.answerApproval(scope.sessionId, input.approvalId, input.decision)));
      }),
    ),
  ];
}
