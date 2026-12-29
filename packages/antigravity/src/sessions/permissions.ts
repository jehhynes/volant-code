import { t } from '@volant/shared/language/serverTexts';
import { screenLines } from '@volant/core/terminal/screenLines';
import type { AnswerGuard } from '@volant/domain/contract/conversation';
import type { DecisionKind, PermissionAnswer, PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import type { Session } from '@volant/domain/model';
import { answerRefusal } from '@volant/domain/conversation/permissions';
import { writeSteps } from '@volant/domain/harnesses/sessionWrites';
import type { PermissionDecision } from '@volant/shared/conversation/permission';
import { readPrompt } from '../terminal/prompt.js';
import type { AgyPrompt } from '../terminal/prompt.js';
import { readScreen } from '../terminal/screen.js';
import type { HookEvent, LaunchHooks } from './events.js';

/** How long a prompt must be gone from the screen, over two reads, before its request ends. */
export const LEFT_MS = 1_000;
/** How often a waiting session's screen is read for its prompt. */
export const PERMISSION_READ_MS = 1_000;

/** Why a card cannot be answered from the page now. */
export const NOT_NOW = {
  get unrecognized() {
    return t('harness.prompt.unrecognized.note');
  },
  get unreadable() {
    return t('harness.prompt.unreadable.note');
  },
  get answering() {
    return t('harness.prompt.answering.status');
  },
  get stalled() {
    return t('harness.prompt.stalled.note');
  },
};

/** Ctrl+K, which approves a subagent's panel (AG26). */
const APPROVE = '\u000b';

/** What each option of `agy`'s permission prompt does (AG8, AG19), by its label; the quoted prefix as `agy` shows it, cut short with "…" or not. */
function decisionOf(label: string): { kind: DecisionKind; label: string } | null {
  const conversation = /^Yes, and always allow in this conversation for commands that start with '(.+)'$/.exec(label);
  const saved = /^Yes, and always allow for commands that start with '(.+)' \(Persist to settings\.json\)$/.exec(label);

  if (label === 'Yes, run command') return { kind: 'allow-once', label: t('harness.allowOnce.label') };
  if (conversation !== null) return { kind: 'allow-always', label: t('antigravity.allowCommands.tip', { command: conversation[1]! }) };
  if (saved !== null) return { kind: 'allow-always', label: t('antigravity.alwaysAllowCommands.tip', { command: saved[1]! }) };
  if (label === 'No, cancel') return { kind: 'deny', label: t('harness.deny.label') };

  return null;
}

interface Tracked {
  launch: string;
  request: PermissionRequest;
  identity: string;
  /** Each decision's key. */
  keys: Map<string, string>;
  claimed: boolean;
  stalled: boolean;
  /** This server's answer whose key took, until its prompt stays gone. */
  sent: { kind: DecisionKind; from: string } | null;
  /** When a read first found its prompt gone; null while shown. */
  goneAt: number | null;
  /** When the `PreToolUse` that asked for its command was logged; null when no logged call matched it. */
  hookAt: number | null;
}

interface Read {
  rows: string[];
  rev: number;
  keyAt: number | null;
  prompt: AgyPrompt | null;
  interrupted: boolean;
}

export interface AgyPermissionsDeps {
  /** The session's visible screen from the holder; null when it shows none. */
  screen(sessionId: string): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null>;
  /** Writes only while the screen is still revision `rev`; rejects with `NotWritten` when nothing was written. */
  write(sessionId: string, data: string, rev: number): Promise<unknown>;
  hooks(launchId: string): LaunchHooks;
  now(): number;
  sleep?(ms: number): Promise<void>;
  /** A request ended: the server notes it and releases held messages. */
  ended(sessionId: string, request: PermissionRequest, end: PermissionEnd): void;
  /** What the page shows of a session's requests changed. */
  changed(): void;
}

/**
 * The permission prompts `agy` shows, one at a time per session, as permission cards: read from the screen, with the command line from the
 * `PreToolUse` hook that asked; answered by the option's digit or, on a subagent's panel, Ctrl+K, only while the screen still shows that prompt.
 * A request ends once its prompt stays gone: answered when this server's key took, answered in the Console when a terminal typed meanwhile,
 * withdrawn when the turn shows interrupted, else gone.
 */
export class AgyPermissions {
  readonly #tracked = new Map<string, Tracked>();
  readonly #readAt = new Map<string, number>();

  constructor(private readonly deps: AgyPermissionsDeps) {}

  cards(session: Session): PermissionRequest[] {
    const tracked = this.#tracked.get(session.id);

    return tracked === undefined || tracked.launch !== session.launchId ? [] : [tracked.request];
  }

  blocker(session: Session): { requestId: string } | null {
    return this.cards(session)[0] === undefined ? null : { requestId: this.cards(session)[0]!.id };
  }

  /** Reads the screen of each session that waits or has a request open, at most every `PERMISSION_READ_MS`, and ends the requests of sessions gone. */
  async refresh(sessions: readonly Session[]): Promise<void> {
    for (const [id, tracked] of this.#tracked) {
      const session = sessions.find((one) => one.id === id);

      if (session === undefined || session.launchId !== tracked.launch) this.#end(id, tracked, { how: 'gone', why: t('harness.processEnded.note') });
    }

    for (const id of this.#readAt.keys()) if (!sessions.some((one) => one.id === id)) this.#readAt.delete(id);

    for (const session of sessions) {
      if (session.launchId == null || (session.state !== 'waiting' && !this.#tracked.has(session.id))) continue;

      const now = this.deps.now();

      if (now - (this.#readAt.get(session.id) ?? -Infinity) < PERMISSION_READ_MS) continue;

      this.#readAt.set(session.id, now);
      this.#see(session, await this.#read(session.id), now);
    }
  }

  async #read(sessionId: string): Promise<Read | null> {
    const snapshot = await this.deps.screen(sessionId).catch(() => null);

    if (snapshot === null) return null;

    const rows = (await screenLines(snapshot)).drawn;

    return { rows: [...rows], rev: snapshot.rev, keyAt: snapshot.keyAt, prompt: readPrompt(rows), interrupted: readScreen(rows).interrupted };
  }

  #see(session: Session, read: Read | null, now: number): void {
    const tracked = this.#tracked.get(session.id);

    if (tracked?.claimed === true) return;

    if (read === null) {
      if (tracked !== undefined) this.#notNow(tracked, NOT_NOW.unreadable);
      return;
    }

    const shown = read.prompt !== null && read.prompt.kind !== 'question' ? read.prompt : null;

    const asked = shown === null ? null : this.#asked(session.launchId!, shown);

    if (tracked !== undefined) {
      // The same command asked again shows the same prompt; a newer call that asked for it is a new request.
      const again = asked !== null && tracked.hookAt !== null && asked.at !== tracked.hookAt;

      if (shown?.identity === tracked.identity && !again) {
        tracked.goneAt = null;
        this.#notNow(tracked, tracked.stalled ? NOT_NOW.stalled : tracked.sent !== null ? NOT_NOW.answering : tracked.keys.size === 0 ? NOT_NOW.unrecognized : null);
        return;
      }

      if (shown === null && tracked.goneAt === null) {
        tracked.goneAt = now;
        return;
      }

      if (shown === null && now - tracked.goneAt! < LEFT_MS) return;

      this.#end(session.id, tracked, this.#endOf(tracked, read));
    }

    if (shown !== null) this.#track(session, shown, asked, now);
  }

  /** The latest logged tool call whose whole command the prompt shows; null when it shows another, as before the call's hook is read. */
  #asked(launch: string, prompt: AgyPrompt): HookEvent | null {
    const asked = this.deps.hooks(launch).asked;
    const flat = (text: string) => text.replace(/\s+/g, '');

    return asked?.cmd != null && flat(asked.cmd) === flat(prompt.call) ? asked : null;
  }

  #endOf(tracked: Tracked, read: Read): PermissionEnd {
    if (tracked.sent !== null) return { how: 'answered', kind: tracked.sent.kind, from: tracked.sent.from };
    if (read.keyAt !== null && read.keyAt >= tracked.request.since) return { how: 'answered-elsewhere', where: t('harness.theConsole.note') };
    if (read.interrupted) return { how: 'withdrawn', why: t('harness.turnInterrupted.note') };

    return { how: 'gone', why: t('antigravity.promptLeft.note') };
  }

  #track(session: Session, prompt: AgyPrompt, asked: HookEvent | null, now: number): void {
    const launch = session.launchId!;
    // The hook keeps the command's line breaks, which the screen wraps away.
    const command = asked?.cmd ?? prompt.call;
    // Named by the call that asked, so a restarted server names it the same; without one, by the prompt, the same for two identical prompts.
    const id = asked === null ? `${launch}:${prompt.identity}` : `${launch}:${asked.at}`;

    const keys = new Map<string, string>();
    const decisions: PermissionDecision[] = [];

    if (prompt.kind === 'subagent') {
      decisions.push({ id: `approve:${prompt.identity.slice(0, 8)}`, kind: 'allow-once', label: t('harness.approve.label') });
      keys.set(decisions[0]!.id, APPROVE);
    } else {
      const known = prompt.options.map((option) => ({ option, decision: decisionOf(option.label) }));

      if (known.length > 0 && known.every((one) => one.decision !== null)) {
        for (const { option, decision } of known) {
          const one = { id: `${option.key}:${prompt.identity.slice(0, 8)}`, ...decision! };

          decisions.push(one);
          keys.set(one.id, option.key);
        }
      }
    }

    this.#tracked.set(session.id, {
      launch,
      identity: prompt.identity,
      keys,
      claimed: false,
      stalled: false,
      sent: null,
      goneAt: null,
      hookAt: asked?.at ?? null,
      request: {
        id,
        tool: prompt.kind === 'subagent' ? prompt.tool! : (asked?.tool ?? 'run_command'),
        summary: command.split('\n')[0]!,
        // An unrecognized prompt shows its lines, a multi-line command all of it.
        detail: keys.size === 0 ? prompt.lines.join('\n') : command.includes('\n') ? command : null,
        asker: prompt.kind === 'subagent' ? { kind: 'agent', label: prompt.agent! } : { kind: 'main' },
        why: prompt.why,
        since: now,
        expires: null,
        decisions,
        // Amend, editing the command, and a subagent's Deny are in the Console.
        more: true,
        notNow: keys.size === 0 ? NOT_NOW.unrecognized : null,
      },
    });
    this.deps.changed();
  }

  #notNow(tracked: Tracked, notNow: string | null): void {
    if (tracked.request.notNow === notNow) return;

    tracked.request = { ...tracked.request, notNow };
    this.deps.changed();
  }

  #end(sessionId: string, tracked: Tracked, end: PermissionEnd): void {
    this.#tracked.delete(sessionId);
    this.deps.ended(sessionId, tracked.request, end);
    this.deps.changed();
  }

  /**
   * Gives the operator's answer by one key, written only to a screen that still shows the request's prompt and with no key typed in a terminal
   * just before (`writeSteps`); it took once the prompt left the screen. Throws why not.
   */
  async answer(session: Session, id: string, answer: PermissionAnswer, from: string, guard: AnswerGuard): Promise<void> {
    const tracked = this.#tracked.get(session.id);
    const request = tracked?.request.id === id && tracked.launch === session.launchId ? tracked.request : undefined;
    const refused = answerRefusal(request, answer);

    if (refused !== null) throw new Error(refused);

    const own = tracked!;
    const kind = request!.decisions.find((one) => one.id === answer.decision)!.kind;

    own.claimed = true;
    this.#notNow(own, NOT_NOW.answering);

    let outcome: Awaited<ReturnType<typeof writeSteps>> = 'partial';

    try {
      outcome = await writeSteps((screen: Read) => screen.prompt?.identity === own.identity, [{ data: own.keys.get(answer.decision)!, took: (rows) => readPrompt(rows)?.identity !== own.identity }], {
        read: () => this.#read(session.id),
        write: (data, rev) => this.deps.write(session.id, data, rev),
        check: () => guard.check(),
        now: () => this.deps.now(),
        ...(this.deps.sleep === undefined ? {} : { sleep: this.deps.sleep }),
      });
    } finally {
      own.claimed = false;

      if (outcome === 'confirmed') own.sent = { kind, from };
      else if (outcome === 'partial') own.stalled = true;

      this.#notNow(own, outcome === 'confirmed' ? NOT_NOW.answering : outcome === 'partial' ? NOT_NOW.stalled : null);
    }

    if (outcome === 'none') throw new Error(t('session.prompt.changed.error'));
    if (outcome === 'partial') throw new Error(NOT_NOW.stalled);
  }
}
