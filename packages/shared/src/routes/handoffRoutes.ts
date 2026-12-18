// A handoff to another harness, which the model selector picks: the size of the selected work item's conversation against each harness and
// model it may continue on, and the handoff itself, which stops its session and starts one on the chosen harness that reads the conversation first.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, SEND_TRY_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, nullOr, numberSchema, objectOf, opIdSchema, recordOf, stringSchema, textUpTo } from './schema.js';
import { levelSchema } from './newSessionRoutes.js';
import { sessionModeSchema } from '../sessionMode.js';
import type { SessionMode } from '../sessionMode.js';
import type { BackgroundCounts } from './sessionRoutes.js';

/** A harness and model the conversation may continue on, with what the dialog says of its size against the model's context window. */
export interface HandoffTarget {
  /** What the dialog's choice holds for it. */
  readonly id: string;
  readonly harness: string;
  readonly harnessLabel: string;
  readonly model: string;
  readonly modelLabel: string;
  /** The part the new session reads first, in tokens, the note counted; absent from an earlier build, which does not count the note. */
  readonly readTokens?: number;
  /** Whether the part of the conversation the new session reads first fits the model's context window with the margin kept for its work. */
  readonly fits: boolean;
  /** The size against the window, as the dialog shows it. */
  readonly text: string;
}

/** The conversation's size (the whole file), and each target, grouped by harness in registration order; `chosen` is the target chosen at first, null with none. */
export interface HandoffPreview {
  readonly messages: number;
  readonly tokens: number;
  readonly targets: readonly HandoffTarget[];
  readonly chosen: string | null;
  /** By harness, the permission mode a handoff that names none starts the new session in; absent from an earlier build. */
  readonly permissionModes?: Readonly<Record<string, string>>;
  /** What the preview was read from, which a handoff names so the server refuses one whose work item changed since; absent from an earlier build. */
  readonly revision?: string;
  /** The sessions a handoff stops, with the background work each ends; absent from an earlier build. */
  readonly stops?: readonly HandoffStop[];
}

/** A session a handoff stops: its name as the page shows it and the background work it ends, null with none. */
export interface HandoffStop {
  readonly sessionId: string;
  readonly name: string;
  readonly background: BackgroundCounts | null;
}

const target = objectOf<HandoffTarget>({ id: stringSchema, harness: stringSchema, harnessLabel: stringSchema, model: stringSchema, modelLabel: stringSchema, readTokens: absentOr(integerSchema), fits: booleanSchema, text: stringSchema });

/**
 * What a handoff would carry from the work item the page shows, `note` counted in the part read first, and where it fits: each installed harness but its latest
 * session's, with each of its models. 403 with no selection, 409 for a stale `scopeGen` and with why it cannot continue, such as a transcript
 * that cannot be read.
 */
export const HANDOFF_PREVIEW: Route<{ scopeGen: number; note?: string | null }, HandoffPreview> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}handoff-preview`,
  input: expecting('Expected {pageKey, scopeGen, note?}.', objectOf<{ scopeGen: number; note?: string | null }>({ scopeGen: numberSchema, note: absentOr(nullOr(textUpTo(MAX_MESSAGE_CHARS))) })),
  response: objectOf<HandoffPreview>({
    messages: integerSchema,
    tokens: integerSchema,
    targets: arrayOf(target),
    chosen: nullOr(stringSchema),
    permissionModes: absentOr(recordOf(stringSchema)),
    revision: absentOr(stringSchema),
    stops: absentOr(arrayOf(objectOf<HandoffStop>({ sessionId: stringSchema, name: stringSchema, background: nullOr(objectOf<BackgroundCounts>({ agents: integerSchema, shells: integerSchema, other: integerSchema })) }))),
  }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

export type Handoff = {
  scopeGen: number;
  /** The dialog's operation ID, the same for its retries, so the server starts one session. */
  opId: string;
  harness: string;
  model: string;
  /** The operator's note, added after the new session's instruction; null or left out for none. */
  note?: string | null;
  /** The effort, speed and mode the new session starts with, as a new session in the work item takes them; each left out for the one it inherits. */
  effort?: string;
  speed?: string;
  mode?: SessionMode;
  /** The permission mode the new session starts in, one its harness lists; left out for the one the server gives it. */
  permissionMode?: string;
  /** The preview's `revision` the page showed; the server refuses a handoff whose work item changed since. */
  revision?: string;
};

/**
 * A handoff of the work item the page shows: writes its conversation's messages and tool calls to a file in its artifact folder, stops its
 * session as Stop does, and starts a session on `harness` with `model` whose first message reads the file, then shows it. 409 for a
 * stale `scopeGen`, a harness or model not offered, a conversation whose part read first does not fit, and with the server's refusal. A repeated `opId` of the
 * same sign-in answers the first session; the page sends it again while the server waits for the stop.
 */
export const HANDOFF: Route<Handoff, { workItemId: number; sessionId: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}handoff`,
  input: expecting(
    'Expected {pageKey, scopeGen, opId, harness, model, note?, effort?, speed?, mode?, permissionMode?, revision?}.',
    objectOf<Handoff>({ scopeGen: numberSchema, opId: opIdSchema, harness: stringSchema, model: stringSchema, note: absentOr(nullOr(textUpTo(MAX_MESSAGE_CHARS))), effort: levelSchema, speed: levelSchema, mode: absentOr(sessionModeSchema), permissionMode: absentOr(stringSchema), revision: absentOr(stringSchema) }),
  ),
  response: objectOf<{ workItemId: number; sessionId: string }>({ workItemId: numberSchema, sessionId: stringSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: SEND_TRY_MS,
};
