// The link between environments (docs/multi-environment.md § The link between servers): the three routes one server calls on a managing
// environment, through `tailscale serve`, and the page's local-only commands that pair environments, list the links and end them.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { protocolSchema } from './pageRoutes.js';
import type { Protocol } from './pageRoutes.js';
import { arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** A link route's body: at most this many bytes. */
export const LINK_BODY_BYTES = 16 * 1024;
/** How long a server waits for a link route's answer. */
export const LINK_TIMEOUT_MS = 15_000;

/** Text of at most `max` characters, not empty. */
const textOf = (max: number): Schema<string> => ({ parse: (value) => (typeof value === 'string' && value !== '' && value.length <= max ? { value } : { error: `Expected text of 1 to ${max} characters.` }) });
const id = textOf(100);
const hex64: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? { value } : { error: 'Expected 64 hex characters.' }) };

/** `POST /v1/link/pair`: another environment exchanges a link code this environment gave out for a token and a secret. */
export interface LinkPairInput {
  code: string;
  /** The pairing environment's ID. */
  environment: string;
  /** The ID of the managing environment it means to pair with, as its settings' `managedBy` names it. */
  manager: string;
  project: string;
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
  input: objectOf<LinkPairInput>({ code: textOf(20), environment: id, manager: id, project: textOf(100), protocol: protocolSchema }),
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

/** The paths of the link routes, which the page port answers before a page's sign-in. */
export const LINK_PATHS: readonly string[] = [LINK_PAIR.path, LINK_CHALLENGE.path, LINK_NOTICE.path];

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
  login: string | null;
  projects: string[];
  createdAt: number;
  usedAt: number;
}

/** A project this environment runs and another environment manages, with its pairing and its notices. */
export interface LinkPeerView {
  project: string;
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

export interface LinksView {
  grants: LinkGrantView[];
  peers: LinkPeerView[];
}

const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };

/** A new link code for the projects this environment manages; 409 while remote access is off or it manages none. */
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
    grants: arrayOf(objectOf<LinkGrantView>({ environment: stringSchema, machine: stringSchema, login: nullOr(stringSchema), projects: arrayOf(stringSchema), createdAt: numberSchema, usedAt: numberSchema })),
    peers: arrayOf(objectOf<LinkPeerView>({ project: stringSchema, manager: stringSchema, address: nullOr(stringSchema), paired: booleanSchema, waiting: numberSchema, waitingSince: nullOr(numberSchema), lastError: nullOr(stringSchema) })),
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
