import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Protocol } from '@volant/shared/routes/pageRoutes';
import type { LinkCode } from '@volant/shared/routes/linkRoutes';
import type { LinkGrant, LinkQueries } from '../db/link.js';
import { PAIR_CODE_TRIES, PAIR_MS } from './pageAccess.js';

/** The letters a link code is made of, as a device's: no 0, 1, I or O. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A caller of the link routes as `linkCaller` names it: its machine, and its Tailscale login, null for a tagged machine. */
export interface LinkCallerIdentity {
  host: string;
  machine: string;
  login: string | null;
}

/** A link token's stored key. */
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** What a challenge's proof covers, so a proof answers one challenge of one pairing at one address only. */
export interface ProofParts {
  manager: string;
  sender: string;
  /** The managing environment's origin as reached, `https://<host>`. */
  origin: string;
  nonce: string;
  protocol: Protocol;
}

/** The proof that the managing environment holds a pairing's secret: an HMAC of the challenge's parts under the secret. */
export function linkProof(secret: string, parts: ProofParts): string {
  const text = ['volant-link-proof', parts.manager, parts.sender, parts.origin, parts.nonce, JSON.stringify(parts.protocol)].join('\n');

  return createHmac('sha256', Buffer.from(secret, 'hex')).update(text).digest('hex');
}

/** Whether `given` is `linkProof(secret, parts)`, compared in constant time. */
export function proofHolds(secret: string, parts: ProofParts, given: string): boolean {
  const expected = Buffer.from(linkProof(secret, parts), 'hex');
  const actual = Buffer.from(/^[0-9a-f]{64}$/.test(given) ? given : '', 'hex');

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** What a device check's proof covers: the environment asking, the one asked, where it was reached, and the device IDs asked about. */
export interface DevicesProofParts {
  /** The environment that gave the pairing and asks, whose relayed sign-ins name the devices. */
  issuer: string;
  /** The environment that holds the pairing and is asked. */
  sender: string;
  /** The asked environment's origin as reached, `https://<host>`. */
  origin: string;
  devices: readonly string[];
}

/**
 * The proof that the environment asking about relayed devices holds a pairing's secret: an HMAC of the request's parts under the secret. It has
 * no nonce or time: repeating the read-only question is harmless.
 */
export function devicesProof(secret: string, parts: DevicesProofParts): string {
  const text = ['volant-link-devices', parts.issuer, parts.sender, parts.origin, ...parts.devices].join('\n');

  return createHmac('sha256', Buffer.from(secret, 'hex')).update(text).digest('hex');
}

/** Whether `given` is `devicesProof(secret, parts)`, compared in constant time. */
export function devicesProofHolds(secret: string, parts: DevicesProofParts, given: string): boolean {
  const expected = Buffer.from(devicesProof(secret, parts), 'hex');
  const actual = Buffer.from(/^[0-9a-f]{64}$/.test(given) ? given : '', 'hex');

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * The managing side of pairing between environments: link codes, which live in memory for `PAIR_MS` and are bound to the host they were given
 * for and the projects this environment managed then, and the grants they are exchanged for, kept in the store. A link code is never a device's
 * pairing code, and the grant it gives reaches only the link routes.
 */
export class LinkAccess {
  readonly #codes = new Map<string, { until: number; host: string; projects: string[] }>();
  #wrongCodes = 0;

  constructor(
    private readonly store: Pick<LinkQueries, 'grant' | 'grants' | 'saveGrant' | 'useGrant' | 'dropGrant'>,
    /** This environment's ID, which its grants are kept under. */
    private readonly environment: () => string,
    private readonly now: () => number = Date.now,
  ) {}

  /** A new link code for another environment to pair through `host`, covering `projects`, good for `PAIR_MS`. */
  code(host: string, projects: string[]): LinkCode {
    this.#prune();

    let code = '';

    do {
      code = [...randomBytes(8)].map((byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join('');
    } while (this.#codes.has(code));

    const until = this.now() + PAIR_MS;

    this.#codes.set(code, { until, host, projects });
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, host, projects, expiresAt: until };
  }

  /**
   * The projects a typed link code covers when it is valid for `host`, using it up; null for a wrong or expired one, or one given for another
   * host. After `PAIR_CODE_TRIES` wrong codes every link code is dropped.
   */
  use(typed: string, host: string): string[] | null {
    this.#prune();

    const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const entry = this.#codes.get(code);

    if (entry === undefined || entry.host !== host) {
      if (++this.#wrongCodes >= PAIR_CODE_TRIES) {
        this.#wrongCodes = 0;
        this.#codes.clear();
      }

      return null;
    }

    this.#codes.delete(code);
    return entry.projects;
  }

  /** A new grant for the sending environment `sender`, called from `caller`, replacing its earlier one: its token, once, and the stored grant. */
  grant(sender: string, caller: LinkCallerIdentity, projects: string[]): { token: string; grant: LinkGrant } {
    const token = randomBytes(32).toString('hex');
    const now = this.now();
    const grant: LinkGrant = { tokenHash: tokenHash(token), issuer: this.environment(), sender, machine: caller.machine, login: caller.login, projects, secret: randomBytes(32).toString('hex'), createdAt: now, usedAt: now };

    this.store.saveGrant(grant);
    return { token, grant };
  }

  /** The grant of `sender` whose machine is the caller's, for a challenge; null for none. */
  grantOf(sender: string, caller: LinkCallerIdentity): LinkGrant | null {
    const grant = this.store.grants(this.environment()).find((one) => one.sender === sender) ?? null;

    return grant !== null && sameCaller(grant, caller) ? grant : null;
  }

  /** The grant this environment gave `sender`, wherever it calls from; null for none. */
  grantFor(sender: string): LinkGrant | null {
    return this.store.grants(this.environment()).find((one) => one.sender === sender) ?? null;
  }

  /** The grant a token holds when the caller is the machine it was given to, counting a use; null otherwise. */
  holder(token: string, caller: LinkCallerIdentity): LinkGrant | null {
    const grant = this.store.grant(this.environment(), tokenHash(token));

    if (grant === null || !sameCaller(grant, caller)) {
      return null;
    }

    this.store.useGrant(grant.tokenHash, this.now());
    return grant;
  }

  grants(): LinkGrant[] {
    return this.store.grants(this.environment());
  }

  /** Ends the sending environment's grant; false when it has none. */
  revoke(sender: string): boolean {
    return this.store.dropGrant(this.environment(), sender);
  }

  #prune(): void {
    for (const [code, entry] of this.#codes) {
      if (entry.until < this.now()) {
        this.#codes.delete(code);
      }
    }
  }
}

/** Whether a call comes from the machine a grant was given to: its name, and for an untagged machine its login. */
function sameCaller(grant: LinkGrant, caller: LinkCallerIdentity): boolean {
  return grant.machine === caller.machine && grant.login === caller.login;
}
