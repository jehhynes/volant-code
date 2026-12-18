import type { DatabaseSync } from 'node:sqlite';
import { number, readRow, Statements, text } from './columns.js';
import type { Columns, StoredRow } from './columns.js';

/** A session's first message to a session on another environment, held until the operator allows or denies it. */
export interface MessageApproval {
  id: number;
  sessionId: string;
  workItemId: number;
  /** The paired environment's ID and its machine's short name, as the card and the outcome name it. */
  environment: string;
  machine: string;
  /** The session there, by the ID or short ID the caller named. */
  target: string;
  /** The message, redacted, without the line that names its sender. */
  text: string;
  at: number;
}

const APPROVAL: Columns<MessageApproval> = { id: number, sessionId: text, workItemId: number, environment: text, machine: text, target: text, text, at: number };

function decode(row: StoredRow): MessageApproval {
  return readRow('messageApprovals', APPROVAL, row);
}

/** The messages held for the operator's Allow (`messageApprovals`) and the environments each work item may message (`messageGrants`). */
export class MessageApprovalQueries {
  readonly #statements: Statements;

  constructor(db: DatabaseSync) {
    this.#statements = new Statements(db);
  }

  /** Holds a message for the operator's Allow; null when the session already has one held. */
  hold(approval: Omit<MessageApproval, 'id'>): MessageApproval | null {
    const row = this.#statements
      .prepared('INSERT INTO messageApprovals (sessionId, workItemId, environment, machine, target, text, at) VALUES (:sessionId, :workItemId, :environment, :machine, :target, :text, :at) ON CONFLICT (sessionId) DO NOTHING RETURNING *')
      .get({ ...approval });

    return row === undefined ? null : decode(row);
  }

  /** The session's held message, or null. */
  forSession(sessionId: string): MessageApproval | null {
    const row = this.#statements.prepared('SELECT * FROM messageApprovals WHERE sessionId = ?').get(sessionId);

    return row === undefined ? null : decode(row);
  }

  /** Every held message, oldest first. */
  all(): MessageApproval[] {
    return this.#statements.prepared('SELECT * FROM messageApprovals ORDER BY id').all().map(decode);
  }

  /** The work items with a held message. */
  workItemsAsking(): Set<number> {
    return new Set(this.#statements.prepared('SELECT DISTINCT workItemId FROM messageApprovals').all().map((row) => Number(row['workItemId'])));
  }

  /** Takes the held message `id` of session `sessionId` out, so no other answer finds it: the message, or null when it is gone. */
  consume(id: number, sessionId: string): MessageApproval | null {
    const row = this.#statements.prepared('DELETE FROM messageApprovals WHERE id = ? AND sessionId = ? RETURNING *').get(id, sessionId);

    return row === undefined ? null : decode(row);
  }

  /** Lets the work item message sessions on the environment from now on. */
  grant(workItemId: number, environment: string, at: number): void {
    this.#statements.prepared('INSERT OR IGNORE INTO messageGrants (workItemId, environment, at) VALUES (?, ?, ?)').run(workItemId, environment, at);
  }

  /** Whether the operator allowed the work item to message sessions on the environment. */
  granted(workItemId: number, environment: string): boolean {
    return this.#statements.prepared('SELECT 1 FROM messageGrants WHERE workItemId = ? AND environment = ?').get(workItemId, environment) !== undefined;
  }
}
