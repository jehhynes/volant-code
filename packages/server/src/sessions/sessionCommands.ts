import type { Session } from '@volant/domain/model';
import { shownTitle } from '@volant/domain/model';
import { waitsOnCard } from '@volant/domain/list/group';
import { callerRefusal, itemRefusal } from '@volant/domain/transitions/sessionCommands';
import { redactCredentials } from '@volant/domain/reports/credential';
import { otherLine, parentLine } from '@volant/domain/conversation/sender';
import type { SessionVerb } from '@volant/domain/transitions/sessionCommands';
import { CHILD_START, SESSION_LIST, SESSION_SEND, SESSION_STOP } from '@volant/shared/routes/controlRoutes';
import type { AnswerBy, ChildStart, SendOutcome, SessionCaller, SessionList, SessionSend, SessionStop } from '@volant/shared/routes/controlRoutes';
import type { LinkSessionLine, LinkSessionMessageAnswer, LinkSessionMessageInput } from '@volant/shared/routes/linkRoutes';
import type { MessageSender } from '@volant/domain/conversation/conversation';
import { TURN_IN_PROGRESS } from '@volant/domain/transitions/starts';
import { MAX_MESSAGE_CHARS } from '@volant/shared/routes/route';
import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Activity } from '../activity.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import { callerRefused, COMMAND_WORDS } from './callerCheck.js';
import type { CallerCheckDeps } from './callerCheck.js';
import type { LinkSender } from '../link/linkSender.js';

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
  peers: Pick<LinkSender, 'named' | 'sessionList' | 'sessionMessage'>;
  /** Whether session `sessionId` received a message from session `peerSession` of the paired environment `environment` (`ConversationQueries.mayReply`). */
  mayReply(sessionId: string, environment: string, peerSession: string): boolean;
}

/** A note's first line of a message, cut to about 80 characters. */
function gist(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();

  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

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
    this.deps.note(caller.id, `Started a ${label} session, ${id}: ${gist(text)}`);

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
      this.deps.note(caller.id, `Sent a message to the ${name(target)}: ${gist(text)}`);
    } else {
      this.deps.send({ type: 'session-messaged', sessionId: caller.id, sent: true, other: name(target), title: this.#title(target) });
      this.deps.send({ type: 'session-messaged', sessionId: target.id, sent: false, other: name(caller), title: this.#title(caller) });
      this.deps.note(caller.id, `Sent a message to the ${name(target)} · ${this.#title(target)}: ${gist(text)}`);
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

  /**
   * The sessions of project `project` a paired environment's session may message, as `list` reads them: each work item's current session that is
   * not done and started; never a child.
   */
  peerList(project: string): { sessions: LinkSessionLine[] } {
    const { sessions, work } = this.deps;
    const listed = work
      .workItems(Number.MAX_SAFE_INTEGER)
      .filter((item) => item.status !== 'done' && work.ticket(item.ticketId)?.project === project)
      .flatMap((item) => {
        const session = sessions.sessionsFor(item.id).at(-1);

        return session === undefined || session.shortId === null ? [] : [{ id: session.id, harness: this.deps.harnessLabel(session.harness), state: this.#state(session), title: shownTitle(item, work.ticket(item.ticketId)!) }];
      });

    return { sessions: listed };
  }

  /**
   * A message from session `input.from` of the paired environment `peer` on `machine` to session `input.target` here, which must be in project
   * `input.project` and take a message from another work item's session. It goes on the message path under the line that names the sender with its
   * machine, and the receiving work item's History records it.
   */
  peerMessage(peer: string, machine: string, input: Omit<LinkSessionMessageInput, 'token' | 'protocol'>): LinkSessionMessageAnswer | { refused: string } {
    const found = this.deps.sessions.session(input.target) ?? this.deps.sessions.sessionByShortId(input.target);

    // Nothing is said of a session outside the sender's project, not even that it exists.
    if (found === null || this.deps.work.ticket(this.deps.work.workItem(found.workItemId)!.ticketId)?.project !== input.project) {
      return { refused: `This environment has no session ${input.target} in project ${input.project}.` };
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

  /** The title of the session's work item, as the page shows it. */
  #title(session: Session): string {
    const item = this.deps.work.workItem(session.workItemId)!;

    return shownTitle(item, this.deps.work.ticket(item.ticketId)!);
  }

  /**
   * Stops the turn of the caller's child session, named by its ID or short ID, as the page's Stop does; the child can take a later message. A
   * parent another session replaced may still stop its children. The result of the stopped turn goes nowhere.
   */
  async stop(input: SessionCaller & SessionStop): Promise<{ outcome: 'stopped' | 'not in a turn' } | { refused: string }> {
    const refused = await this.#refused(input, 'stop');

    if (refused !== null) {
      return { refused };
    }

    const caller = this.deps.sessions.session(input.sessionId)!;
    const target = this.#child(caller, input.target);

    if (target === undefined) {
      return { refused: `${input.target} is not one of your child sessions; \`list\` names them.` };
    }

    if (!TURN_IN_PROGRESS.includes(target.state)) {
      return { outcome: 'not in a turn' };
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

  /** `list --environment <name>`: the caller's project's sessions on the paired environment `name` names, as `<machine>:<id>` lines. */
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
   * `send <name>:<id>`: the caller's message, redacted, to session `id` of the paired environment `name` names, sent once. It goes now only as a
   * reply to that session's own message to the caller; History and a note record it on the caller's work item, naming the session with its machine.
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

    if (!this.deps.mayReply(caller.id, peer.environment, id)) {
      return { refused: `${peer.machine}:${id} has not messaged this session, and a first message to a session on another environment needs the operator's Allow, which this build cannot ask for yet.` };
    }

    const title = this.#title(caller);
    const sent = await this.deps.peers.sessionMessage(peer.environment, { project: this.#project(caller), from: { session: caller.id, harness: this.deps.harnessLabel(caller.harness), title }, target: id, text }, deadline);

    if ('notSent' in sent) {
      return { refused: `The message was not sent: ${sent.notSent}` };
    }

    if ('unknown' in sent) {
      return { refused: `${sent.unknown}; the message may have arrived.` };
    }

    const other = `${sent.harness} session ${sent.session} on ${peer.machine}`;

    this.deps.send({ type: 'session-messaged', sessionId: caller.id, sent: true, other, title: sent.title });
    this.deps.note(caller.id, `Sent a message to the ${other} · ${sent.title}: ${gist(text)}`);
    return { outcome: sent.outcome };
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
export function sessionCommandRoutes(commands: Pick<SessionCommands, 'list' | 'start' | 'send' | 'stop'>, activity: Pick<Activity, 'run'>): RouteHandler[] {
  return [
    handleRoute(SESSION_STOP, async (input) => replyOf(await activity.run(COMMANDING, () => commands.stop(input)))),
    handleRoute(SESSION_SEND, async (input) => replyOf(await activity.run(COMMANDING, () => commands.send(input)))),
    handleRoute(SESSION_LIST, async (caller) => replyOf(await activity.run(COMMANDING, () => commands.list(caller)))),
    handleRoute(CHILD_START, async (input) => replyOf(await activity.run(COMMANDING, () => commands.start(input)))),
  ];
}
