// The link between environments (docs/multi-environment.md § The link between servers): the routes either side of a pairing calls on the other through
// `tailscale serve`, and the page's local-only commands that pair environments, list the pairings and end them.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { protocolSchema } from './pageRoutes.js';
import type { Protocol } from './pageRoutes.js';
import { absentOr, arrayOf, booleanSchema, expecting, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** An environment's page address as the operator typed it, as an origin: `https://` and a host name with no port, path or query; null otherwise. */
export function environmentAddress(typed: string): string | null {
  try {
    const url = new URL(typed.trim().includes('://') ? typed.trim() : `https://${typed.trim()}`);

    return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && url.search === '' && url.hash === '' && (url.pathname === '/' || url.pathname === '/page/' || url.pathname === '/page') ? url.origin : null;
  } catch {
    return null;
  }
}

/** A link route's body: at most this many bytes. */
export const LINK_BODY_BYTES = 16 * 1024;
/** How long a server waits for a link route's answer. */
export const LINK_TIMEOUT_MS = 15_000;

/** Text of at most `max` characters, not empty. */
const textOf = (max: number): Schema<string> => ({ parse: (value) => (typeof value === 'string' && value !== '' && value.length <= max ? { value } : { error: `Expected text of 1 to ${max} characters.` }) });
const id = textOf(100);
const hex64: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? { value } : { error: 'Expected 64 hex characters.' }) };

/**
 * `POST /v1/link/pair`: another environment exchanges a link code this environment gave out for one pairing that works both ways. It sends the
 * token this environment will present to it; the answer carries the token it will present here and the pairing's secret.
 */
export interface LinkPairInput {
  code: string;
  /** The pairing environment's ID. */
  environment: string;
  /** The ID of the environment it expects to pair with, such as a project's `managedBy.id`; absent for any. */
  manager?: string | undefined;
  /** The token this environment will present to the caller; absent from a build before `pair-both`, which is refused. */
  token?: string | undefined;
  protocol: Protocol;
}

export interface LinkPaired {
  environment: string;
  protocol: Protocol;
  token: string;
  secret: string;
}

export const LINK_PAIR = {
  method: 'POST',
  path: '/v1/link/pair',
  input: objectOf<LinkPairInput>({ code: textOf(20), environment: id, manager: absentOr(id), token: absentOr(hex64), protocol: protocolSchema }),
  response: objectOf<LinkPaired>({ environment: stringSchema, protocol: protocolSchema, token: hex64, secret: hex64 }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkPairInput, LinkPaired, 'POST'>;

/** `POST /v1/link/challenge`: one side of a pairing asks the other to prove it holds the pairing's secret, before it sends its token. */
export interface LinkChallengeInput {
  /** The environment that asks. */
  environment: string;
  /** The environment asked to prove, the one that answers. The names date from one-way pairing; the proof keeps them in this order. */
  manager: string;
  /** 32 random bytes, hex, new for each challenge. */
  nonce: string;
  protocol: Protocol;
}

export interface LinkProof {
  protocol: Protocol;
  /** `linkProof` of the challenge, hex. */
  proof: string;
}

export const LINK_CHALLENGE = {
  method: 'POST',
  path: '/v1/link/challenge',
  input: objectOf<LinkChallengeInput>({ environment: id, manager: id, nonce: hex64, protocol: protocolSchema }),
  response: objectOf<LinkProof>({ protocol: protocolSchema, proof: hex64 }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkChallengeInput, LinkProof, 'POST'>;

/** `POST /v1/link/notice`: the sending environment handles the ticket's current assignment `key`. */
export interface NoticeInput {
  token: string;
  requestId: string;
  project: string;
  source: string;
  sourceKey: string;
  url: string;
  key: string;
  protocol: Protocol;
}

/**
 * What the managing environment did with a notice: `applied`, it makes no duplicate work for the assignment; `refused`, with why, as when its
 * own work item for the ticket has started; `stale`, the assignment is no longer the ticket's current one, so nothing changed.
 */
export type NoticeAnswer = { answer: 'applied' } | { answer: 'refused'; reason: string } | { answer: 'stale' };

export const noticeAnswerSchema: Schema<NoticeAnswer> = {
  parse(value) {
    const kind = objectOf<{ answer: NoticeAnswer['answer'] }>({ answer: oneOf('applied', 'refused', 'stale') }).parse(value);

    if ('error' in kind) {
      return kind;
    }

    if (kind.value.answer !== 'refused') {
      return { value: { answer: kind.value.answer } };
    }

    const reason = objectOf<{ answer: 'refused'; reason: string }>({ answer: oneOf('refused'), reason: stringSchema }).parse(value);

    return 'error' in reason ? reason : { value: reason.value };
  },
};

export const LINK_NOTICE = {
  method: 'POST',
  path: '/v1/link/notice',
  input: objectOf<NoticeInput>({ token: hex64, requestId: textOf(100), project: textOf(100), source: textOf(100), sourceKey: textOf(500), url: textOf(2000), key: textOf(500), protocol: protocolSchema }),
  response: noticeAnswerSchema,
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<NoticeInput, NoticeAnswer, 'POST'>;

const deviceId: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{8}$/.test(value) ? { value } : { error: 'Expected a device ID.' }) };

/**
 * `POST /v1/link/pair-code`: an environment paired with this one asks for a device pairing code for one of its devices, `device` its ID in
 * that environment's Devices; answered only while this environment's `web.autoPair` is on.
 */
export interface LinkPairCodeInput {
  token: string;
  /** This environment's ID, as the caller's pairing names it. */
  manager: string;
  device: string;
  protocol: Protocol;
}

export const LINK_PAIR_CODE = {
  method: 'POST',
  path: '/v1/link/pair-code',
  input: objectOf<LinkPairCodeInput>({ token: hex64, manager: id, device: deviceId, protocol: protocolSchema }),
  response: objectOf<{ code: string; expiresAt: number }>({ code: stringSchema, expiresAt: numberSchema }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkPairCodeInput, { code: string; expiresAt: number }, 'POST'>;

/** `POST /v1/link/devices`: an environment that gave sign-ins through this one's relay asks whether each of those devices is still on here. */
export interface LinkDevicesInput {
  token: string;
  /** Device IDs in this environment's Devices. */
  devices: string[];
  protocol: Protocol;
}

/** A device's state in Devices: turned on, turned off, or no sign-in has its ID. */
export type RelayedDeviceState = 'on' | 'off' | 'gone';

export interface LinkDevicesAnswer {
  devices: { id: string; state: RelayedDeviceState }[];
}

export const LINK_DEVICES = {
  method: 'POST',
  path: '/v1/link/devices',
  input: objectOf<LinkDevicesInput>({ token: hex64, devices: arrayOf(deviceId), protocol: protocolSchema }),
  response: objectOf<LinkDevicesAnswer>({ devices: arrayOf(objectOf<{ id: string; state: RelayedDeviceState }>({ id: deviceId, state: oneOf('on', 'off', 'gone') })) }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkDevicesInput, LinkDevicesAnswer, 'POST'>;

/** The release pin a plugin install names, as settings.json holds it. */
export interface LinkReleasePin {
  repository: string;
  repoId: number;
  tag: string;
  commit: string;
  sha256: string;
}

/**
 * `POST /v1/link/plugin-install`: an environment that installed plugin `id`'s release asks this one to install the same pin, which this one
 * does only where its own settings.json pins `id` from the same repository and it runs the release; whether it runs, and what happened.
 */
export interface LinkPluginInstallInput {
  token: string;
  id: string;
  release: LinkReleasePin;
  protocol: Protocol;
}

/** How long a server waits for another to download, install and start a plugin release. */
export const LINK_INSTALL_MS = 200_000;

export const LINK_PLUGIN_INSTALL = {
  method: 'POST',
  path: '/v1/link/plugin-install',
  input: objectOf<LinkPluginInstallInput>({
    token: hex64,
    id: textOf(100),
    release: objectOf<LinkReleasePin>({ repository: textOf(300), repoId: numberSchema, tag: textOf(100), commit: textOf(40), sha256: hex64 }),
    protocol: protocolSchema,
  }),
  response: objectOf<{ done: boolean; message: string }>({ done: booleanSchema, message: stringSchema }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_INSTALL_MS,
} satisfies Route<LinkPluginInstallInput, { done: boolean; message: string }, 'POST'>;

/** `POST /v1/link/plugin-message`: plugin `id` of the paired environment sends the same plugin here `data`; refused where it is off here. */
export interface LinkPluginMessageInput {
  token: string;
  id: string;
  data: unknown;
  protocol: Protocol;
}

export const LINK_PLUGIN_MESSAGE = {
  method: 'POST',
  path: '/v1/link/plugin-message',
  input: objectOf<LinkPluginMessageInput>({ token: hex64, id: textOf(100), data: { parse: (value) => ({ value }) }, protocol: protocolSchema }),
  response: objectOf<{ taken: boolean }>({ taken: booleanSchema }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkPluginMessageInput, { taken: boolean }, 'POST'>;

/** `POST /v1/link/forget`: the other side of a pairing ended it, so this side drops its own row of it and changes nothing else. */
export interface LinkForgetInput {
  token: string;
  protocol: Protocol;
}

export const LINK_FORGET = {
  method: 'POST',
  path: '/v1/link/forget',
  input: objectOf<LinkForgetInput>({ token: hex64, protocol: protocolSchema }),
  response: objectOf<{ forgotten: boolean }>({ forgotten: booleanSchema }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkForgetInput, { forgotten: boolean }, 'POST'>;

/** `POST /v1/link/session-list`: the paired environment asks for the live sessions here that its sessions of project `project` may message. */
export interface LinkSessionListInput {
  token: string;
  project: string;
  protocol: Protocol;
}

/** A session another environment's session may message: its ID, its harness and state as the page names them, and its work item's title. */
export interface LinkSessionLine {
  id: string;
  harness: string;
  state: string;
  title: string;
}

export const LINK_SESSION_LIST = {
  method: 'POST',
  path: '/v1/link/session-list',
  input: objectOf<LinkSessionListInput>({ token: hex64, project: textOf(100), protocol: protocolSchema }),
  response: objectOf<{ sessions: LinkSessionLine[] }>({ sessions: arrayOf(objectOf<LinkSessionLine>({ id: stringSchema, harness: stringSchema, state: stringSchema, title: stringSchema })) }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkSessionListInput, { sessions: LinkSessionLine[] }, 'POST'>;

/**
 * `POST /v1/link/session-message`: session `from` of the paired environment, of the work item titled `from.title` in project `project`, sends
 * session `target` here a message.
 */
export interface LinkSessionMessageInput {
  token: string;
  project: string;
  from: { session: string; harness: string; title: string };
  target: string;
  text: string;
  protocol: Protocol;
}

/**
 * What became of the message: it started a turn (`sent`) or waits for the running one (`queued`); `session` and `harness` name the session it went
 * to, by its ID and harness as the page names it, and `title` its work item.
 */
export interface LinkSessionMessageAnswer {
  outcome: 'sent' | 'queued';
  session: string;
  harness: string;
  title: string;
}

export const LINK_SESSION_MESSAGE = {
  method: 'POST',
  path: '/v1/link/session-message',
  input: objectOf<LinkSessionMessageInput>({
    token: hex64,
    project: textOf(100),
    from: objectOf<{ session: string; harness: string; title: string }>({ session: id, harness: textOf(100), title: textOf(1000) }),
    target: id,
    text: textOf(MAX_MESSAGE_CHARS),
    protocol: protocolSchema,
  }),
  response: objectOf<LinkSessionMessageAnswer>({ outcome: oneOf('sent', 'queued'), session: stringSchema, harness: stringSchema, title: stringSchema }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkSessionMessageInput, LinkSessionMessageAnswer, 'POST'>;

/**
 * `POST /v1/link/session-new`: session `from` of the paired environment, of the work item titled `from.title` in project `project`, makes a session
 * work item here, as its `session new` does on its own environment: its session in harness `harness`, an ID, started with `text`.
 */
export interface LinkSessionNewInput {
  token: string;
  project: string;
  from: { session: string; harness: string; title: string };
  harness: string;
  title?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  speed?: string | undefined;
  /** A folder on this environment, as the session typed it; absent for the project's first repository here. */
  folder?: string | undefined;
  text: string;
  protocol: Protocol;
}

/**
 * What the request made: the work item with its started session (`made`), named by its ID and harness as the page names it, and the work item's
 * title; or the work item without a session (`blocked`), with why its session did not start.
 */
export type LinkSessionNewAnswer = { outcome: 'made'; session: string; harness: string; title: string } | { outcome: 'blocked'; title: string; reason: string };

export const linkSessionNewAnswerSchema: Schema<LinkSessionNewAnswer> = {
  parse(value) {
    const kind = objectOf<{ outcome: LinkSessionNewAnswer['outcome'] }>({ outcome: oneOf('made', 'blocked') }).parse(value);

    if ('error' in kind) {
      return kind;
    }

    return kind.value.outcome === 'made'
      ? objectOf<LinkSessionNewAnswer & { outcome: 'made' }>({ outcome: oneOf('made'), session: stringSchema, harness: stringSchema, title: stringSchema }).parse(value)
      : objectOf<LinkSessionNewAnswer & { outcome: 'blocked' }>({ outcome: oneOf('blocked'), title: stringSchema, reason: stringSchema }).parse(value);
  },
};

export const LINK_SESSION_NEW = {
  method: 'POST',
  path: '/v1/link/session-new',
  input: objectOf<LinkSessionNewInput>({
    token: hex64,
    project: textOf(100),
    from: objectOf<{ session: string; harness: string; title: string }>({ session: id, harness: textOf(100), title: textOf(1000) }),
    harness: textOf(100),
    title: absentOr(textOf(1000)),
    model: absentOr(textOf(200)),
    effort: absentOr(textOf(100)),
    speed: absentOr(textOf(100)),
    folder: absentOr(textOf(1000)),
    text: textOf(MAX_MESSAGE_CHARS),
    protocol: protocolSchema,
  }),
  response: linkSessionNewAnswerSchema,
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkSessionNewInput, LinkSessionNewAnswer, 'POST'>;

/** The paths of the link routes, which the page port answers before a page's sign-in. */
export const LINK_PATHS: readonly string[] = [LINK_PAIR.path, LINK_CHALLENGE.path, LINK_NOTICE.path, LINK_PAIR_CODE.path, LINK_DEVICES.path, LINK_FORGET.path, LINK_PLUGIN_INSTALL.path, LINK_PLUGIN_MESSAGE.path, LINK_SESSION_LIST.path, LINK_SESSION_MESSAGE.path, LINK_SESSION_NEW.path];

/** A link code for another environment: the code, the host it pairs through and when it stops working. */
export interface LinkCode {
  code: string;
  host: string;
  expiresAt: number;
}

/**
 * An environment this one is paired with: its ID, its machine, when the pairing was made and last used, and whether its sessions may message
 * sessions here and start work items here.
 */
export interface LinkPairingView {
  environment: string;
  machine: string;
  pairedAt: number;
  usedAt: number;
  takesMessages: boolean;
  takesWork: boolean;
}

export interface LinksView {
  paired: LinkPairingView[];
}

const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };

/** A new link code; 409 while remote access is off. */
export const LINK_CODE: Route<Record<string, never>, LinkCode> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-code`,
  input: nothing,
  response: objectOf<LinkCode>({ code: stringSchema, host: stringSchema, expiresAt: numberSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The environments this one is paired with. */
export const LINKS: Route<Record<string, never>, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}links`,
  input: nothing,
  response: objectOf<LinksView>({ paired: arrayOf(objectOf<LinkPairingView>({ environment: stringSchema, machine: stringSchema, pairedAt: numberSchema, usedAt: numberSchema, takesMessages: booleanSchema, takesWork: booleanSchema })) }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/**
 * Pairs this environment with the environment at `address` by a link code from that environment's Devices; with `manager`, only when that
 * environment is the one it names.
 */
export const LINK_PAIR_AT: Route<{ address: string; code: string; manager?: string | undefined }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-pair-at`,
  input: expecting('Expected {pageKey, address, code}.', objectOf<{ address: string; code: string; manager?: string | undefined }>({ address: textOf(300), code: textOf(20), manager: absentOr(id) })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: 2 * COMMAND_MS,
};

/** Lets the paired environment `environment`'s sessions list and message this environment's sessions, or stops them. */
export const LINK_TAKE_MESSAGES: Route<{ environment: string; on: boolean }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-take-messages`,
  input: expecting('Expected {pageKey, environment, on}.', objectOf<{ environment: string; on: boolean }>({ environment: id, on: booleanSchema })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Lets the paired environment `environment`'s sessions start work items here, or stops them. */
export const LINK_TAKE_WORK: Route<{ environment: string; on: boolean }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-take-work`,
  input: expecting('Expected {pageKey, environment, on}.', objectOf<{ environment: string; on: boolean }>({ environment: id, on: booleanSchema })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Ends this environment's pairing with the environment `environment`, on both sides when the other answers. */
export const LINK_FORGET_ENVIRONMENT: Route<{ environment: string }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-forget-environment`,
  input: expecting('Expected {pageKey, environment}.', objectOf<{ environment: string }>({ environment: id })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: 2 * COMMAND_MS,
};
