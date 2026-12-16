import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

/** Whose credential a report carries: the session's current one, under the launch it was delivered to, or its pending one. */
export interface CredentialOwner {
  sessionId: string;
  pending: boolean;
  launchId: string | null;
}

/** The SHA-256 of a credential, which alone is stored. */
function hashOf(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Each session's report credential (`sessionCredentials`): at most one current, under the launch it was delivered to, and one pending for a
 * delivery in flight, which only the transition that confirms its launch, or `settle`, makes current. No earlier one is kept.
 */
export class CredentialQueries {
  readonly #issue: StatementSync;
  readonly #promote: StatementSync;
  readonly #settle: StatementSync;
  readonly #owner: StatementSync;

  constructor(db: DatabaseSync) {
    this.#issue = db.prepare(`INSERT INTO sessionCredentials (sessionId, pendingHash, pendingLaunchId) SELECT id, :hash, :pending FROM sessions WHERE id = :sessionId AND launchId = :expected
      ON CONFLICT (sessionId) DO UPDATE SET pendingHash = excluded.pendingHash, pendingLaunchId = excluded.pendingLaunchId`);
    this.#promote = db.prepare(`UPDATE sessionCredentials SET hash = pendingHash, launchId = pendingLaunchId, pendingHash = NULL, pendingLaunchId = NULL
      WHERE sessionId = :sessionId AND pendingHash IS NOT NULL AND pendingLaunchId = :launchId AND (:newLaunch = 0 OR launchId IS NULL OR launchId <> pendingLaunchId)`);
    this.#settle = db.prepare(`UPDATE sessionCredentials SET hash = pendingHash, launchId = pendingLaunchId, pendingHash = NULL, pendingLaunchId = NULL
      WHERE sessionId = :sessionId AND pendingHash = :hash AND pendingLaunchId = (SELECT launchId FROM sessions WHERE id = :sessionId)`);
    this.#owner = db.prepare('SELECT sessionId, hash = :hash AS current, launchId FROM sessionCredentials WHERE hash = :hash OR pendingHash = :hash');
  }

  /** `CredentialPort.issue`: a new pending credential, or `value` again, while the session runs under `expected`; null when it does not. */
  issue(sessionId: string, expected: string, pending: string, value = `vsc_${randomBytes(32).toString('base64url')}`): string | null {
    return Number(this.#issue.run({ sessionId, expected, pending, hash: hashOf(value) }).changes) > 0 ? value : null;
  }

  /**
   * Makes the session's pending credential for `launchId` current, as the transition that confirms that launch does. `newLaunch`: only one for
   * a launch other than the current credential's, as a roster read that finds the process confirms a resume, never a delivery in flight under the
   * same launch, which `settle` decides.
   */
  promote(sessionId: string, launchId: string, newLaunch = false): void {
    this.#promote.run({ sessionId, launchId, newLaunch: newLaunch ? 1 : 0 });
  }

  /** `CredentialPort.settle`: the pending credential `value` becomes current while it is pending for the launch the session runs under. */
  settle(sessionId: string, value: string): void {
    this.#settle.run({ sessionId, hash: hashOf(value) });
  }

  /** The session whose current or pending credential `value` is, or null for none. */
  owner(value: string): CredentialOwner | null {
    const row = this.#owner.get({ hash: hashOf(value) }) as { sessionId: string; current: number; launchId: string | null } | undefined;

    return row === undefined ? null : { sessionId: row.sessionId, pending: row.current !== 1, launchId: row.current === 1 ? row.launchId : null };
  }
}
