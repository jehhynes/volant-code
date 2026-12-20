import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { flag, number, optionalNumber, optionalText, readRow, text } from './columns.js';
import type { Columns } from './columns.js';

// The link between environments (docs/multi-environment.md § The link between servers): one row per paired environment, the notices this
// environment queues for the environments that manage its other projects, and where each ticket was last worked.

/** This environment's (`self`) pairing with another environment (`peer`), one row each side. */
export interface LinkPair {
  self: string;
  peer: string;
  /** The peer's tailnet name: it is reached at `https://<machine>` and its calls must come from that machine. */
  machine: string;
  /** The token this side presents to the peer. */
  token: string;
  /** The SHA-256 of the token the peer presents here. */
  tokenHash: string;
  /** The pairing's secret, hex, which both sides hold. */
  secret: string;
  pairedAt: number;
  usedAt: number;
  /** Whether the peer's sessions may list and message this environment's sessions; off for a new pairing. */
  takesMessages: boolean;
  takesWork: boolean;
}

/** What a notice says, as the sender queues it. */
export interface NoticeFields {
  project: string;
  source: string;
  sourceKey: string;
  url: string;
  /** The assignment key the source names the ticket's current assignment by. */
  key: string;
}

/** A queued notice: its request ID, the environment that queued it, and once settled the answer, as JSON. */
export interface LinkNotice extends NoticeFields {
  requestId: string;
  self: string;
  createdAt: number;
  answer: string | null;
  answeredAt: number | null;
  attempts: number;
  lastError: string | null;
}

const PAIR: Columns<LinkPair> = { self: text, peer: text, machine: text, token: text, tokenHash: text, secret: text, pairedAt: number, usedAt: number, takesMessages: flag, takesWork: flag };
const NOTICE: Columns<LinkNotice> = {
  requestId: text,
  self: text,
  project: text,
  source: text,
  sourceKey: text,
  url: text,
  key: text,
  createdAt: number,
  answer: optionalText,
  answeredAt: optionalNumber,
  attempts: number,
  lastError: optionalText,
};

/** The link's tables. */
export class LinkQueries {
  readonly #pair: StatementSync;
  readonly #pairs: StatementSync;
  readonly #holding: StatementSync;
  readonly #savePair: StatementSync;
  readonly #usePair: StatementSync;
  readonly #takesMessages: StatementSync;
  readonly #takesWork: StatementSync;
  readonly #dropPair: StatementSync;
  readonly #dropHeld: StatementSync;
  readonly #enqueue: StatementSync;
  readonly #waiting: StatementSync;
  readonly #waitingFor: StatementSync;
  readonly #notice: StatementSync;
  readonly #settle: StatementSync;
  readonly #attempt: StatementSync;
  readonly #setWork: StatementSync;
  readonly #work: StatementSync;

  constructor(db: DatabaseSync) {
    this.#pair = db.prepare('SELECT * FROM linkPairs WHERE self = ? AND peer = ?');
    this.#pairs = db.prepare('SELECT * FROM linkPairs WHERE self = ? ORDER BY pairedAt');
    this.#holding = db.prepare('SELECT * FROM linkPairs WHERE self = ? AND tokenHash = ?');
    this.#savePair = db.prepare(`INSERT INTO linkPairs (self, peer, machine, token, tokenHash, secret, pairedAt, usedAt) VALUES (:self, :peer, :machine, :token, :tokenHash, :secret, :pairedAt, :usedAt)
      ON CONFLICT (self, peer) DO UPDATE SET machine = excluded.machine, token = excluded.token, tokenHash = excluded.tokenHash, secret = excluded.secret, pairedAt = excluded.pairedAt, usedAt = excluded.usedAt, takesMessages = 0, takesWork = 0`);
    this.#usePair = db.prepare('UPDATE linkPairs SET usedAt = ? WHERE self = ? AND peer = ?');
    this.#takesMessages = db.prepare('UPDATE linkPairs SET takesMessages = ? WHERE self = ? AND peer = ?');
    this.#takesWork = db.prepare('UPDATE linkPairs SET takesWork = ? WHERE self = ? AND peer = ?');
    this.#dropPair = db.prepare('DELETE FROM linkPairs WHERE self = :self AND peer = :peer AND (:token IS NULL OR token = :token)');
    this.#dropHeld = db.prepare('DELETE FROM linkPairs WHERE self = ? AND tokenHash = ? AND machine = ?');
    this.#enqueue = db.prepare(`INSERT INTO linkNotices (requestId, self, project, source, sourceKey, url, key, createdAt)
      VALUES (:requestId, :self, :project, :source, :sourceKey, :url, :key, :createdAt)`);
    this.#waiting = db.prepare('SELECT * FROM linkNotices WHERE self = ? AND answer IS NULL ORDER BY createdAt, requestId');
    this.#waitingFor = db.prepare('SELECT EXISTS (SELECT 1 FROM linkNotices WHERE self = ? AND project = ? AND answer IS NULL) AS waiting');
    this.#notice = db.prepare('SELECT * FROM linkNotices WHERE requestId = ?');
    this.#settle = db.prepare('UPDATE linkNotices SET answer = ?, answeredAt = ?, lastError = NULL WHERE requestId = ? AND answer IS NULL');
    this.#attempt = db.prepare('UPDATE linkNotices SET attempts = attempts + 1, lastError = ? WHERE requestId = ? AND answer IS NULL');
    this.#setWork = db.prepare('INSERT INTO ticketWork (ticketId, environment, at) VALUES (?, ?, ?) ON CONFLICT (ticketId) DO UPDATE SET environment = excluded.environment, at = excluded.at');
    this.#work = db.prepare('SELECT environment FROM ticketWork WHERE ticketId = ?');
  }

  /** Whether a notice of environment `self` for `project` still waits for its answer; notices a copied store keeps under the original's ID do not count. */
  noticeWaits(self: string, project: string): boolean {
    return (this.#waitingFor.get(self, project) as { waiting: number }).waiting === 1;
  }

  /** `self`'s pairing with `peer`, or null. */
  pair(self: string, peer: string): LinkPair | null {
    const row = this.#pair.get(self, peer);

    return row === undefined ? null : readRow('linkPairs', PAIR, row);
  }

  /** `self`'s pairings, oldest first. */
  pairs(self: string): LinkPair[] {
    return this.#pairs.all(self).map((row) => readRow('linkPairs', PAIR, row));
  }

  /** `self`'s pairing whose peer presents the token with this SHA-256, or null. */
  holding(self: string, tokenHash: string): LinkPair | null {
    const row = this.#holding.get(self, tokenHash);

    return row === undefined ? null : readRow('linkPairs', PAIR, row);
  }

  /** Keeps a pairing, replacing an earlier one with the same peer, so a new pairing ends the old tokens and takes no messages or work. */
  savePair(pair: Omit<LinkPair, 'takesMessages' | 'takesWork'>): void {
    const { self, peer, machine, token, tokenHash, secret, pairedAt, usedAt } = pair;

    this.#savePair.run({ self, peer, machine, token, tokenHash, secret, pairedAt, usedAt });
  }

  usePair(self: string, peer: string, at: number): void {
    this.#usePair.run(at, self, peer);
  }

  /** Sets whether `peer`'s sessions may list and message `self`'s sessions; answers whether `self` holds that pairing. */
  setTakesMessages(self: string, peer: string, on: boolean): boolean {
    return Number(this.#takesMessages.run(on ? 1 : 0, self, peer).changes) > 0;
  }

  /** Sets whether `peer`'s sessions may start work items here; answers whether `self` holds that pairing. */
  setTakesWork(self: string, peer: string, on: boolean): boolean {
    return Number(this.#takesWork.run(on ? 1 : 0, self, peer).changes) > 0;
  }

  /** Forgets `self`'s pairing with `peer`; with `token`, only while the pairing still holds that token, so a newer pairing stays. */
  dropPair(self: string, peer: string, token: string | null = null): boolean {
    return Number(this.#dropPair.run({ self, peer, token }).changes) > 0;
  }

  /** Forgets the pairing whose peer presents the token with this SHA-256 from `machine`; answers whether there was one. */
  dropHeld(self: string, tokenHash: string, machine: string): boolean {
    return Number(this.#dropHeld.run(self, tokenHash, machine).changes) > 0;
  }

  /** Queues a notice of `self` under its request ID. */
  enqueue(notice: NoticeFields & { requestId: string; self: string; createdAt: number }): void {
    this.#enqueue.run({ ...notice });
  }

  /** `self`'s notices without an answer, oldest first. */
  waiting(self: string): LinkNotice[] {
    return this.#waiting.all(self).map((row) => readRow('linkNotices', NOTICE, row));
  }

  notice(requestId: string): LinkNotice | null {
    const row = this.#notice.get(requestId);

    return row === undefined ? null : readRow('linkNotices', NOTICE, row);
  }

  /** Settles a waiting notice with its answer, as JSON. */
  settle(requestId: string, answer: string, at: number): void {
    this.#settle.run(answer, at, requestId);
  }

  /** Counts a send of a waiting notice that got no answer, and why. */
  attempt(requestId: string, error: string): void {
    this.#attempt.run(error, requestId);
  }

  /** Records that a notice named `environment` as where the ticket is worked. */
  setTicketWork(ticketId: number, environment: string, at: number): void {
    this.#setWork.run(ticketId, environment, at);
  }

  /** The environment a notice last named for the ticket, or null. */
  ticketWork(ticketId: number): string | null {
    const row = this.#work.get(ticketId);

    return row === undefined ? null : text.read(row['environment'], 'ticketWork', 'environment');
  }
}
