import { t } from '@volant/shared/language/serverTexts';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlainKey } from '@volant/shared/language/texts';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import { fromAnotherSession } from '@volant/domain/conversation/conversation';
import type {
  ConversationAdapter,
  ConversationPorts,
  ConversationSink,
  DeliveryOutcome,
  ModelSwitching,
  PermissionRequests,
  ResolveGuard,
  SendGuard,
  TerminalPrompts,
  RecordCall,
  RecordItem,
} from '@volant/domain/contract/conversation';
import { runningLabel } from '@volant/domain/conversation/tools';
import type { Session } from '@volant/domain/model';
import type { HarnessModels } from '@volant/shared/models';
import { answerRefusal } from '@volant/domain/conversation/permissions';
import { variantOf, ANTIGRAVITY_ID, splitVariant } from '../models.js';
import { agyOf } from '../view.js';
import { agyMode, sharedMode } from '../settings.js';
import { PERMISSION_MODES } from '@volant/domain/harnesses/harness';
import { auditShape } from '@volant/core/shapes';
import { transcriptGone } from '@volant/core/transcript/gone';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { TranscriptCursor } from '@volant/core/transcript/jsonlFile';
import { screenLines } from '@volant/core/terminal/screenLines';
import type { InterruptIo } from '@volant/core/terminal/escape';
import { AgyInput, interruptAgy, pasteText } from '../terminal/input.js';
import { TerminalModel } from '../terminal/model.js';
import { switchVariant } from '../terminal/switch.js';
import { promptKeys, readPrompt, screenPrompt } from '../terminal/prompt.js';
import { AgyPermissions } from '../terminal/permissions.js';
import { addStep, readSteps, STEP_IGNORED, STEP_READ, stepCalls, stepId, stepItem, userText } from '../transcript/steps.js';
import type { Step, TranscriptSigns, TranscriptSteps } from '../transcript/steps.js';
import type { AgyObserver } from '../sessions/observer.js';

/** The folder that holds every conversation's own. */
const brainFolder = (home: string): string => join(home, '.gemini', 'antigravity-cli', 'brain');

/** The transcript of a conversation in `agy`'s data folder, where its hooks' `transcriptPath` points (AG11). */
export function transcriptPath(home: string, conversation: string): string {
  return join(brainFolder(home), conversation, '.system_generated', 'logs', 'transcript_full.jsonl');
}

const structured = (session: Session) => agyOf(session, ANTIGRAVITY_ID)?.structured === true;
/** Text with its spacing taken out, as a pasted message's step keeps its words but may wrap them. */
const flat = (text: string) => text.replace(/\s+/g, '');

/** What the adapter gets beside the server's conversation ports. */
export interface AgyConversationDeps {
  observer: AgyObserver;
  /** The operator's home, whose `.gemini` holds the transcripts. */
  home: string;
  /** The harness's latest model list, which reverse-maps the model `agy` reports. */
  models(): HarnessModels | null;
  /** Hears each session's state as its hooks and screen give it, between roster reads. */
  observed(sessions: Session[]): Promise<void>;
  /** The folder that holds the text of each message from another session, which the session is told to read. */
  messages: string;
}

/**
 * The one line typed for a message from another session, naming the file that holds its text: typed text loses characters `agy` reads as
 * keys, such as an em dash, so only an ASCII line is typed.
 */
export function pointerLine(path: string): string {
  return `Read the file ${path}: it holds a message to you from another Volant Code session. Act on it as you would on this message.`;
}

/** The name of a session's model in the latest list, which `agy usage` names its groups' models by; null when the list does not have it. */
export function modelLabel(models: HarnessModels | null, model: string | null | undefined): string | null {
  return models?.models.find((one) => one.id === model)?.label ?? null;
}

/** One session's transcript as read so far, and what was passed on of it. */
interface Read extends TranscriptSteps {
  conversation: string;
  file: TranscriptFile;
  cursor: TranscriptCursor;
  /** How many of the steps, from the first, the sink has; 0 passes them all again. */
  published: number;
  noted: Set<keyof TranscriptSigns>;
}

/** A message sent, whose transcript step confirms it by its words. */
interface Typed {
  id: string;
  text: string;
  at: number;
}

/** The keys of the notes the reader leaves once per session for what this version cannot read whole; each keeps the Console as the way to see it. */
const NOTES: Record<keyof TranscriptSigns, PlainKey> = {
  unrecognized: 'antigravity.transcript.unrecognized.note',
  split: 'antigravity.transcript.split.note',
};

/**
 * Antigravity's conversation adapter: replies and messages from the conversation's transcript, guarded typing and one-Esc interrupts through the
 * holder, and the model `agy` reports. Its permission prompts are permission cards, and its question menus prompt cards answered by digit keys.
 */
export class AgyConversationAdapter implements ConversationAdapter {
  readonly #reads = new Map<string, Read>();
  readonly #inputs = new Map<string, AgyInput>();
  readonly #sinks = new Map<string, ConversationSink>();
  /** Each session's typed message waiting for its step, so the step confirms it by its ID. */
  readonly #typed = new Map<string, Typed[]>();
  /** Each session's running calls as last shown, so a change tells the page. */
  readonly #shown = new Map<string, string | null>();

  /**
   * A structured session switches its model and effort with ACP; a terminal one by typing `/model <variant>` in its Console (`switchVariant`),
   * which also saves `agy`'s default model, as typed there (operator decision 2026-12-18). Either way the variant names both. A change made in the
   * Console still reaches the session from its hooks.
   */
  readonly models: ModelSwitching = {
    switches: (session) => (session.nativeSessionId === null ? { readOnly: t('antigravity.notReported.note') } : { model: true, effort: true, speed: false }),
    running: (session) => {
      if (structured(session)) {
        const variant = this.deps.observer.acp(session.launchId)?.variant;
        return variant ? { ...splitVariant(variant), speed: null } : null;
      }
      return this.#model.running(session);
    },
    switch: async (session, to, guard) => {
      const current = this.models.running(session);
      const model = to.model?.id ?? current?.model ?? session.launched;
      if (!model) throw new Error(t('harness.chooseModel.error'));
      const effort = to.effort === undefined ? (current?.effort ?? session.effort ?? null) : to.effort;
      const variant = variantOf(model, effort);

      if (!structured(session)) {
        const why = await switchVariant(variant, this.#keys(session, guard));

        if (why !== null) throw new Error(why);
        this.#model.switched(session, model, effort);
        this.ports.modelSwitched(session.id, session.launchId ?? null, to, variant);
        return;
      }

      await this.#reserved(guard, async () => {
        await this.#pipe(session).model(variant);
        this.ports.modelSwitched(session.id, session.launchId ?? null, to, variant);
      });
    },
  };

  /**
   * A structured session's modes, which `agy acp` switches in place, apart from Bypass permissions: its flag holds for the whole process, and ACP
   * offers no mode or config option for it (only `default`, `accept-edits`, `auto` and `plan`, agy 1.6.0), so a session enters or leaves it by
   * restarting on the same conversation.
   */
  readonly permissionsConfig: NonNullable<ConversationAdapter['permissionsConfig']> = {
    modes: (session) => {
      const offered = this.deps.observer.acp(session.launchId)?.modes;
      if (!offered) return null;
      return PERMISSION_MODES.filter((mode) => offered.includes(agyMode(mode)));
    },
    current: (session) => {
      const native = this.deps.observer.acp(session.launchId)?.permissionMode;
      return native == null ? null : session.permissionMode === 'bypassPermissions' ? 'bypassPermissions' : sharedMode(native);
    },
    restarts: (session, mode) => (mode === 'bypassPermissions') !== (session.permissionMode === 'bypassPermissions'),
    switch: async (session, mode) => {
      if (this.permissionsConfig.restarts!(session, mode)) throw new Error(t('antigravity.bypassRestarts.note'));
      await this.#pipe(session).setPermissionMode(agyMode(mode));
    },
  };

  #pipe(session: Session) {
    const pipe = this.deps.observer.acp(session.launchId);
    if (!pipe || pipe.conversation !== session.nativeSessionId) throw new Error(t('antigravity.reconnecting.error'));
    return pipe;
  }

  async #reserved(guard: ResolveGuard, run: () => Promise<void>) {
    const lane = await guard.reserve();
    if ('refused' in lane) throw new Error(lane.refused);
    try {
      const reason = guard.check();
      if (reason !== null || !lane.current()) throw new Error(reason ?? t('harness.sessionChanged.error'));
      await run();
    } finally {
      lane.release();
    }
  }

  requests(session: Session) {
    return structured(session) ? (this.deps.observer.acp(session.launchId)?.questions() ?? []) : [];
  }

  async answer(session: Session, id: string, answer: unknown) {
    await this.#pipe(session).answer(id, answer);
    this.ports.viewChanged();
  }

  readonly #permissions: AgyPermissions;
  readonly #model: TerminalModel;

  readonly permissions: PermissionRequests = {
    open: (session) => (structured(session) ? (this.deps.observer.acp(session.launchId)?.cards() ?? []) : this.#permissions.cards(session)),
    blocker: (session) => {
      const card = this.permissions.open(session)[0];
      return card ? { requestId: card.id } : null;
    },
    answer: async (session, id, answer, from, guard) => {
      if (!structured(session)) return this.#permissions.answer(session, id, answer, from, guard);
      const card = this.permissions.open(session).find((one) => one.id === id);
      const refused = guard.check() ?? answerRefusal(card, answer);
      if (refused !== null) throw new Error(refused);
      const kind = card!.decisions.find((one) => one.id === answer.decision)!.kind;
      await this.#pipe(session).answer(id, answer.decision);
      this.ports.permissionEnded(session.id, card!, { how: 'answered', kind, from });
      this.ports.viewChanged();
    },
  };

  /** Question menus read from the screen; a permission prompt shows there too, but only its card answers it. */
  readonly prompts: TerminalPrompts = {
    read: async (session) => {
      const snapshot = await this.ports.screen(session.id, 0).catch(() => null);

      if (snapshot === null) return null;

      const rows = (await screenLines(snapshot)).drawn;
      const prompt = readPrompt(rows);

      return { prompt: prompt === null ? null : screenPrompt(prompt), rows: [...rows], rev: snapshot.rev, keyAt: snapshot.keyAt };
    },
    keys: promptKeys,
    same: (one, other) => one.id === other.id,
    isPermission: (_session, prompt) => readPrompt(prompt.lines)?.kind !== 'question',
  };

  constructor(
    private readonly ports: ConversationPorts,
    private readonly deps: AgyConversationDeps,
  ) {
    this.deps.observer.requestsChanged = () => this.ports.viewChanged();
    this.#model = new TerminalModel(this.ports, this.deps);
    this.#permissions = new AgyPermissions({
      screen: (sessionId) => this.ports.screen(sessionId, 0),
      write: (sessionId, data, rev) => this.ports.input.write(sessionId, data, rev),
      hooks: (launchId) => this.deps.observer.hooks(launchId),
      now: () => this.ports.now(),
      ended: (sessionId, request, end) => this.ports.permissionEnded(sessionId, request, end),
      changed: () => this.ports.viewChanged(),
    });
  }

  async poll(sessions: Session[]): Promise<void> {
    await this.deps.observed(sessions);
    // Fresh from the store, which takes the states the observer sends.
    await this.#permissions.refresh(sessions.filter((one) => !structured(one)).map((session) => this.ports.store.sessions.session(session.id) ?? session));

    for (const session of sessions) {
      this.#read(session);

      const activity = session.state === 'running' ? this.activity(session) : null;

      if ((this.#shown.get(session.id) ?? null) !== activity) {
        this.#shown.set(session.id, activity);
        this.ports.viewChanged(session.id);
      }

      if (!structured(session)) await this.#model.read(session);
    }
  }

  /** The tool calls the session runs now: a structured session's from ACP, a terminal one's from its hooks. */
  activity(session: Session): string | null {
    if (session.launchId == null) return null;

    return runningLabel(structured(session) ? (this.deps.observer.acp(session.launchId)?.running() ?? []) : this.deps.observer.running(session.launchId));
  }

  /** The session's tool calls, read from its transcript; null once the transcript is gone. */
  async toolCalls(session: Session): Promise<RecordCall[] | null> {
    const steps = await this.#steps(session);

    return steps === null ? null : stepCalls(session.nativeSessionId!, steps);
  }

  /** The session's messages and replies, read from its transcript; null once the transcript is gone. */
  async record(session: Session): Promise<RecordItem[] | null> {
    return (
      (await this.#steps(session))?.flatMap((step): RecordItem[] => {
        const item = stepItem(step);
        const own = { nativeId: stepId(session.nativeSessionId!, step.index), at: step.at };

        return item?.kind === 'message' ? [{ type: 'message', ...own, text: item.text }] : item?.kind === 'reply' ? [{ type: 'reply', ...own, text: item.text, aside: item.aside }] : [];
      }) ?? null
    );
  }

  gone(session: Session): boolean {
    const path = this.#path(session);

    return path !== null && transcriptGone(path, brainFolder(this.deps.home));
  }

  /**
   * Every step of the session's transcript, by reading what was added when the adapter follows it; null once the transcript is gone, and throws
   * when it cannot be read now, so steps read before never stand for the whole. The next `#read` passes on what this one added.
   */
  async #steps(session: Session): Promise<Step[] | null> {
    const path = this.#path(session);

    if (path === null || session.nativeSessionId === null) return null;

    const kept = this.#reads.get(session.id);

    if (kept !== undefined && kept.file.path === path && kept.conversation === session.nativeSessionId) {
      try {
        await kept.file.read(kept.cursor, { strict: true });
        // A strict read passes over a missing file.
        if (existsSync(path)) return kept.steps;
      } catch (error) {
        throw new Error(t('antigravity.transcript.unread.error', { why: (error as Error).message }));
      }
    }

    const read = readSteps(path);

    if ('error' in read) {
      if (this.gone(session)) return null;
      throw new Error(read.error);
    }

    return read.steps;
  }

  readEnded(session: Session): void {
    this.#read(session);
  }

  readNow(session: Session): void {
    this.#read(session);
  }

  #sink(session: Session): ConversationSink {
    let sink = this.#sinks.get(session.id);

    if (sink === undefined) {
      sink = this.ports.sink(session);
      this.#sinks.set(session.id, sink);
    }

    return sink;
  }

  /** The session's transcript: where its hooks point, else where `agy` keeps the conversation's. */
  #path(session: Session): string | null {
    const hooked = session.launchId == null ? null : this.deps.observer.hooks(session.launchId).transcript;

    return hooked ?? (session.nativeSessionId === null ? null : transcriptPath(this.deps.home, session.nativeSessionId));
  }

  /**
   * Reads what was added to the session's transcript, and passes its new steps to the sink; all of them again after a step written again or
   * late, so each reply follows its message. A missing file is nothing yet.
   */
  #read(session: Session): Read | null {
    const path = this.#path(session);
    const last = this.#reads.get(session.id) ?? null;

    if (path === null || session.nativeSessionId === null) return null;

    let read = last;

    if (read === null || read.file.path !== path || read.conversation !== session.nativeSessionId) {
      if (!existsSync(path)) return last;
      read = this.#open(session.nativeSessionId, path, last?.noted ?? new Set());
      this.#reads.set(session.id, read);
    }

    while (read.file.readBatch(read.cursor));
    this.#publish(session, read);

    return read;
  }

  #open(conversation: string, path: string, noted: Read['noted']): Read {
    const file = new TranscriptFile(path);
    const read: Read = {
      conversation,
      file,
      cursor: file.cursor({ at: 0 }, (lines, restarted) => {
        if (restarted) Object.assign(read, { steps: [], signs: { unrecognized: 0, split: false }, published: 0 });
        for (const line of lines) if (!addStep(read, line.json)) read.published = 0;
      }),
      steps: [],
      signs: { unrecognized: 0, split: false },
      published: 0,
      noted,
    };

    return read;
  }

  #publish(session: Session, read: Read): void {
    const sink = this.#sink(session);
    const conversation = session.nativeSessionId!;
    const typed = this.#typed.get(session.id) ?? [];
    // Retention deletes the oldest entries, so only a read from the first step meets them.
    const pruned = read.published > 0 ? 0 : this.ports.store.conversations.prunedEntries(session.id, read.steps.map((step) => stepId(conversation, step.index)));

    for (let nth = read.published; nth < read.steps.length; nth++) {
      const step = read.steps[nth]!;
      const item = stepItem(step);

      auditShape(this.ports.log, ANTIGRAVITY_ID, step.type, STEP_READ, STEP_IGNORED);

      if (nth < pruned && item?.kind !== 'message') continue;
      if (item?.kind === 'message') {
        const match = typed.findIndex((one) => flat(one.text) === flat(item.text) && step.at >= Math.floor(one.at / 1000) * 1000);
        const clientId = typed[match]?.id ?? null;

        // Retention deleted it, so it is not new; one the server sent is still confirmed by its step.
        if (nth < pruned && clientId === null) continue;
        sink.message(stepId(conversation, step.index), item.text, step.at, clientId);
        // Matched until the sink took it, so a step read again after a failed write still confirms it.
        if (match !== -1) typed.splice(match, 1);
      } else if (item?.kind === 'reply') {
        sink.reply(stepId(conversation, step.index), item.text, step.at, item.aside);
        // Each note is written once, however often the transcript is read.
        if (item.cut === true) sink.note(t('antigravity.cut.note'), null, `${session.id}-${stepId(conversation, step.index)}-cut`);
      } else if (item?.kind === 'note') {
        sink.note(item.text, null, `${session.id}-${stepId(conversation, step.index)}`);
      } else if (item?.kind === 'compaction') {
        const next = read.steps.slice(nth + 1).find((one) => ['message', 'reply'].includes(stepItem(one)?.kind ?? ''));

        // One with a later entry already stored was read before Volant Code noted compactions; its note would follow that entry.
        if (next !== undefined && this.ports.store.conversations.hasTranscriptEntry(session.id, stepId(conversation, next.index))) continue;

        const before = read.steps[nth - 1];
        const typed = before === undefined ? null : stepItem(before);

        sink.note(t(typed?.kind === 'message' && /^\/compact\b/.test(typed.text) ? 'antigravity.compactedAsked.note' : 'antigravity.compacted.note'), null, `${session.id}-${stepId(conversation, step.index)}`);
      }
    }

    // Set once the sink took them all, so steps it failed on are passed again.
    read.published = read.steps.length;

    for (const sign of ['unrecognized', 'split'] as const) {
      if (read.signs[sign] !== false && read.signs[sign] !== 0 && !read.noted.has(sign)) {
        read.noted.add(sign);
        sink.note(t(NOTES[sign]));
        this.ports.log(`session ${session.id}: ${t(NOTES[sign])}`, 'warn');
      }
    }
  }

  /** Whether the session's transcript has a message with these words written at or after `since`. */
  #confirmed(session: Session, text: string, since: number): boolean {
    const fresh = this.ports.store.sessions.session(session.id) ?? session;
    const read = this.#read(fresh);
    const from = Math.floor(since / 1000) * 1000;

    return read !== null && read.steps.some((step) => step.type === 'USER_INPUT' && step.at >= from && flat(userText(step.content)) === flat(text));
  }

  #input(session: Session): AgyInput {
    let input = this.#inputs.get(session.id);

    if (input === undefined) {
      input = new AgyInput(session.id, {
        snapshot: () => this.ports.screen(session.id, 0),
        write: (data, ifRev) => this.ports.input.write(session.id, data, ifRev),
        confirmed: (text, since) => this.#confirmed(session, text, since),
        now: () => this.ports.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log: (line, level) => this.ports.log(line, level),
      });
      this.#inputs.set(session.id, input);
    }

    return input;
  }

  /** What is typed for the message: its text, or for a message from another session the line naming the file that holds it. */
  #typedText(message: Pick<ConversationMessage, 'id' | 'fromSession' | 'sender'>, text: string): string {
    return !fromAnotherSession(message) ? text : pointerLine(join(this.deps.messages, `${message.id}.md`).replaceAll('\\', '/'));
  }

  send(session: Session, message: ConversationMessage, full: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    const typed = this.#typed.get(session.id) ?? [];
    this.#typed.set(session.id, typed);
    if (structured(session)) this.#sendStructured(session, message, full, typed, done, guard);
    else this.#sendTyped(session, message, full, typed, done, guard);
  }

  #sendStructured(session: Session, message: ConversationMessage, full: string, typed: Typed[], done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    let outcome: DeliveryOutcome = { delivery: 'sent' };
    let writing = false;
    void this.#reserved(guard, async () => {
      const hold = guard.blocked?.();
      if (hold) {
        outcome = { delivery: 'held', hold };
        return;
      }
      const pipe = this.#pipe(session);
      if (pipe.questions().length || pipe.cards().length || (guard.fromSession && pipe.marker()?.observed?.state === 'running')) {
        outcome = { delivery: 'held', hold: { on: 'session', reason: t('antigravity.busy.status') } };
        return;
      }
      const at = this.ports.now();
      guard.pasting?.(at);
      typed.push({ id: message.id, text: full, at });
      writing = true;
      await pipe.prompt(full);
    }).then(
      () => done(outcome),
      (error: Error) => done({ delivery: writing ? 'uncertain' : 'not-sent', error: error.message }),
    );
  }

  #sendTyped(session: Session, message: ConversationMessage, full: string, typed: Typed[], done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    const text = this.#typedText(message, full);

    if (text !== full) {
      try {
        mkdirSync(this.deps.messages, { recursive: true });
        writeFileSync(join(this.deps.messages, `${message.id}.md`), full);
      } catch (error) {
        done({ delivery: 'not-sent', error: t('antigravity.messageNotWritten.error', { why: String(error) }) });
        return;
      }
    }

    void this.#input(session).send(
      text,
      (outcome) => {
        const at = typed.findIndex((one) => one.id === message.id);

        // A message that did not go is matched to no step.
        if (at !== -1 && outcome.delivery !== 'sent' && outcome.delivery !== 'uncertain') typed.splice(at, 1);
        if (outcome.delivery === 'sent') this.#read(this.ports.store.sessions.session(session.id) ?? session);
        done(outcome);
      },
      {
        ...guard,
        pasting: (at) => {
          typed.push({ id: message.id, text: pasteText(text), at });
          guard.pasting?.(at);
        },
      },
    );
  }

  /**
   * Settles a message a stopped server left being typed: sent when its step shows, else uncertain, since it may sit in the input box or have gone;
   * it is never typed again. Its step, read now or later, is published as this message.
   */
  resolve(message: ConversationMessage, full: string, done: (outcome: DeliveryOutcome) => void, guard: ResolveGuard): void {
    const session = this.ports.store.sessions.session(message.sessionId);
    const text = session && structured(session) ? full : pasteText(this.#typedText(message, full));
    const since = message.pastedAt ?? message.at;

    if (guard.check() === null && session !== null) {
      const typed = this.#typed.get(session.id) ?? [];

      this.#typed.set(session.id, typed);
      if (!typed.some((one) => one.id === message.id)) typed.push({ id: message.id, text, at: since });
    }

    if (guard.check() === null && session !== null && this.#confirmed(session, text, since)) {
      done({ delivery: 'sent' });
      return;
    }

    done({ delivery: 'uncertain', error: t('antigravity.unconfirmed.error') });
  }

  commands(): [] {
    return [];
  }

  cannotSend(session: Session): string | null {
    return session.nativeSessionId === null && session.state !== 'starting' ? t('antigravity.noMessages.note') : null;
  }

  interrupt(session: Session, guard: ResolveGuard): Promise<string | null> {
    if (structured(session))
      return this.#reserved(guard, () => this.#pipe(session).cancel()).then(
        () => null,
        (error: Error) => error.message,
      );
    return interruptAgy(this.#keys(session, guard));
  }

  /** What writes keys to a terminal session under the server's input reservation: its screen and the holder's revision-checked write. */
  #keys(session: Session, guard: ResolveGuard): InterruptIo {
    return {
      snapshot: () => this.ports.screen(session.id, 0),
      write: (data, rev) => this.ports.input.write(session.id, data, rev),
      check: guard.check,
      reserve: guard.reserve,
      now: () => this.ports.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
  }

  close(): void {
    this.#model.close();
    this.#shown.clear();
    this.#reads.clear();
    this.#inputs.clear();
    this.#sinks.clear();
  }
}
