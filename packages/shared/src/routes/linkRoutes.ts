// The link between environments (docs/multi-environment.md § The link between servers): the routes one server calls on another through
// `tailscale serve`, and the page's local-only commands that pair environments, list the links and end them.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { protocolSchema } from './pageRoutes.js';
import type { Protocol } from './pageRoutes.js';
import { absentOr, arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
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
 * `POST /v1/link/pair`: another environment exchanges a link code this environment gave out for a token and a secret. A pairing by address
 * names no project and no managing environment, and keeps the ID this environment answers.
 */
export interface LinkPairInput {
  code: string;
  /** The pairing environment's ID. */
  environment: string;
  /** The ID of the managing environment it means to pair with, as its settings' `managedBy` names it; absent for a pairing by address. */
  manager?: string | undefined;
  project?: string | undefined;
  protocol: Protocol;
}

export interface LinkPaired {
  environment: string;
  protocol: Protocol;
  token: string;
  secret: string;
  projects: string[];
}

export const LINK_PAIR = {
  method: 'POST',
  path: '/v1/link/pair',
  input: objectOf<LinkPairInput>({ code: textOf(20), environment: id, manager: absentOr(id), project: absentOr(textOf(100)), protocol: protocolSchema }),
  response: objectOf<LinkPaired>({ environment: stringSchema, protocol: protocolSchema, token: hex64, secret: hex64, projects: arrayOf(stringSchema) }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, not a page sign-in.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkPairInput, LinkPaired, 'POST'>;

/** `POST /v1/link/challenge`: the sender asks the managing environment to prove it holds the pairing's secret, before it sends its token. */
export interface LinkChallengeInput {
  environment: string;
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

/**
 * `POST /v1/link/devices`: an environment that gave sign-ins through this one's relay asks whether each of those devices is still on here.
 * `proof` is `devicesProof` under the pairing's secret.
 */
export interface LinkDevicesInput {
  /** The asking environment's ID. */
  environment: string;
  /** Device IDs in this environment's Devices. */
  devices: string[];
  proof: string;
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
  input: objectOf<LinkDevicesInput>({ environment: id, devices: arrayOf(deviceId), proof: hex64, protocol: protocolSchema }),
  response: objectOf<LinkDevicesAnswer>({ devices: arrayOf(objectOf<{ id: string; state: RelayedDeviceState }>({ id: deviceId, state: oneOf('on', 'off', 'gone') })) }),
  // Served to another environment's server through tailscale serve; `linkCaller` checks the caller, and the proof the pairing.
  access: { scope: 'none', localOnly: false },
  timeoutMs: LINK_TIMEOUT_MS,
} satisfies Route<LinkDevicesInput, LinkDevicesAnswer, 'POST'>;

/** The paths of the link routes, which the page port answers before a page's sign-in. */
export const LINK_PATHS: readonly string[] = [LINK_PAIR.path, LINK_CHALLENGE.path, LINK_NOTICE.path, LINK_PAIR_CODE.path, LINK_DEVICES.path];

/** A link code for another environment: the code, the host it pairs through, the projects it covers and when it stops working. */
export interface LinkCode {
  code: string;
  host: string;
  projects: string[];
  expiresAt: number;
}

/** A grant this environment gave another environment, as Devices lists it. */
export interface LinkGrantView {
  environment: string;
  machine: string;
  login: string;
  projects: string[];
  createdAt: number;
  usedAt: number;
}

/** A project this environment runs and another environment manages, with its pairing and its notices. */
export interface LinkPeerView {
  project: string;
  /** The project's name. */
  name: string;
  manager: string;
  /** Where the manager is reached: `managedBy.address`, else the address it paired at; null with neither. */
  address: string | null;
  paired: boolean;
  /** Notices waiting for an answer, and why the latest send got none. */
  waiting: number;
  /** When the oldest waiting notice was queued; null with none. */
  waitingSince: number | null;
  lastError: string | null;
}

/** An environment this environment holds a pairing with, for a project's notices or by address: its ID, address and projects. */
export interface LinkPairingView {
  environment: string;
  address: string;
  projects: string[];
  pairedAt: number;
}

export interface LinksView {
  grants: LinkGrantView[];
  peers: LinkPeerView[];
  paired: LinkPairingView[];
}

const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };

/** A new link code, covering the projects this environment manages, none or more; 409 while remote access is off. */
export const LINK_CODE: Route<Record<string, never>, LinkCode> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-code`,
  input: nothing,
  response: objectOf<LinkCode>({ code: stringSchema, host: stringSchema, projects: arrayOf(stringSchema), expiresAt: numberSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The grants this environment gave, and its pairings with the environments that manage its projects. */
export const LINKS: Route<Record<string, never>, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}links`,
  input: nothing,
  response: objectOf<LinksView>({
    grants: arrayOf(objectOf<LinkGrantView>({ environment: stringSchema, machine: stringSchema, login: stringSchema, projects: arrayOf(stringSchema), createdAt: numberSchema, usedAt: numberSchema })),
    peers: arrayOf(objectOf<LinkPeerView>({ project: stringSchema, name: stringSchema, manager: stringSchema, address: nullOr(stringSchema), paired: booleanSchema, waiting: numberSchema, waitingSince: nullOr(numberSchema), lastError: nullOr(stringSchema) })),
    paired: arrayOf(objectOf<LinkPairingView>({ environment: stringSchema, address: stringSchema, projects: arrayOf(stringSchema), pairedAt: numberSchema })),
  }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Ends another environment's grant by its ID; 404 when it has none. */
export const LINK_REVOKE: Route<{ environment: string }, { revoked: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-revoke`,
  input: expecting('Expected {pageKey, environment}.', objectOf<{ environment: string }>({ environment: id })),
  response: objectOf<{ revoked: number }>({ revoked: numberSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Pairs this environment with the environment that manages `project`, by a link code from that environment's Devices. */
export const LINK_PAIR_WITH: Route<{ project: string; code: string }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-pair`,
  input: expecting('Expected {pageKey, project, code}.', objectOf<{ project: string; code: string }>({ project: textOf(100), code: textOf(20) })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: 2 * COMMAND_MS,
};

/** Forgets this environment's pairing with the environment that manages `project`. */
export const LINK_FORGET: Route<{ project: string }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-forget`,
  input: expecting('Expected {pageKey, project}.', objectOf<{ project: string }>({ project: textOf(100) })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Pairs this environment with the environment at `address`, outside any project, by a link code from that environment's Devices. */
export const LINK_PAIR_AT: Route<{ address: string; code: string }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-pair-at`,
  input: expecting('Expected {pageKey, address, code}.', objectOf<{ address: string; code: string }>({ address: textOf(300), code: textOf(20) })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: 2 * COMMAND_MS,
};

/** Forgets this environment's pairing with the environment `environment`, whatever it was made for. */
export const LINK_FORGET_ENVIRONMENT: Route<{ environment: string }, LinksView> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}link-forget-environment`,
  input: expecting('Expected {pageKey, environment}.', objectOf<{ environment: string }>({ environment: id })),
  response: LINKS.response,
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};
