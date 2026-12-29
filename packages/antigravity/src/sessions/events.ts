import { t } from '@volant/shared/language/serverTexts';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { TranscriptCursor } from '@volant/core/transcript/jsonlFile';
import { backgroundDetail } from '@volant/domain/list/group';
import type { LiveState } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { callLabel, countsAsCall } from '../transcript/steps.js';

/** One line the hook script appends to a launch's event log. */
export interface HookEvent {
  e: string;
  at: number;
  /** The conversation the event is of; a subagent's has its own, with its parent as `root`. */
  cid: string;
  root: string;
  model: string | null;
  transcript: string | null;
  tool: string | null;
  /** A tool call's step in its conversation's transcript. */
  step: number | null;
  /** A `run_command` call's command line, cut at 4,000 characters. */
  cmd: string | null;
  /** A tool call's arguments, when their JSON is at most 4,000 characters. */
  args: Record<string, unknown> | null;
  /** A PreInvocation's model call within its turn, 0 for the turn's first. */
  inv: number | null;
  idle: boolean | null;
  reason: string | null;
  error: string | null;
}

/** A line as an event; null for a line without the fields every event has, which the reader counts as unrecognized. */
export function parseEvent(json: Record<string, unknown> | null): HookEvent | null {
  if (json === null || typeof json['e'] !== 'string' || typeof json['at'] !== 'number' || typeof json['cid'] !== 'string') return null;

  const text = (key: string) => (typeof json[key] === 'string' ? (json[key] as string) : null);

  return {
    e: json['e'],
    at: json['at'],
    cid: json['cid'],
    root: text('root') ?? json['cid'],
    model: text('model'),
    transcript: text('transcript'),
    tool: text('tool'),
    step: typeof json['step'] === 'number' ? json['step'] : null,
    cmd: text('cmd'),
    args: typeof json['args'] === 'object' && json['args'] !== null && !Array.isArray(json['args']) ? (json['args'] as Record<string, unknown>) : null,
    inv: typeof json['inv'] === 'number' ? json['inv'] : null,
    idle: typeof json['idle'] === 'boolean' ? json['idle'] : null,
    reason: text('reason'),
    error: text('error'),
  };
}

/** What a launch's hooks said so far. */
export interface LaunchHooks {
  /** The launch's own conversation, from its first event of one (`rootConversationId` is its own ID); null before any. */
  conversation: string | null;
  /** Whether its conversation started fresh (`SessionStart`), as against a resume, which fires none. */
  started: boolean;
  /** Its own conversation's last event, which sets its progress. */
  last: HookEvent | null;
  /** Each subagent seen, by conversation, with whether its last event was a `Stop` with nothing left running (AG26). */
  subagents: Map<string, { ended: boolean; at: number }>;
  /** Its own conversation's tool calls running now, by step, oldest first: from `PreToolUse` to its `PostToolUse`, the turn's `Stop` or the next turn. */
  running: Map<number, HookEvent>;
  /** The latest `PreToolUse` of any of its conversations, which a permission prompt on screen asks about. */
  asked: HookEvent | null;
  /** The transcript and model its own conversation's last event named. */
  transcript: string | null;
  model: string | null;
  /** Lines that were not an event, a sign of a changed hook script or format. */
  unrecognized: number;
}

export function emptyHooks(): LaunchHooks {
  return { conversation: null, started: false, last: null, running: new Map(), asked: null, subagents: new Map(), transcript: null, model: null, unrecognized: 0 };
}

/**
 * The launch's hooks with one more event. Its own conversation's events set its progress and its running calls, apart from Volant Code's own
 * commands; a subagent's only its own entry.
 */
export function withEvent(hooks: LaunchHooks, event: HookEvent): LaunchHooks {
  if (event.e === 'PreToolUse') hooks = { ...hooks, asked: event };

  if (event.cid !== event.root) {
    hooks.subagents.set(event.cid, { ended: event.e === 'Stop' && event.idle === true, at: event.at });

    return hooks;
  }

  // A turn's first model call starts with nothing running: a call an Esc ended, which fires no hook, is gone.
  if (event.e === 'Stop' || (event.e === 'PreInvocation' && event.inv === 0)) hooks.running.clear();
  else if (event.step !== null && event.e === 'PostToolUse') hooks.running.delete(event.step);
  else if (event.step !== null && event.e === 'PreToolUse' && countsAsCall(event.args ?? { CommandLine: event.cmd })) hooks.running.set(event.step, event);

  return {
    ...hooks,
    conversation: hooks.conversation ?? event.cid,
    started: hooks.started || event.e === 'SessionStart',
    last: event,
    transcript: event.transcript ?? hooks.transcript,
    model: event.model ?? hooks.model,
  };
}

/**
 * The state a launch's hooks give, or null when they give none yet. A parent `Stop` with `fullyIdle: true` ends the turn; one with `false` ends it
 * too once every subagent seen has ended with a `Stop` of its own with `fullyIdle: true` and no parent event came later, since `agy` 1.5.30
 * gives the parent's last `Stop` `false` after a subagent (AG26); otherwise work runs in the background. Any other parent event means a turn runs.
 */
export function hookState(hooks: LaunchHooks): { state: LiveState; detail: string | null } | null {
  const last = hooks.last;

  if (last === null) return null;

  if (last.e !== 'Stop') return { state: 'running', detail: null };

  if (last.reason === 'ERROR') return { state: 'failed', detail: last.error ?? t('antigravity.turnError.error') };

  if (last.idle === true) return { state: 'idle', detail: null };

  const current = [...hooks.subagents.values()];
  const running = current.filter((one) => !one.ended).length;

  if (current.length > 0 && running === 0) return { state: 'idle', detail: null };

  return { state: 'running', detail: backgroundDetail({ agents: running, shells: 0, other: running === 0 ? 1 : 0 }) };
}

/** The labels of the launch's own running calls, oldest first, labeled from their arguments, else their command line. */
export function runningCalls(hooks: LaunchHooks): string[] {
  return [...hooks.running.values()].map((event) => callLabel(event.tool ?? 'tool', event.args ?? (event.cmd === null ? {} : { CommandLine: event.cmd })));
}

/** One launch's event log, read incrementally into its hooks. */
export class LaunchLog {
  readonly #file: TranscriptFile;
  readonly #cursor: TranscriptCursor;
  #hooks = emptyHooks();

  constructor(path: string) {
    this.#file = new TranscriptFile(path);
    this.#cursor = this.#file.cursor({ at: 0 }, (lines, restarted) => {
      if (restarted) this.#hooks = emptyHooks();

      for (const line of lines) {
        const event = parseEvent(line.json);

        this.#hooks = event === null ? { ...this.#hooks, unrecognized: this.#hooks.unrecognized + 1 } : withEvent(this.#hooks, event);
      }
    });
  }

  /** The hooks after reading what was appended since the last read; a failed read keeps the last. */
  read(): LaunchHooks {
    try {
      while (this.#file.readBatch(this.#cursor)) {
        // Each batch is bounded; the log of one launch is small.
      }
    } catch {
      // Kept as last read.
    }

    return this.#hooks;
  }

  close(): void {
    this.#cursor.close();
  }
}

/**
 * The subagents a session's current launch shows working: those its hooks saw start and not yet end with their final `Stop` (AG26). None while
 * the session is not running or waiting, as an idle, failed or ended one, or has no launch.
 */
export function runningSubagents(session: Pick<Session, 'state' | 'launchId'>, hooksOf: (launchId: string) => LaunchHooks): ReadonlySet<string> {
  if ((session.state !== 'running' && session.state !== 'waiting') || session.launchId == null) return new Set();

  return new Set([...hooksOf(session.launchId).subagents].flatMap(([id, one]) => (one.ended ? [] : [id])));
}
