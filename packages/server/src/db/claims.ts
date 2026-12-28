import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { number, readRow, text } from './columns.js';
import type { Columns, StoredRow } from './columns.js';
import type { Claim } from '@volant/domain/model';

const CLAIM: Columns<Claim> = {
  ticketId: number,
  key: text,
  at: number,
  sessionId: text,
  workItemId: number,
  playbook: text,
};

const COLUMNS = 'ticketId, key, at, sessionId, workItemId, playbook';

function decode(row: StoredRow): Claim {
  return readRow('claims', CLAIM, row);
}

/** Assignment claims. */
export class ClaimQueries {
  readonly #forTicket: StatementSync;
  readonly #released: StatementSync;
  readonly #environmentClaim: StatementSync;
  readonly #environmentOf: StatementSync;
  readonly #drop: StatementSync;

  constructor(db: DatabaseSync) {
    this.#forTicket = db.prepare(`SELECT ${COLUMNS} FROM claims WHERE ticketId = ? AND environment IS NULL ORDER BY id`);
    this.#released = db.prepare(`SELECT 1 FROM claims h JOIN tickets t ON t.id = h.ticketId
      WHERE h.ticketId = ? AND h.key = ? AND t.claimKey IS NOT h.key`);
    this.#environmentClaim = db.prepare('INSERT INTO claims (ticketId, key, at, environment) VALUES (?, ?, ?, ?)');
    this.#environmentOf = db.prepare('SELECT environment FROM claims WHERE ticketId = ? AND key = ? AND environment IS NOT NULL');
    this.#drop = db.prepare('DELETE FROM claims WHERE ticketId = ? AND key = ?');
  }

  /** Records another environment's claim of the ticket's assignment `key`; throws when the ticket already had one with this key. */
  claimForEnvironment(ticketId: number, key: string, environment: string, at: number): void {
    this.#environmentClaim.run(ticketId, key, at, environment);
  }

  /** The environment whose claim holds the ticket's assignment `key`, or null when none does, or a session does. */
  environmentOf(ticketId: number, key: string): string | null {
    const row = this.#environmentOf.get(ticketId, key);

    return row === undefined ? null : text.read(row['environment'], 'claims', 'environment');
  }

  /** Forgets the ticket's claim of `key`, as a claim from another environment replaces one released earlier. */
  drop(ticketId: number, key: string): void {
    this.#drop.run(ticketId, key);
  }

  /** The claims sessions made of the ticket before 2026-12-14, when their claim report was removed, oldest first. */
  forTicket(ticketId: number): Claim[] {
    return this.#forTicket.all(ticketId).map(decode);
  }

  /** Whether the ticket's assignment `key` was claimed and has since been released. */
  released(ticketId: number, key: string): boolean {
    return this.#released.get(ticketId, key) !== undefined;
  }
}
