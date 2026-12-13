import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { json, number, optionalNumber, optionalText, readRow, text } from './columns.js';
import type { Columns } from './columns.js';

// The link between environments (docs/multi-environment.md § The link between servers): on a managing environment, the grants it gave other
// environments and where each ticket was last worked; on another, its pairings with managing environments and the notices it queues for them.

/** A grant this environment gave another environment at pairing: the token's SHA-256, the sender's ID and machine, its projects and the secret. */
export interface LinkGrant {
  tokenHash: string;
  /** The environment that gave it, so a copy of this store, which takes another ID, holds none of the original's grants. */
  issuer: string;
  /** The sending environment's ID. */
  sender: string;
  /** The sender's machine name, as `tailscale whois` named it when it paired. */
  machine: string;
  /** The Tailscale login it paired through; null for a tagged machine. */
  login: string | null;
  projects: string[];
  /** The pairing's secret, hex, which proves this environment to the sender. */
  secret: string;
  createdAt: number;
  usedAt: number;
}

/** A pairing this environment (`self`) holds with a managing environment: where it reached it, the token and secret it was given. */
export interface LinkPeer {
  self: string;
  manager: string;
  address: string;
  token: string;
  secret: string;
  projects: string[];
  pairedAt: number;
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

const projectList = json((value): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string'), 'a list of project keys');

const GRANT: Columns<LinkGrant> = { tokenHash: text, issuer: text, sender: text, machine: text, login: optionalText, projects: projectList, secret: text, createdAt: number, usedAt: number };
const PEER: Columns<LinkPeer> = { self: text, manager: text, address: text, token: text, secret: text, projects: projectList, pairedAt: number };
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
  readonly #grant: StatementSync;
  readonly #grants: StatementSync;
  readonly #saveGrant: StatementSync;
  readonly #useGrant: StatementSync;
  readonly #dropGrant: StatementSync;
  readonly #peer: StatementSync;
  readonly #peers: StatementSync;
  readonly #savePeer: StatementSync;
  readonly #dropPeer: StatementSync;
  readonly #enqueue: StatementSync;
  readonly #waiting: StatementSync;
  readonly #notice: StatementSync;
  readonly #settle: StatementSync;
  readonly #attempt: StatementSync;
  readonly #setWork: StatementSync;
  readonly #work: StatementSync;
  readonly #linked: StatementSync;

  constructor(db: DatabaseSync) {
    this.#linked = db.prepare(`SELECT
      EXISTS (SELECT 1 FROM linkGrants, json_each(linkGrants.projects) WHERE issuer = :self AND json_each.value = :project) AS grants,
      EXISTS (SELECT 1 FROM linkPeers, json_each(linkPeers.projects) WHERE self = :self AND json_each.value = :project) AS peers,
      EXISTS (SELECT 1 FROM linkNotices WHERE self = :self AND project = :project AND answer IS NULL) AS notices`);
    this.#grant = db.prepare('SELECT * FROM linkGrants WHERE tokenHash = ? AND issuer = ?');
    this.#grants = db.prepare('SELECT * FROM linkGrants WHERE issuer = ? ORDER BY usedAt DESC, createdAt DESC');
    this.#saveGrant = db.prepare(`INSERT INTO linkGrants (tokenHash, issuer, sender, machine, login, projects, secret, createdAt, usedAt)
      VALUES (:tokenHash, :issuer, :sender, :machine, :login, :projects, :secret, :createdAt, :usedAt)`);
    this.#useGrant = db.prepare('UPDATE linkGrants SET usedAt = ? WHERE tokenHash = ?');
    this.#dropGrant = db.prepare('DELETE FROM linkGrants WHERE issuer = ? AND sender = ?');
    this.#peer = db.prepare('SELECT * FROM linkPeers WHERE self = ? AND manager = ?');
    this.#peers = db.prepare('SELECT * FROM linkPeers WHERE self = ? ORDER BY pairedAt');
    this.#savePeer = db.prepare(`INSERT INTO linkPeers (self, manager, address, token, secret, projects, pairedAt) VALUES (:self, :manager, :address, :token, :secret, :projects, :pairedAt)
      ON CONFLICT (self, manager) DO UPDATE SET address = excluded.address, token = excluded.token, secret = excluded.secret, projects = excluded.projects, pairedAt = excluded.pairedAt`);
    this.#dropPeer = db.prepare('DELETE FROM linkPeers WHERE self = :self AND manager = :manager AND (:token IS NULL OR token = :token)');
    this.#enqueue = db.prepare(`INSERT INTO linkNotices (requestId, self, project, source, sourceKey, url, key, createdAt)
      VALUES (:requestId, :self, :project, :source, :sourceKey, :url, :key, :createdAt)`);
    this.#waiting = db.prepare('SELECT * FROM linkNotices WHERE self = ? AND answer IS NULL ORDER BY createdAt, requestId');
    this.#notice = db.prepare('SELECT * FROM linkNotices WHERE requestId = ?');
    this.#settle = db.prepare('UPDATE linkNotices SET answer = ?, answeredAt = ?, lastError = NULL WHERE requestId = ? AND answer IS NULL');
    this.#attempt = db.prepare('UPDATE linkNotices SET attempts = attempts + 1, lastError = ? WHERE requestId = ? AND answer IS NULL');
    this.#setWork = db.prepare('INSERT INTO ticketWork (ticketId, environment, at) VALUES (?, ?, ?) ON CONFLICT (ticketId) DO UPDATE SET environment = excluded.environment, at = excluded.at');
    this.#work = db.prepare('SELECT environment FROM ticketWork WHERE ticketId = ?');
  }

  /** The grant `issuer` gave whose token has this SHA-256, or null. */
  /**
   * Which of environment `self`'s link rows name `project`: a grant or a pairing that covers it, or a notice for it still waiting for its
   * answer; rows a copied store keeps under the original's ID do not count.
   */
  naming(self: string, project: string): ('grants' | 'peers' | 'notices')[] {
    const row = this.#linked.get({ self, project }) as Record<'grants' | 'peers' | 'notices', number>;

    return (['grants', 'peers', 'notices'] as const).filter((kind) => row[kind] === 1);
  }

  grant(issuer: string, tokenHash: string): LinkGrant | null {
    const row = this.#grant.get(tokenHash, issuer);

    return row === undefined ? null : readRow('linkGrants', GRANT, row);
  }

  /** Every grant `issuer` gave, the one used last first. */
  grants(issuer: string): LinkGrant[] {
    return this.#grants.all(issuer).map((row) => readRow('linkGrants', GRANT, row));
  }

  /** Stores a grant, replacing the sender's earlier one, so a new pairing ends the old token. */
  saveGrant(grant: LinkGrant): void {
    this.#dropGrant.run(grant.issuer, grant.sender);
    this.#saveGrant.run({ ...grant, projects: JSON.stringify(grant.projects) });
  }

  useGrant(tokenHash: string, at: number): void {
    this.#useGrant.run(at, tokenHash);
  }

  /** Forgets the grant `issuer` gave the sender; answers whether it had one. */
  dropGrant(issuer: string, sender: string): boolean {
    return Number(this.#dropGrant.run(issuer, sender).changes) > 0;
  }

  /** `self`'s pairing with the managing environment `manager`, or null. */
  peer(self: string, manager: string): LinkPeer | null {
    const row = this.#peer.get(self, manager);

    return row === undefined ? null : readRow('linkPeers', PEER, row);
  }

  /** `self`'s pairings, oldest first. */
  peers(self: string): LinkPeer[] {
    return this.#peers.all(self).map((row) => readRow('linkPeers', PEER, row));
  }

  /** Keeps a pairing, replacing an earlier one with the same managing environment. */
  savePeer(peer: LinkPeer): void {
    this.#savePeer.run({ ...peer, projects: JSON.stringify(peer.projects) });
  }

  /** Forgets `self`'s pairing with `manager`; with `token`, only while the pairing still holds that token, so a newer pairing stays. */
  dropPeer(self: string, manager: string, token: string | null = null): boolean {
    return Number(this.#dropPeer.run({ self, manager, token }).changes) > 0;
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
