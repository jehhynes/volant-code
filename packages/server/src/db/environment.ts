import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { number, optionalText, readRow, text } from './columns.js';
import type { Columns } from './columns.js';

/** This environment's identity: `machine` hashes the machine ID it was created on, null where none could be read; `copiedFrom` is the ID it had before a copy. */
export interface EnvironmentRecord {
  id: string;
  machine: string | null;
  createdAt: number;
  copiedFrom: string | null;
}

const ENVIRONMENT: Columns<EnvironmentRecord> = {
  id: text,
  machine: optionalText,
  createdAt: number,
  copiedFrom: optionalText,
};

/** The one row of the `environment` table. */
export class EnvironmentQueries {
  readonly #get: StatementSync;
  readonly #save: StatementSync;

  constructor(db: DatabaseSync) {
    this.#get = db.prepare('SELECT id, machine, createdAt, copiedFrom FROM environment WHERE only = 1');
    this.#save = db.prepare(`INSERT INTO environment (only, id, machine, createdAt, copiedFrom) VALUES (1, :id, :machine, :createdAt, :copiedFrom)
      ON CONFLICT (only) DO UPDATE SET id = excluded.id, machine = excluded.machine, createdAt = excluded.createdAt, copiedFrom = excluded.copiedFrom`);
  }

  /** The stored identity, or null before the server first kept one. */
  get(): EnvironmentRecord | null {
    const row = this.#get.get();

    return row === undefined ? null : readRow('environment', ENVIRONMENT, row);
  }

  save(record: EnvironmentRecord): void {
    this.#save.run({ ...record });
  }
}
