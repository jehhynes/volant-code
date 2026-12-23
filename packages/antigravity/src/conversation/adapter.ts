import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
} from '@volant/domain/contract/conversation';
import { runningLabel } from '@volant/domain/conversation/tools';
import type { Session } from '@volant/domain/model';
import type { HarnessModels } from '@volant/shared/models';
import type { ContextDetails, ContextView } from '@volant/shared/routes/sessionRoutes';
import { answerRefusal } from '@volant/domain/conversation/permissions';
import { agyWindow, variantOf, ANTIGRAVITY_ID, reverse, splitVariant } from '../models.js';
import { agyOf } from '../view.js';
import { agyMode, sharedMode } from '../settings.js';
import { PERMISSION_MODES } from '@volant/domain/harnesses/harness';
import { auditShape } from '@volant/core/shapes';
import { screenLines } from '@volant/core/terminal/screenLines';
import type { InterruptIo } from '@volant/core/terminal/escape';
import { AgyInput, interruptAgy, pasteText, UNCONFIRMED } from '../terminal/input.js';
import { runsVariant, switchVariant } from '../terminal/switch.js';
import { promptKeys, readPrompt, screenPrompt } from '../terminal/prompt.js';
import { AgyPermissions } from '../sessions/permissions.js';
import { readSteps, STEP_IGNORED, STEP_READ, stepCalls, stepId, stepItem, userText } from '../transcript/steps.js';
import type { Step, TranscriptSigns } from '../transcript/steps.js';
import type { AgyObserver } from '../sessions/observer.js';
import type { HookEvent } from '../sessions/events.js';

/** The transcript of a conversation in `agy`'s data folder, where its hooks' `transcriptPath` points (AG11). */
export function transcriptPath(home: string, conversation: string): string {
  return join(home, '.gemini', 'antigravity-cli', 'brain', conversation, '.system_generated', 'logs', 'transcript_full.jsonl');
}

/** Text with its spacing taken out, as a pasted message's step keeps its words but may wrap them. */
const structured = (session: Session) => agyOf(session, ANTIGRAVITY_ID)?.structured === true;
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

/** One session's transcript as last read: its steps, the steps already passed to the sink, and what was noted of it. */
interface Read {
  path: string;
  stamp: string;
  steps: Step[];
  signs: TranscriptSigns;
  noted: Set<keyof TranscriptSigns>;
}

/** Why a structured session does not switch into or out of Bypass permissions in place. */
const BYPASS_RESTARTS = 'Antigravity enters or leaves Bypass permissions only by restarting the session.';

/** The note after a reply an interrupt canceled partway. */
const CUT = 'Interrupted: the reply above was cut off.';

/** The notes the reader leaves once per session for what this version cannot read whole; each keeps the Console as the way to see it. */
const NOTES: Record<keyof TranscriptSigns, string> = {
  chunked: 'This Antigravity transcript has more than one chunk, which this version cannot read yet; the Console shows the whole conversation.',
  unrecognized: 'Unrecognized Antigravity transcript format: some steps could not be read; the Console shows them.',
  split: 'Another Antigravity window is writing this conversation; its history may be split.',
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
  readonly #typed = new Map<string, { id: string; text: string; at: number }[]>();
  /** The model and effort each session's launch last reported in its hooks, and so already sent to `modelSwitched`. */
  readonly #running = new Map<string, { launch: string; model: string; effort: string | null }>();
  /** The last hook event of each session typed onto another model, whose model report the switch made stale. */
  readonly #switchedAt = new Map<string, HookEvent | null>();
  /** The last report of each session sent to `modelSwitched`, so one is sent once. */
  readonly #sent = new Map<string, string>();
  /** Each session's running calls as last shown, so a change tells the page. */
  readonly #shown = new Map<string, string | null>();

  /**
   * A structured session switches its model and effort with ACP; a terminal one by typing `/model <variant>` in its Console (`switchVariant`),
   * which also saves `agy`'s default model, as typed there (operator decision 2026-12-18). Either way the variant names both. A change made in the
   * Console still reaches the session from its hooks.
   */
  readonly models: ModelSwitching = {
    switches: (session) => (session.nativeSessionId === null ? { readOnly: 'The session has not reported its conversation yet.' } : { model: true, effort: true, speed: false }),
    running: (session) => {
      if (structured(session)) {
        const variant = this.deps.observer.acp(session.launchId)?.variant;
        return variant ? { ...splitVariant(variant), speed: null } : null;
      }
      const found = this.#running.get(session.id);

      return found === undefined || found.launch !== session.launchId ? null : { model: found.model, effort: found.effort, speed: null };
    },
    switch: async (session, to, guard) => {
      const current = this.models.running(session);
      const model = to.model?.id ?? current?.model ?? session.launched;
      if (!model) throw new Error('Choose a model.');
      const effort = to.effort === undefined ? (current?.effort ?? session.effort ?? null) : to.effort;
      const variant = variantOf(model, effort);

      if (!structured(session)) {
        const why = await switchVariant(variant, this.#keys(session, guard));

        if (why !== null) throw new Error(why);
        // What runs until a hook event after the switch names a model; the last one before it names the old one.
        this.#running.set(session.id, { launch: session.launchId!, model, effort });
        this.#switchedAt.set(session.id, this.deps.observer.hooks(session.launchId!).last);
        this.#sent.delete(session.id);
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
      if (this.permissionsConfig.restarts!(session, mode)) throw new Error(BYPASS_RESTARTS);
      await this.#pipe(session).setPermissionMode(agyMode(mode));
    },
  };

  #pipe(session: Session) {
    const pipe = this.deps.observer.acp(session.launchId);
    if (!pipe || pipe.conversation !== session.nativeSessionId) throw new Error('Antigravity is reconnecting. Try again once the session is ready.');
    return pipe;
  }

  async #reserved(guard: ResolveGuard, run: () => Promise<void>) {
    const lane = await guard.reserve();
    if ('refused' in lane) throw new Error(lane.refused);
    try {
      const reason = guard.check();
      if (reason !== null || !lane.current()) throw new Error(reason ?? 'The session changed.');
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

      const hooks = structured(session) || session.launchId == null || agyOf(session, ANTIGRAVITY_ID)?.restarting !== undefined ? null : this.deps.observer.hooks(session.launchId);

      if (this.#switchedAt.has(session.id)) {
        if (hooks === null || hooks.last === this.#switchedAt.get(session.id) || hooks.last?.model == null) continue;
        this.#switchedAt.delete(session.id);
      }

      if (hooks?.model == null) continue;
      if (await this.#outdated(session, hooks.model)) this.#switchedAt.set(session.id, hooks.last);
      else this.#reported(session, hooks.model);
    }
  }

  /**
   * Whether the hooks' model differs from the record while the status line shows the record's variant: a switch typed since the hook event, as
   * by a server that stopped before the next one, which a model hook from before would otherwise undo.
   */
  async #outdated(session: Session, name: string): Promise<boolean> {
    const fresh = this.ports.store.sessions.session(session.id) ?? session;
    const mapped = this.#mapped(name);

    if (!fresh.launched || (fresh.launched === mapped.model && (fresh.effort ?? null) === mapped.effort)) return false;

    const snapshot = await this.ports.screen(session.id, 0).catch(() => null);

    return snapshot !== null && runsVariant((await screenLines(snapshot)).drawn, variantOf(fresh.launched, fresh.effort ?? null));
  }

  #mapped(name: string): { model: string; effort: string | null } {
    const list = this.deps.models();

    return (list === null ? null : reverse(name, list.models)) ?? splitVariant(name);
  }

  /** The tool calls the session runs now: a structured session's from ACP, a terminal one's from its hooks. */
  activity(session: Session): string | null {
    if (session.launchId == null) return null;

    return runningLabel(structured(session) ? (this.deps.observer.acp(session.launchId)?.running() ?? []) : this.deps.observer.running(session.launchId));
  }

  /** The session's tool calls, read from its transcript; null once the transcript is gone. */
  async toolCalls(session: Session): Promise<RecordCall[] | null> {
    const path = this.#path(session);

    if (path === null || session.nativeSessionId === null || !existsSync(path)) return null;

    const read = readSteps(path);

    if ('error' in read) {
      if (!existsSync(path)) return null;
      throw new Error(read.error);
    }

    return stepCalls(session.nativeSessionId, read.steps);
  }

  /** The latest model call's size, from its reply step; unknown after a compaction until the next reply, as the summary replaces what came before. */
  context(session: Session): ContextView | null {
    const step = this.#lastCall(session);

    return step === null ? null : { used: step.tokens.input + step.tokens.cacheRead + step.tokens.output, window: agyWindow(step.model), model: step.model };
  }

  #lastCall(session: Session): { model: string | null; tokens: NonNullable<Step['tokens']> } | null {
    const steps = this.#reads.get(session.id)?.steps ?? [];

    for (let at = steps.length - 1; at >= 0; at--) {
      const step = steps[at]!;

      if (step.type === 'CHECKPOINT') return null;
      if (step.type === 'PLANNER_RESPONSE' && step.tokens !== null) return { model: step.model, tokens: step.tokens };
    }

    return null;
  }

  /** The latest model call's tokens. */
  details(session: Session): ContextDetails {
    const step = this.#lastCall(session);

    return {
      harness: ANTIGRAVITY_ID,
      parts: step === null ? null : { cacheRead: step.tokens.cacheRead, cacheWrite: null, input: step.tokens.input, output: step.tokens.output, reasoning: null },
    };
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

  /** Reads the session's transcript when it changed, and passes its new steps to the sink; a missing file is nothing yet. */
  #read(session: Session): Read | null {
    const path = this.#path(session);

    if (path === null || session.nativeSessionId === null) return null;

    let stamp: string;

    try {
      const stat = statSync(path);

      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return this.#reads.get(session.id) ?? null;
    }

    const last = this.#reads.get(session.id);

    if (last !== undefined && last.path === path && last.stamp === stamp) return last;

    const read = readSteps(path);

    if ('error' in read) return last ?? null;

    const current: Read = { path, stamp, steps: read.steps, signs: read.signs, noted: last?.noted ?? new Set() };

    this.#reads.set(session.id, current);
    this.#publish(session, current);

    return current;
  }

  #publish(session: Session, read: Read): void {
    const sink = this.#sink(session);
    const conversation = session.nativeSessionId!;
    const typed = this.#typed.get(session.id) ?? [];

    for (const [nth, step] of read.steps.entries()) {
      const item = stepItem(step);

      auditShape(this.ports.log, ANTIGRAVITY_ID, step.type, STEP_READ, STEP_IGNORED);

      if (item?.kind === 'message') {
        const match = typed.findIndex((one) => flat(one.text) === flat(item.text) && step.at >= Math.floor(one.at / 1000) * 1000);
        const clientId = match === -1 ? null : typed.splice(match, 1)[0]!.id;

        sink.message(stepId(conversation, step.index), item.text, step.at, clientId);
      } else if (item?.kind === 'reply') {
        sink.reply(stepId(conversation, step.index), item.text, step.at, item.aside);
        // Each note is written once, however often the transcript is read.
        if (item.cut === true) sink.note(CUT, null, `${session.id}-${stepId(conversation, step.index)}-cut`);
      } else if (item?.kind === 'note') {
        sink.note(item.text, null, `${session.id}-${stepId(conversation, step.index)}`);
      } else if (item?.kind === 'compaction') {
        const next = read.steps.slice(nth + 1).find((one) => ['message', 'reply'].includes(stepItem(one)?.kind ?? ''));

        // One with a later entry already stored was read before Volant Code noted compactions; its note would follow that entry.
        if (next !== undefined && this.ports.store.conversations.hasTranscriptEntry(session.id, stepId(conversation, next.index))) continue;

        const before = read.steps[nth - 1];
        const typed = before === undefined ? null : stepItem(before);

        sink.note(`Antigravity compacted the context${typed?.kind === 'message' && /^\/compact\b/.test(typed.text) ? ' at your request' : ''}.`, null, `${session.id}-${stepId(conversation, step.index)}`);
      }
    }

    for (const sign of ['chunked', 'unrecognized', 'split'] as const) {
      if (read.signs[sign] !== false && read.signs[sign] !== 0 && !read.noted.has(sign)) {
        read.noted.add(sign);
        sink.note(NOTES[sign]);
        this.ports.log(`session ${session.id}: ${NOTES[sign]}`, 'warn');
      }
    }
  }

  /**
   * The model the launch's hooks say the session runs, against the session's record read now: a difference, such as a `/model` made in the
   * Console or a restart whose old process kept running, goes to `modelSwitched` once, so a resume starts on what runs; a name no listed
   * variant gives is kept as it is. A restart under way, or a launch the session no longer runs under, reports nothing.
   */
  #reported(polled: Session, name: string): void {
    const session = this.ports.store.sessions.session(polled.id) ?? polled;
    const launch = polled.launchId!;

    if (session.launchId !== launch || agyOf(session, ANTIGRAVITY_ID)?.restarting !== undefined) return;

    const mapped = this.#mapped(name);
    // Sent once per pair of what runs and what the record says, so a record changed since, as by a restart that failed, is set right again.
    const key = `${launch}:${mapped.model}:${mapped.effort ?? ''}:${session.launched ?? ''}:${session.effort ?? ''}`;

    this.#running.set(session.id, { launch, ...mapped });

    if ((session.launched === mapped.model && (session.effort ?? null) === mapped.effort) || this.#sent.get(session.id) === key) return;

    this.#sent.set(session.id, key);
    this.ports.modelSwitched(session.id, session.launchId ?? null, { model: { requested: { id: mapped.model }, id: mapped.model }, effort: mapped.effort }, name);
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
    if (structured(session)) {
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
          outcome = { delivery: 'held', hold: { on: 'session', reason: 'Antigravity is busy' } };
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
      return;
    }
    const text = this.#typedText(message, full);

    if (text !== full) {
      try {
        mkdirSync(this.deps.messages, { recursive: true });
        writeFileSync(join(this.deps.messages, `${message.id}.md`), full);
      } catch (error) {
        done({ delivery: 'not-sent', error: `Volant Code could not write the message for Antigravity to read: ${String(error)}` });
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

    done({ delivery: 'uncertain', error: UNCONFIRMED });
  }

  commands(): [] {
    return [];
  }

  cannotSend(session: Session): string | null {
    return session.nativeSessionId === null && session.state !== 'starting' ? 'The session never reported its conversation, so it takes no messages.' : null;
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
    this.#sent.clear();
    this.#shown.clear();
    this.#reads.clear();
    this.#inputs.clear();
    this.#sinks.clear();
  }
}
