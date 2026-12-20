import { modelPreferenceSchema, modelProviderSchema, modelRefSchema, shownModelSchema } from '../models.js';
import type { ModelPreference, ModelProvider, ModelRef, ShownModel } from '../models.js';
import { HARNESS_STATUSES } from '../harnessStatus.js';
import type { HarnessStatus } from '../harnessStatus.js';
// The New session form's routes: the harnesses a session can start in, the folders it can run in, a new session or task, and a
// schedule run now.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, SEND_TRY_MS } from './route.js';
import { MAX_UPLOAD_BYTES } from './sessionInputRoutes.js';
import type { Route } from './route.js';
import type { Schema } from './schema.js';
import { sessionModeSchema } from '../sessionMode.js';
import type { SessionMode } from '../sessionMode.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, recordOf, stringSchema, textUpTo, trueSchema } from './schema.js';

/** The harnesses whose CLI the server finds, in its order, with each one's configured model and the form's model choices. */
export interface HarnessList {
  sessionFiles?: boolean;
  defaultHarness: string;
  harnesses: HarnessDescriptor[];
  models: Record<string, string>;
  modelChoices: Record<string, ModelOption[]>;
  /** For each harness whose modes switch, the mode its setting gives new sessions, which the form's Mode select starts at; null for any other. */
  modes: Record<string, { default: SessionMode } | null>;
  /** Why no harness is offered, when none is installed. */
  error?: string;
  /** An offered harness's warning, such as a Signed out one's; absent from an earlier build. */
  warnings?: Record<string, string>;
  /** Why each registered harness that is not offered is not; absent from an earlier build. */
  unavailable?: Record<string, string>;
  /** Each offered harness's status, so the form falls back to a Ready one; absent from an earlier build. */
  statuses?: Record<string, HarnessStatus>;
  /** Each offered harness's model list with Models shown applied, for the model selector; absent from an earlier build and before detection read one. */
  lists?: Record<string, { ownProvider?: string; providers: ModelProvider[]; models: ShownModel[] }>;
  /** Each offered harness's model, effort and speed in Settings, which a start that chooses none runs with; absent from an earlier build. */
  defaults?: Record<string, ModelPreference>;
  /** Whether the selectors offer the effort levels above High (`ui.extremeEffort`); absent from an earlier build, which offers none. */
  extremeEffort?: boolean;
}

export const HARNESS_LIST: Route<Record<string, never>, HarnessList> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}harnesses`,
  input: { parse: () => ({ value: {} }) },
  response: objectOf<HarnessList>({
    sessionFiles: absentOr(booleanSchema),
    defaultHarness: stringSchema,
    harnesses: arrayOf(objectOf<HarnessDescriptor>({ id: stringSchema, label: stringSchema, icon: stringSchema, color: absentOr(objectOf({ dark: stringSchema, light: stringSchema })), permissions: absentOr(objectOf({ modes: arrayOf(stringSchema), default: stringSchema })) })),
    models: recordOf(stringSchema),
    modelChoices: recordOf(arrayOf(objectOf<ModelOption>({ id: stringSchema, label: stringSchema }))),
    modes: recordOf(nullOr(objectOf<{ default: SessionMode }>({ default: sessionModeSchema }))),
    error: absentOr(stringSchema),
    warnings: absentOr(recordOf(stringSchema)),
    unavailable: absentOr(recordOf(stringSchema)),
    statuses: absentOr(recordOf(oneOf(...HARNESS_STATUSES))),
    lists: absentOr(recordOf(objectOf<NonNullable<HarnessList['lists']>[string]>({ ownProvider: absentOr(stringSchema), providers: arrayOf(modelProviderSchema), models: arrayOf(shownModelSchema) }))),
    defaults: absentOr(recordOf(modelPreferenceSchema)),
    extremeEffort: absentOr(booleanSchema),
  }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The starting places of the New session form's folder list and the page's folder browser. */
export interface FolderPlaces {
  /** The folders new work was last created in, newest first. */
  recent: string[];
  /** The repositories in settings whose folders exist. */
  repos: Array<{ name: string; folder: string }>;
  /** The worktrees of work items that are not done. */
  worktrees: string[];
  /** On this computer's page only: the home folder, then each drive or the file system's root. */
  computer: string[];
}

/** A folder's subfolders as the page's folder browser lists them. */
export interface FolderListing {
  /** The folder's canonical path. */
  path: string;
  /** Its parent, or null at a drive's root or, on a paired device, at the top of an allowed folder. */
  parent: string | null;
  folders: { name: string; path: string }[];
  /** Whether more subfolders were left out than the server lists. */
  more: boolean;
}

const strings = arrayOf(stringSchema);
const places = objectOf<FolderPlaces>({ recent: strings, repos: arrayOf(objectOf<{ name: string; folder: string }>({ name: stringSchema, folder: stringSchema })), worktrees: strings, computer: strings });
const listing = objectOf<FolderListing>({ path: stringSchema, parent: nullOr(stringSchema), folders: arrayOf(objectOf({ name: stringSchema, path: stringSchema })), more: booleanSchema });

/**
 * Without `path`, the starting places; with one, its subfolders, or 400 with why the folder cannot be used. A paired device's page reaches only
 * the recent folders, listed repositories and worktrees.
 */
export const FOLDERS: Route<{ path: string | null; project?: string }, FolderPlaces | FolderListing> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-folders`,
  input: expecting(
    'Expected {pageKey, path?, project?}.',
    objectOf<{ path: string | null; project?: string }>({ path: { parse: (value) => (value === undefined || value === null ? { value: null } : stringSchema.parse(value)) }, project: absentOr(stringSchema) }),
  ),
  response: { parse: (value) => (isObject(value) && 'path' in value ? listing.parse(value) : places.parse(value)) },
  access: { localOnly: false, scope: 'page', project: { inProject: 'project' } },
  timeoutMs: COMMAND_MS,
};

/** A model chosen for a new session: a name of up to 200 characters, or null, also when left out, for its harness's configured one. */
const modelSchema: Schema<string | null> = { parse: (value) => (value === undefined || value === null ? { value: null } : typeof value === 'string' && value.trim() !== '' && value.length <= 200 ? { value } : { error: 'Expected a model.' }) };

/** An effort or speed chosen for a new session: a name of up to 40 characters; absent, also when null, for the inherited one. */
export const levelSchema: Schema<string | undefined> = { parse: (value) => (value === undefined || value === null ? { value: undefined } : typeof value === 'string' && value.trim() !== '' && value.length <= 40 ? { value } : { error: 'Expected an effort or speed.' }) };

export const MAX_SESSION_FILE_BYTES = MAX_UPLOAD_BYTES;
export const MAX_SESSION_FILES = 10;
const MAX_ENCODED_FILES = 4 * Math.ceil(MAX_SESSION_FILE_BYTES / 3) + 4 * MAX_SESSION_FILES;
/** JSON overhead for the command fields plus the base64 file bodies. */
export const SESSION_FILE_BODY_LIMIT = MAX_ENCODED_FILES + 1024 * 1024;

export interface SessionFile {
  name: string;
  base64: string;
}

/** Files sent with a first message: at most 10, together at most 10 MB. */
export const sessionFilesSchema: Schema<SessionFile[]> = {
  parse(value) {
    if (!Array.isArray(value) || value.length > MAX_SESSION_FILES) return { error: 'A message takes at most 10 files.' };

    const parsed = arrayOf(objectOf<SessionFile>({ name: textUpTo(255), base64: textUpTo(MAX_ENCODED_FILES) })).parse(value);

    if ('error' in parsed) return parsed;
    return parsed.value.reduce((sum, file) => sum + file.base64.length, 0) > MAX_ENCODED_FILES
      ? { error: 'Files in the first message must total at most 10 MB.' }
      : parsed;
  },
};

export type NewSession = {
  files?: SessionFile[];
  /** The form's operation ID, the same for its retries, so the server creates once. */
  opId: string;
  folder: string;
  harness: string;
  /** A model of the harness's, or null for its configured one. */
  model: string | null;
  /** The first message; none when left out. */
  prompt?: string;
  /** The mode of its session, for a harness whose modes switch; left out for its setting's. */
  mode?: SessionMode;
  /** The operator’s override for this session only. */
  permissionMode?: string;
  /** The effort and speed of `model`; left out for the inherited ones. */
  effort?: string;
  speed?: string;
  /** The model as chosen, which wins over `model` on a build that reads it: a pinned ID or its family's newest. */
  modelRef?: ModelRef;
  /** The project the work is made in; the page's first project when left out. */
  project?: string;
};

export interface NewSessionMade {
  workItemId: number;
  folder: string;
}

/**
 * A standalone session that starts at once; the work item opens on the page. 400
 * for a folder the page may not use, a harness that is not registered or a mode its harness does not switch to, 409 with the server's refusal. A repeated `opId` of the same sign-in, also
 * after a reconnect or a server restart, answers the first success, and 409 with other fields.
 */
export const NEW_SESSION: Route<NewSession, NewSessionMade> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-new-session`,
  input: expecting(
    'Expected {opId, folder, harness, model?, modelRef?, effort?, speed?, prompt?, mode?, permissionMode?, files?, project?}.',
    objectOf<NewSession>({
      opId: opIdSchema,
      folder: stringSchema,
      harness: stringSchema,
      model: modelSchema,
      prompt: { parse: (value) => (value === undefined || value === null ? { value: undefined } : textUpTo(MAX_MESSAGE_CHARS).parse(value)) },
      mode: absentOr(sessionModeSchema), permissionMode: absentOr(stringSchema),
      effort: levelSchema,
      speed: levelSchema,
      modelRef: absentOr(modelRefSchema),
      project: absentOr(stringSchema),
      files: absentOr(sessionFilesSchema),
    }),
  ),
  response: objectOf<NewSessionMade>({ workItemId: numberSchema, folder: stringSchema }),
  access: { localOnly: false, scope: 'page', project: { inProject: 'project' } },
  timeoutMs: COMMAND_MS,
};

/**
 * How long New session in this work item… waits for the sessions in a turn it stopped to end: a stop can wait behind a start for the start's
 * deadline (120 s) and then run to its own (60 s); the page keeps sending it while the server waits.
 */
export const ITEM_SESSION_STOP_MS = 190_000;

export type ItemSession = {
  files?: SessionFile[];
  scopeGen: number;
  /** The draft's operation ID, the same for its retries, so the server starts one session. */
  opId: string;
  /** The first message, the new session's prompt. */
  text: string;
  /** A registered harness; the work item's latest session's when left out. */
  harness?: string;
  /** A model of `harness`'s, which needs `harness`; null or left out for the model the session would start with otherwise. */
  model?: string | null;
  /** The new session's mode, for a harness whose modes switch; left out for its setting's. */
  mode?: SessionMode;
  /** The operator’s override for this session only. */
  permissionMode?: string;
  /** The effort and speed of the session's model; left out for the inherited ones. */
  effort?: string;
  speed?: string;
  /** The model as chosen, which wins over `model` on a build that reads it, and needs `harness` too. */
  modelRef?: ModelRef;
};

/**
 * New session in this work item…: starts a new session of the work item the page shows, never one the page names, with `text` as its prompt, and
 * shows it; its earlier sessions stay listed, read-only. 400 for empty text, a harness that is not registered or a model without a harness,
 * 403 with no selection, 409 for a stale `scopeGen` and with the server's refusal. A repeated `opId` of the same sign-in, also after a reconnect
 * or a server restart, answers the first session while the page shows its work item and sends the same text, harness and model; 409 when it does not.
 */
export const PAGE_SESSION: Route<ItemSession, { workItemId: number; sessionId: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-session`,
  input: expecting(
    'Expected {pageKey, scopeGen, opId, text, harness?, model?, modelRef?, effort?, speed?, mode?, permissionMode?, files?}.',
    objectOf<ItemSession>({ scopeGen: numberSchema, opId: opIdSchema, text: textUpTo(MAX_MESSAGE_CHARS), harness: absentOr(stringSchema), model: absentOr(modelSchema), mode: absentOr(sessionModeSchema), permissionMode: absentOr(stringSchema), effort: levelSchema, speed: levelSchema, modelRef: absentOr(modelRefSchema), files: absentOr(sessionFilesSchema) }),
  ),
  response: objectOf<{ workItemId: number; sessionId: string }>({ workItemId: numberSchema, sessionId: stringSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: SEND_TRY_MS,
};

/** Runs a schedule the list header offers now; its run opens on the page. 400 for another schedule, 409 with the server's refusal; a repeated `opId` answers the first success. */
export const SCHEDULE_RUN: Route<{ opId: string; schedule: string }, { done: true; workItemId: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-adhoc`,
  input: expecting('Expected {pageKey, opId, schedule}.', objectOf({ opId: opIdSchema, schedule: stringSchema })),
  response: objectOf<{ done: true; workItemId: number }>({ done: trueSchema, workItemId: numberSchema }),
  access: { localOnly: false, scope: 'page', project: { schedule: 'schedule' } },
  timeoutMs: COMMAND_MS,
};

/** A harness's mark is SVG path data in a 24 by 24 box. Without theme colors it takes the text color. */
export interface HarnessDescriptor {
  permissions?: { modes: readonly string[]; default: string };
  id: string;
  label: string;
  icon: string;
  color?: { light: string; dark: string };
}

/** A model the New session form's Model list offers: what is sent, and what it shows. */
export interface ModelOption {
  id: string;
  label: string;
}
