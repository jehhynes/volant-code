import { t } from '@volant/shared/language/serverTexts';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Protocol } from '@volant/shared/routes/pageRoutes';
import type { LinkCode } from '@volant/shared/routes/linkRoutes';
import type { LinkPair, LinkQueries } from '../db/link.js';
import { PAIR_CODE_TRIES, PAIR_MS } from './pageAccess.js';

/** The letters a link code is made of, as a device's: no 0, 1, I or O. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A caller of the link routes as `linkCaller` names it: its machine and its Tailscale login. */
export interface LinkCallerIdentity {
  host: string;
  machine: string;
  login: string;
}

/** A link token's stored key. */
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** What a challenge's proof covers, so a proof answers one challenge of one pairing at one address only. */
export interface ProofParts {
  /** The environment that proves. */
  manager: string;
  /** The environment that asks. */
  sender: string;
  /** The proving environment's origin as reached, `https://<host>`. */
  origin: string;
  nonce: string;
  protocol: Protocol;
}

/** The proof that an environment holds a pairing's secret: an HMAC of the challenge's parts under the secret, prover first. */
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

/** Why a pairing's peer is refused when it calls from another machine than the one it paired from. */
export const otherMachine = (pair: LinkPair, caller: LinkCallerIdentity): string => t('link.otherMachine.error', { paired: pair.peer, machine: pair.machine, caller: caller.machine });

/**
 * The answering side of pairing between environments: link codes, which live in memory for `PAIR_MS` and are bound to the host they were given
 * for, and the pairings they make, kept in the store, one row per paired environment. A link code is never a device's pairing code, and a
 * pairing reaches only the link routes.
 */
export class LinkAccess {
  readonly #codes = new Map<string, { until: number; host: string }>();
  #wrongCodes = 0;

  constructor(
    private readonly store: Pick<LinkQueries, 'pair' | 'holding' | 'savePair' | 'usePair' | 'dropHeld'>,
    /** This environment's ID, which its pairings are kept under. */
    private readonly environment: () => string,
    private readonly now: () => number = Date.now,
  ) {}

  /** A new link code for another environment to pair through `host`, good for `PAIR_MS`. */
  code(host: string): LinkCode {
    this.#prune();

    let code = '';

    do {
      code = [...randomBytes(8)].map((byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join('');
    } while (this.#codes.has(code));

    const until = this.now() + PAIR_MS;

    this.#codes.set(code, { until, host });
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, host, expiresAt: until };
  }

  /** Uses up a typed link code when it is valid for `host`; false for a wrong or expired one, or one given for another host. After `PAIR_CODE_TRIES` wrong codes every link code is dropped. */
  use(typed: string, host: string): boolean {
    this.#prune();

    const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const entry = this.#codes.get(code);

    if (entry === undefined || entry.host !== host) {
      if (++this.#wrongCodes >= PAIR_CODE_TRIES) {
        this.#wrongCodes = 0;
        this.#codes.clear();
      }

      return false;
    }

    this.#codes.delete(code);
    return true;
  }

  /**
   * A new pairing with `peer`, bound to the calling machine, replacing an earlier one: keeps `theirs`, the token this side presents to the peer,
   * and answers the token the peer presents here, once, and the secret.
   */
  pair(peer: string, caller: LinkCallerIdentity, theirs: string): { token: string; secret: string } {
    const token = randomBytes(32).toString('hex');
    const secret = randomBytes(32).toString('hex');
    const now = this.now();

    this.store.savePair({ self: this.environment(), peer, machine: caller.machine, token: theirs, tokenHash: tokenHash(token), secret, pairedAt: now, usedAt: now });
    return { token, secret };
  }

  /** This environment's pairing with `peer`, or null. */
  pairing(peer: string): LinkPair | null {
    return this.store.pair(this.environment(), peer);
  }

  /** The pairing a token holds, counting a use; why not when the caller is not its machine; null for none. */
  holding(token: string, caller: LinkCallerIdentity): LinkPair | { refused: string } | null {
    const pair = this.store.holding(this.environment(), tokenHash(token));

    if (pair === null) {
      return null;
    }

    if (pair.machine !== caller.machine) {
      return { refused: otherMachine(pair, caller) };
    }

    this.store.usePair(pair.self, pair.peer, this.now());
    return pair;
  }

  /** Drops the pairing whose peer presents `token` from the calling machine, the token and the machine together; answers whether there was one. */
  forgetHeld(token: string, caller: LinkCallerIdentity): boolean {
    return this.store.dropHeld(this.environment(), tokenHash(token), caller.machine);
  }

  #prune(): void {
    for (const [code, entry] of this.#codes) {
      if (entry.until < this.now()) {
        this.#codes.delete(code);
      }
    }
  }
}
