import { hostPlatform } from '@volant/domain/git/pathCase';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { environmentIcon } from '@volant/shared/routes/pageRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import { number, optionalText, readRow, text } from './columns.js';
import type { Columns } from './columns.js';

/** This environment's identity: `machine` hashes the machine ID it was created on, null where none could be read; `copiedFrom` is the ID it had before a copy. */
export interface EnvironmentRecord {
  id: string;
  machine: string | null;
  createdAt: number;
  copiedFrom: string | null;
}

/** The mark of the system the server runs on, which an environment that chose no icon shows; Desktop on another system. */
const SYSTEM_ICON = ({ win32: 'windows', darwin: 'apple', linux: 'linux' } as Partial<Record<string, EnvironmentIcon>>)[hostPlatform() ?? ''] ?? 'monitor';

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
  readonly #icon: StatementSync;
  readonly #setIcon: StatementSync;

  constructor(db: DatabaseSync) {
    this.#get = db.prepare('SELECT id, machine, createdAt, copiedFrom FROM environment WHERE only = 1');
    this.#save = db.prepare(`INSERT INTO environment (only, id, machine, createdAt, copiedFrom) VALUES (1, :id, :machine, :createdAt, :copiedFrom)
      ON CONFLICT (only) DO UPDATE SET id = excluded.id, machine = excluded.machine, createdAt = excluded.createdAt, copiedFrom = excluded.copiedFrom`);
    this.#icon = db.prepare('SELECT icon FROM environment WHERE only = 1');
    this.#setIcon = db.prepare('UPDATE environment SET icon = ? WHERE only = 1');
  }

  /** The stored identity, or null before the server first kept one. */
  get(): EnvironmentRecord | null {
    const row = this.#get.get();

    return row === undefined ? null : readRow('environment', ENVIRONMENT, row);
  }

  save(record: EnvironmentRecord): void {
    this.#save.run({ ...record });
  }

  /** The icon every device shows for this environment; its system's mark until one is chosen. */
  icon(): EnvironmentIcon {
    return environmentIcon(this.#icon.get()?.['icon'], SYSTEM_ICON);
  }

  /** Keeps the icon chosen; the identity is kept first, at the server's start. */
  setIcon(icon: EnvironmentIcon): void {
    this.#setIcon.run(icon);
  }
}
