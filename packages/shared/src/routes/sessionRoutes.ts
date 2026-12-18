// The page's reads of the session it shows: the session's view and
// what it waits on, the prompt its terminal shows, the context meter's details and the slash commands it offers. Each refuses 403 outside the
// page's scope and 409 for a stale `scopeGen`. The session's input is declared in sessionInputRoutes.ts.
import { COMMAND_MS, CONTEXT_DETAILS_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';
import { sessionModeSchema } from '../sessionMode.js';
import type { SessionMode } from '../sessionMode.js';
import { permissionCardSchema } from '../conversation/permission.js';
import { modelRefSchema } from '../models.js';
import type { ModelRef, SwitchFields } from '../models.js';
import type { PermissionCard } from '../conversation/permission.js';

/**
 * The context meter's details, which the page reads as its dialog opens (`context-details`): the harness's, and the
 * limit the session is stopped at.
 */
export interface ContextDetails extends HarnessContextDetails {
  readonly limit: { readonly kind: 'usage' | 'throttle'; readonly resetsAt: number | null } | null;
}

export type SessionState = 'starting' | 'running' | 'waiting' | 'idle' | 'ended';

/**
 * What a reply in an earlier session the page shows does: `resumes` it and makes it the work item's session; resumes it `beside` the current
 * session, which is in a turn in the same folder; makes it the work item's session again while it is still `running`; or nothing, as it is
 * `read-only` (a setup session, or one that takes no message, whose `reason` says why).
 * `child`: a child session, which takes replies, answers and model picks in its own harness and never becomes the work item's session.
 */
export type EarlierReply = 'resumes' | 'beside' | 'running' | 'read-only' | 'child';

export interface SessionView {
  readonly id: string;
  readonly title: string;
  readonly state: SessionState;
  readonly waitingFor: 'question' | 'permission' | 'start-prompt' | null;
  readonly launch: string | null;
  readonly current: boolean;
  readonly conversation: 'full' | 'read-only' | 'none';
  readonly reason: string | null;
  readonly harness?: string;
  /** What the session waits on the operator to answer: its harness's questions and approvals, or a prompt in its terminal. */
  readonly interactions: readonly Interaction[];
  /**
   * The tool calls the session's agents wait on the operator to allow, oldest first, answered with `permission-answer`; absent for none. A field
   * of its own, so a page of an older build, which parses `interactions` strictly by shape, reads the view still.
   */
  readonly permissions?: readonly PermissionCard[];
  /** What Volant Code itself asks the operator to decide in the session's conversation, answered with `message-approval-answer`; absent for none. */
  readonly serverRequests?: readonly ServerRequest[];
  /** While the session waits for a usage or rate limit to reset: when it resumes, and `retry` for the server's next attempt. */
  /** `throttle` for a harness's rate limit rather than a usage limit. */
  readonly limit: { readonly until: number; readonly retry: boolean; readonly throttle?: boolean } | null;
  /** The session's context size, null while the server cannot read it. */
  readonly context: ContextView | null;
  /** The harness's name where it reports no context size, as Antigravity; absent where it does. */
  readonly contextUnreported?: string;
  /**
   * While the session is `running` with its turn ended and background tasks it started still run, so it is in no turn: how many of each kind;
   * null otherwise.
   */
  readonly background: Readonly<BackgroundCounts> | null;
  /** While a turn runs: what it does now, such as `Bash: npm test`, as its harness reads it live; absent when not known. */
  readonly activity?: string;
  /** For an earlier session of the work item the page shows, what a reply in it does; absent for the current session. */
  readonly earlier?: EarlierReply;
  /** The modes the session runs in, from its harness's view. */
  readonly modes: SessionModesView;
  /** `restart`: every change restarts the session; else `restarts` names the choices it takes only by restarting. */
  readonly permissionMode?: { readonly current: string | null; readonly choices: readonly string[]; readonly restart: boolean; readonly restarts?: readonly string[]; readonly refusal: string | null };
  /** The model it runs, or ran, for the composer's chip; absent from an earlier build and for a session its harness switches no model of. */
  readonly model?: SessionModelView;
  /** For a child session, the session that started it, by ID and as the page names it (`Claude session s1`); absent for any other. */
  readonly parent?: { readonly id: string; readonly name: string };
}

/**
 * A session's model for the composer's chip, an ended one's included: what it runs (an ID, null where an older build's session has not named it; a null
 * effort or speed none), the reference the session recorded while it still runs it, which fields it can switch now or why none (`readOnly`), and a switch its
 * harness keeps for the next message.
 */
export interface SessionModelView {
  readonly model: string | null;
  readonly effort: string | null;
  readonly speed: string | null;
  readonly requested: Readonly<ModelRef> | null;
  readonly switches: Readonly<SwitchFields> | null;
  readonly readOnly: string | null;
}

/** A session's modes as the page uses them: the modes active now, which decide its Console tab, Interrupt, cards and the words of a restart. */
export interface SessionModesView {
  readonly active: readonly SessionMode[];
}

/**
 * A session's first message to a session on another environment, which Volant Code holds until the operator allows the work item to message
 * that environment's sessions, or denies it.
 */
export interface ServerRequest {
  readonly kind: 'message-approval';
  /** The held message, which the answer names. */
  readonly id: number;
  /** The paired environment's machine, such as `laptop`. */
  readonly machine: string;
  /** The session there, as the session named it. */
  readonly target: string;
  /** The message's first line. */
  readonly summary: string;
  /** The whole message when it has more than its first line; null otherwise. */
  readonly detail: string | null;
  readonly since: number;
}

const serverRequest = viewOf<ServerRequest>({ kind: oneOf('message-approval'), id: numberSchema, machine: stringSchema, target: stringSchema, summary: stringSchema, detail: nullOr(stringSchema), since: numberSchema });

/** A question or approval a session asks through its harness's own protocol, answered with the `answer` command. */
export interface NativeRequest {
  shape: 'request';
  id: string;
  title: string;
  kind: 'question' | 'permission' | 'unsupported';
  /** multiple: several options may be chosen; the answer joins them with ", ". */
  questions: Array<{ id: string; question: string; options: string[]; secret?: boolean; multiple?: true }>;
  /**
   * An approval's decisions, each with the label its button shows; `answer` sends its `id`. `reason`: the placeholder of the card's field, whose
   * words go with this decision as the operator's reason, such as a Deny's; `answer` then sends `{ decision, reason }` while the field holds any.
   */
  decisions: Array<{ id: string; label: string; reason?: string }>;
  /**
   * Why Volant Code cannot tell whether the session still waits on it, as after a restart whose check failed: the card shows it with no decisions,
   * and it is never answered; the composer's Stop ends the turn.
   */
  uncertain?: string;
}

/** A prompt the session shows in its terminal, which the page reads with `prompt` and answers with `prompt-key`. */
export interface TerminalPrompt {
  shape: 'terminal-prompt';
  /** The card's heading, such as "Claude asks for permission". */
  title: string;
}

/** Something a session waits on the operator to answer. */
export type Interaction = NativeRequest | TerminalPrompt;

const SESSION_STATES: SessionState[] = ['starting', 'running', 'waiting', 'idle', 'ended'];

const request = viewOf<NativeRequest>({
  shape: oneOf('request'),
  id: stringSchema,
  title: stringSchema,
  kind: oneOf('question', 'permission', 'unsupported'),
  questions: arrayOf(viewOf<NativeRequest['questions'][number]>({ id: stringSchema, question: stringSchema, options: arrayOf(stringSchema), secret: absentOr(booleanSchema), multiple: absentOr(trueSchema) })),
  decisions: arrayOf(viewOf<NativeRequest['decisions'][number]>({ id: stringSchema, label: stringSchema, reason: absentOr(stringSchema) })),
  uncertain: absentOr(stringSchema),
});

const terminalPrompt = viewOf<TerminalPrompt>({ shape: oneOf('terminal-prompt'), title: stringSchema });

/** A request or a prompt in the terminal, by its `shape`. */
const interaction: Schema<Interaction> = {
  parse: (value) => ((value as { shape?: unknown } | null)?.shape === 'terminal-prompt' ? terminalPrompt.parse(value) : request.parse(value)),
};

const modes = objectOf<SessionModesView>({ active: arrayOf(sessionModeSchema) });

/** The modes of a session from a server older than session modes: none known, so the page offers no mode's controls. */
const NO_MODES: SessionModesView = { active: [] };

const sessionView = viewOf<SessionView>({
  id: stringSchema,
  harness: absentOr(stringSchema),
  title: stringSchema,
  state: oneOf(...SESSION_STATES),
  waitingFor: nullOr(oneOf('question', 'permission', 'start-prompt')),
  launch: nullOr(stringSchema),
  current: booleanSchema,
  conversation: oneOf('full', 'read-only', 'none'),
  reason: nullOr(stringSchema),
  interactions: arrayOf(interaction),
  permissions: absentOr(arrayOf(permissionCardSchema)),
  serverRequests: absentOr(arrayOf(serverRequest)),
  limit: nullOr(objectOf<NonNullable<SessionView['limit']>>({ until: numberSchema, retry: booleanSchema, throttle: absentOr(booleanSchema) })),
  context: nullOr(objectOf<ContextView>({ used: numberSchema, window: nullOr(numberSchema), model: nullOr(stringSchema) })),
  contextUnreported: absentOr(stringSchema),
  background: nullOr(objectOf<BackgroundCounts>({ agents: numberSchema, shells: numberSchema, other: numberSchema })),
  activity: absentOr(stringSchema),
  earlier: absentOr(oneOf('resumes', 'beside', 'running', 'read-only', 'child')),
  parent: absentOr(objectOf<NonNullable<SessionView['parent']>>({ id: stringSchema, name: stringSchema })),
  modes,
  permissionMode: absentOr(viewOf<NonNullable<SessionView['permissionMode']>>({ current: nullOr(stringSchema), choices: arrayOf(stringSchema), restart: booleanSchema, restarts: absentOr(arrayOf(stringSchema)), refusal: nullOr(stringSchema) })),
  model: absentOr(
    viewOf<SessionModelView>({
      model: nullOr(stringSchema),
      effort: nullOr(stringSchema),
      speed: nullOr(stringSchema),
      // An older environment's `"default"` reads as no reference.
      requested: { parse: (value) => (value === 'default' ? { value: null } : nullOr(modelRefSchema).parse(value)) },
      switches: nullOr(objectOf<SwitchFields>({ model: booleanSchema, effort: booleanSchema, speed: booleanSchema })),
      readOnly: nullOr(stringSchema),
    }),
  ),
});

/**
 * A session's view, with every field the page reads checked. `permissions` and `modes`, which an older server leaves out, may be absent; absent
 * modes read as none. Fields a newer server adds are kept.
 */
export const sessionSchema: Schema<SessionView> = {
  parse: (value) => sessionView.parse(isObject(value) && value.modes === undefined ? { ...value, modes: NO_MODES } : value),
};

/** A read of the page's current session. */
export type SessionRead = { scopeGen: number; sessionId: string };

const sessionRead = expecting('Expected {pageKey, scopeGen, opId, sessionId}.', objectOf<SessionRead>({ scopeGen: numberSchema, sessionId: stringSchema }));

const screenPrompt = objectOf<ScreenPrompt>({
  id: stringSchema,
  lines: arrayOf(stringSchema),
  options: arrayOf(objectOf<ScreenPrompt['options'][number]>({ key: stringSchema, label: stringSchema, selected: booleanSchema })),
  next: booleanSchema,
});

/**
 * The permission prompt, question form or start prompt the page's current Code Mode session waits on, as its screen shows it, or null when the
 * screen shows none; 409 for a session not waiting on one or a screen the terminal holder did not show.
 */
export const PROMPT: Route<SessionRead, { prompt: ScreenPrompt | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}prompt`,
  input: sessionRead,
  response: objectOf<{ prompt: ScreenPrompt | null }>({ prompt: nullOr(screenPrompt) }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

const details: Schema<ContextDetails> = viewOf<ContextDetails>({
  parts: nullOr(objectOf<ContextParts>({ cacheRead: numberSchema, cacheWrite: nullOr(numberSchema), input: numberSchema, output: numberSchema, reasoning: nullOr(numberSchema) })),
  windows: nullOr(arrayOf(objectOf<UsageWindow>({ minutes: nullOr(numberSchema), limit: nullOr(stringSchema), usedPercent: numberSchema, resetsAt: nullOr(numberSchema) }))),
  limit: nullOr(objectOf<NonNullable<ContextDetails['limit']>>({ kind: oneOf('usage', 'throttle'), resetsAt: nullOr(numberSchema) })),
});

/** The context meter's details for the page's current session, read once on request, with the limit it is stopped at; 409 with why not. */
export const CONTEXT_DETAILS: Route<SessionRead, { details: ContextDetails }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}context-details`,
  input: sessionRead,
  response: objectOf<{ details: ContextDetails }>({ details }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: CONTEXT_DETAILS_MS,
};

/** The slash commands the page's current session offers, for the composer's list: the built-ins, then its skills. It only reads. */
export const COMMANDS: Route<SessionRead, { commands: SlashCommand[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}commands`,
  input: sessionRead,
  response: objectOf<{ commands: SlashCommand[] }>({ commands: arrayOf(objectOf<SlashCommand>({ name: stringSchema, description: stringSchema })) }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

/** A slash command a session offers: a built-in or one of its skills, without its slash. */
export interface SlashCommand {
  name: string;
  description: string;
}

/**
 * A terminal prompt the harness's `TerminalPrompts` reads from its own screen for the page to display.
 */
export interface ScreenPrompt {
  /** A hash of the prompt's lines, which a key names, so a key goes only to the prompt the operator saw. */
  id: string;
  /** The prompt as the terminal draws it, from below the rule above it to the screen's last line, trailing blank lines left out. */
  lines: string[];
  /**
   * Options and digit keys the harness reads from its screen. It can supply positional keys for unnumbered choices
   * and omits options that require text entry.
   */
  options: Array<{ key: string; label: string; selected: boolean }>;
  /** The harness read a tab strip on its screen where → moves to the next question or to Submit. */
  next: boolean;
}

/** Background work a session's turn left running: subagents, shell commands and every other kind of task. */
export interface BackgroundCounts {
  agents: number;
  shells: number;
  other: number;
}

/**
 * A session's context size as the server reads it: `used` tokens in its latest request; `window` the model's context window, null when not
 * known; `model` the model that answered, null when not known.
 */
export interface ContextView {
  readonly used: number;
  readonly window: number | null;
  readonly model: string | null;
}

/** The latest request's tokens by kind; together they make its size. Codex reports no cache write. */
export interface ContextParts {
  readonly cacheRead: number;
  readonly cacheWrite: number | null;
  readonly input: number;
  readonly output: number;
  /** Codex's reasoning tokens, part of `output`; null for Claude. */
  readonly reasoning: number | null;
}

/** A plan usage window: its length in minutes, null when not reported, the limit it belongs to when not the default, the share used and its reset. */
export interface UsageWindow {
  minutes: number | null;
  limit: string | null;
  usedPercent: number;
  resetsAt: number | null;
}

/**
 * The context meter's details as a harness reads them: the latest request's tokens by kind, null when not known, and the plan usage
 * windows, null when Volant Code does not read plan usage and empty when none have been reported.
 */
export interface HarnessContextDetails {
  readonly harness: string;
  readonly parts: ContextParts | null;
  readonly windows: readonly Readonly<UsageWindow>[] | null;
}
