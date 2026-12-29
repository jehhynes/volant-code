// The control port's routes, which sessions' report commands, Codex's session-start hook, the terminal holder and the
// CLI call with the bearer token from server.json, each declared once with its input and answer. Only `/server` answers without the token.
import type { ServerIdentity } from '../folders/serverRecord.js';
import type { Registry } from '../registry.js';
import { canonicalReport, reportInput } from '../reports/reportArgs.js';
import type { ReportCommand } from '../reports/reportArgs.js';
import type { ControlRoute } from './route.js';
import { arrayOf, absentOr, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';
import { DEVICES, PAIR } from './deviceRoutes.js';
import type { DeviceView, Pairing } from './deviceRoutes.js';
import type { HeldView } from './heldRoutes.js';
import { issuesSchema, SETTINGS_SAVE } from './settingsRoutes.js';
import type { SettingsSaved } from './settingsRoutes.js';
import type { Issue } from '../settings/issue.js';
import { sessionModeSchema } from '../sessionMode.js';
import type { SessionMode } from '../sessionMode.js';

/** A report the server takes at `/report`: its session, its kind and the arguments its tool declares. */
export type ReportBody = { sessionId: string; kind: string } & Record<string, unknown>;

/**
 * A terminal the terminal holder lists, joined with the store by its owner data's session when the server reads it.
 */
export interface HeldSession {
  /** The ID the holder holds the terminal under. */
  terminal: string;
  /** The Volant Code session the terminal belongs to, from its owner data; the terminal's own ID for one spawned without owner data. */
  session: string;
  /** The terminal's part in its session, from its owner data: `agent` for the session's own process, `console` for a client of it; null without owner data. */
  role: string | null;
  label: string;
  /** The session's work item, from the store, else from the holder's owner data. */
  workItemId: number | null;
  /** The work item's key, `<source> <source key>`, from the store, else from the holder's owner data. */
  key: string | null;
  /** The agent's own session ID, such as Claude's session ID or a Codex thread ID: the store's current one, else the holder's owner data's. */
  nativeSessionId: string | null;
  cwd: string;
  /** The session's state for an active session of the store, else the holder's own: `live` or `exited`. */
  state: string;
  /** The last input or output, or the start when there was none. */
  idleSince: number;
  memoryBytes: number | null;
  clients: number;
  exitedAt: number | null;
  exitCode: number | null;
  /** A live process no active session of the store holds. */
  orphan: boolean;
}

const token = { localOnly: true, control: 'token', scope: 'none' } as const;
/** A body the route does not read: any JSON, an empty body included. */
const anything: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };
const nonEmpty: Schema<string> = { parse: (value) => (typeof value === 'string' && value !== '' ? { value } : { error: 'Expected text.' }) };
/** The caller's variables a report command sends, by which the session's harness tells whether the caller is the session it started. */
export type CallerEnvironment = Readonly<Record<string, string>>;
const environmentSchema: Schema<CallerEnvironment> = {
  parse: (value) => (value === undefined ? { value: {} } : isObject(value) && Object.values(value).every((one) => typeof one === 'string') ? { value: value as CallerEnvironment } : { error: 'Expected the variables as text.' }),
};
/** The caller's variables in a body; none when it names none or names them wrongly. */
const environmentOf = (body: unknown): CallerEnvironment => {
  const parsed = environmentSchema.parse(isObject(body) ? body['environment'] : undefined);

  return 'value' in parsed ? parsed.value : {};
};
const identitySchema = objectOf<ServerIdentity>({ server: stringSchema, protocol: numberSchema, version: stringSchema, pid: numberSchema });

/** The server's identity, without the token, so a client can tell a Volant Code server on the recorded port. */
export const SERVER: ControlRoute<Record<string, never>, ServerIdentity, 'GET'> = { method: 'GET', path: '/server', input: anything, response: identitySchema, access: { localOnly: true, control: 'none', scope: 'none' } };

/** The server's identity, with the token, which a client checks before it trusts the record. */
export const STATUS: ControlRoute<Record<string, never>, ServerIdentity, 'GET'> = { method: 'GET', path: '/status', input: anything, response: identitySchema, access: token };

/** Stops the server, answering before it stops. */
export const SHUTDOWN: ControlRoute<Record<string, never>, { stopping: true }, 'POST'> = {
  method: 'POST',
  path: '/shutdown',
  input: anything,
  response: objectOf<{ stopping: true }>({ stopping: trueSchema }),
  access: token,
  lifecycle: true,
};

/** `server.js restart`: restarts the server onto the installed build once it is quiet, with `path` as its PATH, else its own; 409 with why not. */
export const RESTART: ControlRoute<{ path?: string }, { build: string; installed: string; waiting: string | null }, 'POST'> = {
  method: 'POST',
  path: '/restart',
  input: objectOf<{ path?: string }>({ path: absentOr(stringSchema) }),
  response: objectOf<{ build: string; installed: string; waiting: string | null }>({ build: stringSchema, installed: stringSchema, waiting: nullOr(stringSchema) }),
  access: token,
  lifecycle: true,
};

/** `server.js web`: a one-time link to the web page, on its fixed port, with a notice when the page does not listen there. */
export const PAGE_LINK: ControlRoute<Record<string, never>, { url: string; notice?: string }, 'POST'> = {
  method: 'POST',
  path: '/page/link',
  input: anything,
  response: objectOf<{ url: string; notice?: string }>({ url: stringSchema, notice: absentOr(stringSchema) }),
  access: token,
};

/**
 * The tray's Open Volant Code: a one-time link to this computer's page on its fixed port, which takes the browser on to the page at this
 * computer's tailnet name, signed in, while Tailscale names it, and otherwise signs it in here, keeping a sign-in it holds either way.
 */
export const PAGE_OPEN_LINK: ControlRoute<Record<string, never>, { url: string }, 'POST'> = {
  method: 'POST',
  path: '/page/open-link',
  input: anything,
  response: objectOf<{ url: string }>({ url: stringSchema }),
  access: token,
};

/** `server.js web pair`: as the page's `page-pair`. */
export const PAGE_PAIR: ControlRoute<Record<string, never>, Pairing, 'POST'> = { method: 'POST', path: '/page/pair', input: anything, response: PAIR.response, access: token };

/** `server.js web devices`: as the page's `page-devices`, with no device current. */
export const PAGE_DEVICES: ControlRoute<Record<string, never>, { devices: DeviceView[] }, 'POST'> = { method: 'POST', path: '/page/devices', input: anything, response: DEVICES.response, access: token };

const deviceId: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{8}$/i.test(value) ? { value } : { error: 'Expected a device ID.' }) };

/** `server.js web revoke`: signs every device out and ends the open pages, or with `id` that device only; 404 for an ID no sign-in has. */
export const PAGE_REVOKE: ControlRoute<{ id?: string }, { revoked: number }, 'POST'> = {
  method: 'POST',
  path: '/page/revoke',
  input: expecting('Expected {id}, a device ID of 8 hex characters.', objectOf<{ id?: string }>({ id: absentOr(deviceId) })),
  response: objectOf<{ revoked: number }>({ revoked: numberSchema }),
  access: token,
};

/** Codex's session-start hook: a client resumed the thread with this native session ID; `followed` whether a session has that ID. */
export const SESSION_START: ControlRoute<{ nativeSessionId: string }, { followed: boolean }, 'POST'> = {
  method: 'POST',
  path: '/session-start',
  input: expecting('Expected {nativeSessionId}.', objectOf<{ nativeSessionId: string }>({ nativeSessionId: stringSchema })),
  response: objectOf<{ followed: boolean }>({ followed: booleanSchema }),
  access: token,
};

/** The caller of a session command: the session it runs as, the credential its shell holds, and the variables its harness reads. */
export type SessionCaller = { sessionId: string; credential: string | null; environment: CallerEnvironment };

/** A session command's body: its caller and the command's own fields, which `fields` reads; an error when it names no session. */
function sessionCommand<I>(usage: string, fields: (body: Record<string, unknown>) => I | null): Schema<SessionCaller & I> {
  return {
    parse: (body) => {
      const own = isObject(body) && typeof body['sessionId'] === 'string' && body['sessionId'] !== '' ? fields(body) : null;

      return own === null || !isObject(body)
        ? { error: usage }
        : { value: { ...own, sessionId: body['sessionId'] as string, environment: environmentOf(body), credential: typeof body['credential'] === 'string' && body['credential'] !== '' ? body['credential'] : null } };
    },
  };
}

/** When the CLI stops waiting for a command's answer (epoch milliseconds), so work with a paired environment ends in time to answer. */
export type AnswerBy = { answerBy?: number };

/** `answerBy` of a command's body when it is a number; nothing otherwise. */
const answerByOf = (body: Record<string, unknown>): AnswerBy => (typeof body['answerBy'] === 'number' && Number.isFinite(body['answerBy']) ? { answerBy: body['answerBy'] } : {});

/** What `session list` asks for: with `targetEnvironment`, the sessions of the caller's project on that paired environment, by its machine or ID. */
export type SessionList = { targetEnvironment?: string } & AnswerBy;

/**
 * `server.js session list`: one line per live session on this environment the caller may message, then the caller's own child sessions; with
 * `targetEnvironment`, the paired environment's sessions of the caller's project; 409 with why not.
 */
export const SESSION_LIST: ControlRoute<SessionCaller & SessionList, { lines: string[] }, 'POST'> = {
  method: 'POST',
  path: '/session/list',
  input: sessionCommand('Expected {sessionId}, with any targetEnvironment as text.', (body) => {
    const named = body['targetEnvironment'];

    return named === undefined ? answerByOf(body) : typeof named === 'string' && named !== '' ? { targetEnvironment: named, ...answerByOf(body) } : null;
  }),
  response: objectOf<{ lines: string[] }>({ lines: arrayOf(stringSchema) }),
  access: token,
};

/** What `session start` asks for: the first message, and any harness, model, effort, speed and folder named; the caller's or Settings' otherwise. */
/** `worktree`: start in a new worktree from the caller's folder; never with `folder`. */
export type ChildStart = { text: string; name?: string; harness?: string; model?: string; effort?: string; speed?: string; folder?: string; worktree?: true };

/** `server.js session start`: starts a child session of the caller's work item and answers its ID at once; 409 with why not. */
export const CHILD_START: ControlRoute<SessionCaller & ChildStart, { id: string }, 'POST'> = {
  method: 'POST',
  path: '/session/start',
  input: sessionCommand('Expected {sessionId, text}, with any name, harness, model, effort, speed and folder as text, or worktree true without folder.', (body) => {
    const named = ['name', 'harness', 'model', 'effort', 'speed', 'folder'].filter((key) => body[key] !== undefined);
    const worktree = body['worktree'];

    return typeof body['text'] !== 'string' ||
      body['text'].trim() === '' ||
      named.some((key) => typeof body[key] !== 'string' || body[key] === '') ||
      (worktree !== undefined && (worktree !== true || body['folder'] !== undefined))
      ? null
      : { text: body['text'], ...Object.fromEntries(named.map((key) => [key, body[key] as string])), ...(worktree === true ? { worktree: true as const } : {}) };
  }),
  response: objectOf<{ id: string }>({ id: stringSchema }),
  access: token,
};

/**
 * What `session new` asks for: the first message, and any title, harness, model, effort, speed and folder named; the caller's or Settings'
 * otherwise. `mode`: the session's, in a harness that has both; its setting's when left out. With `targetEnvironment`, the work item is made on that paired environment, named by its machine or ID, and `folder` is a path there.
 */
export type NewItemStart = { text: string; title?: string; harness?: string; model?: string; effort?: string; speed?: string; folder?: string; targetEnvironment?: string; mode?: SessionMode } & AnswerBy;

/** What `session new` did: started the session `id` (`<machine>:<id>` on a paired environment), or holds the request for the operator's Allow. */
export type NewItemAnswer = { id: string } | { outcome: 'waiting' };

/** `server.js session new`: makes a work item in the caller's project, starts its session and answers the session's ID; 409 with why not. */
export const NEW_ITEM_START: ControlRoute<SessionCaller & NewItemStart, NewItemAnswer, 'POST'> = {
  method: 'POST',
  path: '/session/new',
  input: sessionCommand('Expected {sessionId, text}, with any title, harness, model, effort, speed, folder and targetEnvironment as text, or mode terminal or structured without targetEnvironment.', (body) => {
    const named = ['title', 'harness', 'model', 'effort', 'speed', 'folder', 'targetEnvironment'].filter((key) => body[key] !== undefined);

    const mode = absentOr(sessionModeSchema).parse(body['mode']);

    return typeof body['text'] !== 'string' || body['text'].trim() === '' || named.some((key) => typeof body[key] !== 'string' || body[key] === '') || 'error' in mode || (mode.value !== undefined && body['targetEnvironment'] !== undefined)
      ? null
      : { text: body['text'], ...Object.fromEntries(named.map((key) => [key, body[key] as string])), ...(mode.value === undefined ? {} : { mode: mode.value }), ...answerByOf(body) };
  }),
  response: { parse: (value) => (isObject(value) && value['outcome'] === 'waiting' ? { value: { outcome: 'waiting' as const } } : objectOf<{ id: string }>({ id: stringSchema }).parse(value)) },
  access: token,
};

/**
 * `server.js session new --environment`: as `NEW_ITEM_START` on its own path, so a server of an earlier build answers 404 rather than making the
 * work item here without the environment it does not read.
 */
export const NEW_ITEM_ELSEWHERE: ControlRoute<SessionCaller & NewItemStart, NewItemAnswer, 'POST'> = { ...NEW_ITEM_START, path: '/session/new-elsewhere' };

/** What `session send` sends: the session it goes to, by its ID or short ID, or `<machine>:<id>` on a paired environment, and the message. */
export type SessionSend = { target: string; text: string } & AnswerBy;

/** What became of a sent message: it started a turn, waits for the running one, or waits for the operator's Allow. */
export type SendOutcome = 'sent' | 'queued' | 'waiting';

/** `server.js session send`: sends a message to a session and answers whether it went now or waits; 409 with why not. */
export const SESSION_SEND: ControlRoute<SessionCaller & SessionSend, { outcome: SendOutcome }, 'POST'> = {
  method: 'POST',
  path: '/session/send',
  input: sessionCommand('Expected {sessionId, target, text}.', (body) =>
    typeof body['target'] !== 'string' || body['target'] === '' || typeof body['text'] !== 'string' || body['text'].trim() === '' ? null : { target: body['target'], text: body['text'], ...answerByOf(body) },
  ),
  response: objectOf<{ outcome: SendOutcome }>({ outcome: oneOf('sent', 'queued', 'waiting') }),
  access: token,
};

/** `session stop`: the caller's child session, by its ID or short ID. */
export type SessionStop = { target: string };

/** `server.js session stop`: stops the caller's child session, ending its process; `already ended` for one that has ended. */
export const SESSION_STOP: ControlRoute<SessionCaller & SessionStop, { outcome: 'stopped' | 'already ended' }, 'POST'> = {
  method: 'POST',
  path: '/session/stop',
  input: sessionCommand('Expected {sessionId, target}.', (body) => (typeof body['target'] !== 'string' || body['target'] === '' ? null : { target: body['target'] })),
  response: objectOf<{ outcome: 'stopped' | 'already ended' }>({ outcome: oneOf('stopped', 'already ended') }),
  access: token,
};

const heldId = expecting('Expected {id}.', objectOf<{ id: string }>({ id: nonEmpty }));

/** What `server.js holder list` reads: the held sessions, the connected holder's `welcome`, the installed holder build and Held sessions' rows. */
export type HolderList = { sessions: HeldSession[]; holder: { protocol: number; build: string; pid: number } | null; installed: string | null; held: HeldView[] };

/** `server.js holder list`: the held sessions, read from the holder again first. */
export const HOLDER_LIST: ControlRoute<Record<string, never>, HolderList, 'POST'> = {
  method: 'POST',
  path: '/holder/list',
  input: anything,
  response: objectOf<HolderList>({
    sessions: arrayOf(viewOf<HeldSession>({ session: stringSchema, state: stringSchema, orphan: booleanSchema })),
    holder: nullOr(viewOf<NonNullable<HolderList['holder']>>({ build: stringSchema, pid: numberSchema })),
    installed: nullOr(stringSchema),
    held: arrayOf(viewOf<HeldView>({ session: stringSchema })),
  }),
  access: token,
};

/** `server.js holder stop`: as Held sessions' `held-stop`. */
export const HOLDER_STOP: ControlRoute<{ id: string }, { stopped: string }, 'POST'> = { method: 'POST', path: '/holder/stop', input: heldId, response: objectOf<{ stopped: string }>({ stopped: stringSchema }), access: token };

/** Restart and resume of a terminal holder from an older build, as the page's `page-holder-restart`. */
export const HOLDER_RESTART_CONTROL: ControlRoute<{ detail: string }, { started: true }, 'POST'> = {
  method: 'POST',
  path: '/holder/restart',
  input: expecting('Expected {detail}.', objectOf<{ detail: string }>({ detail: stringSchema })),
  response: objectOf<{ started: true }>({ started: trueSchema }),
  access: token,
};

/** A report body names a session, a report the server takes at `/report` by its current or earlier name, and that report's arguments. */
export function parseReport(body: unknown, tools: Registry<ReportCommand>): ReportBody | null {
  const kind = isObject(body) ? canonicalReport(String(body['kind'])) : '';
  const entry = isObject(body) ? tools.get(kind) : undefined;

  if (!isObject(body) || typeof body['sessionId'] !== 'string' || entry === undefined) {
    return null;
  }

  const input = reportInput(entry, body);

  return input === null ? null : { ...input, sessionId: body['sessionId'], kind };
}

/** A session's report, with the caller's variables and the report credential its shell holds, which stays out of the report itself. */
export type SessionReport = { report: ReportBody; environment: CallerEnvironment; credential: string | null };

/** A session's report by the reports `tools` holds; 409 with the flow's refusal. */
export function reportRoute(tools: Registry<ReportCommand>): ControlRoute<SessionReport, { recorded: true }, 'POST'> {
  return {
    method: 'POST',
    path: '/report',
    input: {
      parse: (body) => {
        const report = parseReport(body, tools);

        return report === null
          ? { error: 'Expected {sessionId, kind, stage|path|reason|prompt|label and target}.' }
          : { value: { report, environment: environmentOf(body), credential: isObject(body) && typeof body['credential'] === 'string' && body['credential'] !== '' ? body['credential'] : null } };
      },
    },
    response: objectOf<{ recorded: true }>({ recorded: trueSchema }),
    access: token,
  };
}

/** A `{settings}` body, a draft of settings.json, with what `fields` reads beside it. */
function draftBody<I>(expected: string, fields: (body: Record<string, unknown>) => I | null): Schema<{ settings: unknown } & I> {
  return {
    parse: (body) => {
      const own = isObject(body) && 'settings' in body ? fields(body) : null;

      return own === null || !isObject(body) ? { error: expected } : { value: { ...own, settings: body['settings'] } };
    },
  };
}

/** `server.js settings read`: settings.json as it is now, without secrets, and the version a save of a draft made from it names; null for no file. */
export const DRAFT_READ: ControlRoute<Record<string, never>, { settings: unknown; version: string | null }, 'POST'> = {
  method: 'POST',
  path: '/settings/read',
  input: anything,
  response: { parse: (value) => (isObject(value) && 'settings' in value && (value['version'] === null || typeof value['version'] === 'string') ? { value: { settings: value['settings'], version: value['version'] } } : { error: 'Expected {settings, version}.' }) },
  access: token,
};

/** `server.js settings check`: what Settings would report for the draft. */
export const DRAFT_CHECK: ControlRoute<{ settings: unknown }, { issues: Issue[] }, 'POST'> = {
  method: 'POST',
  path: '/settings/check',
  input: draftBody('Expected {settings}.', () => ({})),
  response: objectOf<{ issues: Issue[] }>({ issues: issuesSchema }),
  access: token,
};

/** `server.js settings save`: saves the draft as Settings does; 409 when settings.json changed since `version` or the draft has errors. */
export const DRAFT_SAVE: ControlRoute<{ settings: unknown; version: string | null }, SettingsSaved, 'POST'> = {
  method: 'POST',
  path: '/settings/save',
  input: draftBody('Expected {settings, version}.', ({ version }) => (version === null || typeof version === 'string' ? { version } : null)),
  response: SETTINGS_SAVE.response,
  access: token,
};

/** A ticket `source check` lists: `other` for one the source reads that is neither the operator's nor in the pool. */
export type DraftTicket = { ref: string; title: string; url: string; state: 'assigned' | 'pool' | 'other' };

/** `server.js source check`: the tickets the draft's source `name` reads now, storing nothing; 409 with why it cannot. */
export const SOURCE_CHECK: ControlRoute<{ settings: unknown; name: string }, { tickets: DraftTicket[] }, 'POST'> = {
  method: 'POST',
  path: '/source/check',
  input: draftBody('Expected {settings, name}.', ({ name }) => (typeof name === 'string' && name !== '' ? { name } : null)),
  response: objectOf<{ tickets: DraftTicket[] }>({ tickets: arrayOf(objectOf<DraftTicket>({ ref: stringSchema, title: stringSchema, url: stringSchema, state: oneOf('assigned', 'pool', 'other') })) }),
  access: token,
};

/** `server.js plugin reload`: imports each plugin's module changed since, as Settings' Reload does; `problem` is why plugin `id` does not run then, or null. */
export const PLUGIN_LOAD: ControlRoute<{ id: string }, { problem: string | null }, 'POST'> = {
  method: 'POST',
  path: '/plugin/reload',
  input: expecting('Expected {id}.', objectOf<{ id: string }>({ id: nonEmpty })),
  response: objectOf<{ problem: string | null }>({ problem: nullOr(stringSchema) }),
  access: token,
};
