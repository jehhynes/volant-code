import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { json, optional } from './columns.js';

/**
 * Where a sign-in was relayed from (auto pairing): the environment whose page asked for its code, and the device's ID in that environment's
 * Devices; null for a sign-in paired by hand.
 */
export interface Via {
  environment: string;
  device: string;
}

const viaColumn = optional(
  json((value): value is Via => typeof value === 'object' && value !== null && Object.keys(value).length === 2 && typeof (value as Via).environment === 'string' && typeof (value as Via).device === 'string', 'an environment and a device ID'),
);

/**
 * The device a web page sign-in belongs to: its name, the remote host and login a paired device came through, null on this computer, and the
 * origin of another environment's page it serves, null for this environment's own page.
 */
export interface PageDevice {
  label: string;
  host: string | null;
  login: string | null;
  pageOrigin?: string | null;
  via?: Via | null;
}

/**
 * A remembered web page sign-in: its cookie's SHA-256, when it was made and last used, its device, the name the operator gave that device (null
 * for its label), and whether the device may use the page.
 */
export interface PageSession extends PageDevice {
  pageOrigin: string | null;
  via: Via | null;
  hash: string;
  createdAt: number;
  usedAt: number;
  name: string | null;
  enabled: boolean;
}

const COLUMNS = 'hash, createdAt, usedAt, label, host, login, pageOrigin, via';
const READ = `${COLUMNS}, name, enabled`;
/** The order the device list shows and trimming keeps: the sign-in used last first, and of those used in the same millisecond the one stored last. */
const NEWEST = 'usedAt DESC, createdAt DESC, rowid DESC';

/** Reads a `pageSessions` row; throws naming the column when the row does not hold a sign-in. */
export function decodePageSession(row: Record<string, unknown>): PageSession {
  const text = (column: string): string => {
    const value = row[column];

    if (typeof value !== 'string') {
      throw new Error(`A pageSessions row's ${column} is not text.`);
    }

    return value;
  };
  const optionalText = (column: string): string | null => (row[column] === null ? null : text(column));
  const time = (column: string): number => {
    const value = row[column];

    if (typeof value !== 'number') {
      throw new Error(`A pageSessions row's ${column} is not a number.`);
    }

    return value;
  };

  return {
    hash: text('hash'),
    createdAt: time('createdAt'),
    usedAt: time('usedAt'),
    label: text('label'),
    host: optionalText('host'),
    login: optionalText('login'),
    pageOrigin: row['pageOrigin'] === undefined ? null : optionalText('pageOrigin'),
    via: row['via'] === undefined ? null : viaColumn.read(row['via'], 'pageSessions', 'via'),
    name: optionalText('name'),
    enabled: time('enabled') !== 0,
  };
}

/** The web page's sign-ins and their devices, in the `pageSessions` table. */
export class AccessQueries {
  readonly #get: StatementSync;
  readonly #list: StatementSync;
  readonly #save: StatementSync;
  readonly #rename: StatementSync;
  readonly #name: StatementSync;
  readonly #enable: StatementSync;
  readonly #delete: StatementSync;
  readonly #deleteAll: StatementSync;
  readonly #trim: StatementSync;

  constructor(db: DatabaseSync) {
    this.#get = db.prepare(`SELECT ${READ} FROM pageSessions WHERE hash = ?`);
    this.#list = db.prepare(`SELECT ${READ} FROM pageSessions ORDER BY ${NEWEST}`);
    this.#save = db.prepare(`INSERT INTO pageSessions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (hash) DO UPDATE SET usedAt = excluded.usedAt`);
    this.#rename = db.prepare('UPDATE pageSessions SET label = ? WHERE hash = ? AND label = ?');
    this.#name = db.prepare('UPDATE pageSessions SET name = ? WHERE hash = ?');
    this.#enable = db.prepare('UPDATE pageSessions SET enabled = ? WHERE hash = ?');
    this.#delete = db.prepare('DELETE FROM pageSessions WHERE hash = ?');
    this.#deleteAll = db.prepare('DELETE FROM pageSessions');
    this.#trim = db.prepare(`DELETE FROM pageSessions WHERE usedAt < ? OR hash NOT IN (SELECT hash FROM pageSessions ORDER BY ${NEWEST} LIMIT ?)`);
  }

  /** A remembered sign-in by its cookie's hash, or null. */
  pageSession(hash: string): PageSession | null {
    const row = this.#get.get(hash);

    return row === undefined ? null : decodePageSession(row);
  }

  /** Every remembered sign-in, the one used last first. */
  pageSessions(): PageSession[] {
    return this.#list.all().map(decodePageSession);
  }

  /** Stores a sign-in with its device, or for one already stored only the time it was last used. */
  savePageSession(hash: string, at: number, device: PageDevice = { label: '', host: null, login: null }): void {
    this.#save.run(hash, at, at, device.label, device.host, device.login, device.pageOrigin ?? null, viaColumn.write(device.via ?? null));
  }

  /** Renames a sign-in's device from `from` to `to`; false when it has another name by then, or no sign-in has the hash. */
  renamePageSession(hash: string, from: string, to: string): boolean {
    return Number(this.#rename.run(to, hash, from).changes) === 1;
  }

  /** Gives a sign-in's device the operator's name, or with null its label again; false when no sign-in has the hash. */
  setPageSessionName(hash: string, name: string | null): boolean {
    return Number(this.#name.run(name, hash).changes) === 1;
  }

  /** Turns a sign-in's device on or off; false when no sign-in has the hash. */
  setPageSessionEnabled(hash: string, enabled: boolean): boolean {
    return Number(this.#enable.run(enabled ? 1 : 0, hash).changes) === 1;
  }

  /** Forgets one sign-in, or every one without a hash; answers how many. */
  deletePageSessions(hash?: string): number {
    return Number((hash === undefined ? this.#deleteAll.run() : this.#delete.run(hash)).changes);
  }

  /** Forgets the sign-ins last used before `usedBefore`, and all but the `keep` used last. */
  trimPageSessions(usedBefore: number, keep: number): void {
    this.#trim.run(usedBefore, keep);
  }
}
