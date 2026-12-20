import type { DatabaseSync } from 'node:sqlite';
import { json, number, oneOf, optional, readRow, Statements, text, writeRow } from './columns.js';
import type { Columns, StoredRow } from './columns.js';

/** What a held request asks, and what a work item's grant covers: messages to sessions there, or new work items there. */
export type ApprovalKind = 'message' | 'new';

/** A paired environment's `session new` as it was asked: the harness by ID, and the title, model, effort, speed and folder named. */
export interface NewWorkOptions {
  harness: string;
  title?: string;
  model?: string;
  effort?: string;
  speed?: string;
  folder?: string;
}

const OPTION_KEYS = ['title', 'model', 'effort', 'speed', 'folder'] as const;

function isNewWorkOptions(value: unknown): value is NewWorkOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const options = value as Record<string, unknown>;

  return typeof options['harness'] === 'string' && Object.keys(options).every((key) => key === 'harness' || ((OPTION_KEYS as readonly string[]).includes(key) && typeof options[key] === 'string'));
}

/**
 * A session's first request to a paired environment, held until the operator allows or denies it: a message to session `target` there, or a
 * new work item there with `options`.
 */
export type MessageApproval = {
  id: number;
  sessionId: string;
  workItemId: number;
  /** The paired environment's ID and its machine's short name, as the card and the outcome name it. */
  environment: string;
  machine: string;
  /** The message, redacted, without the line that names its sender. */
  text: string;
  at: number;
} & ({ kind: 'message'; /** The session there, by the ID or short ID the caller named. */ target: string; options: null } | { kind: 'new'; target: null; options: NewWorkOptions });

type Stored = Omit<MessageApproval, 'kind' | 'target' | 'options'> & { kind: ApprovalKind; target: string | null; options: NewWorkOptions | null };

const APPROVAL: Columns<Stored> = {
  id: number,
  sessionId: text,
  workItemId: number,
  environment: text,
  machine: text,
  kind: oneOf<ApprovalKind>({ message: true, new: true }),
  target: optional(text),
  options: optional(json(isNewWorkOptions, 'the options of a new work item')),
  text,
  at: number,
};

function decode(row: StoredRow): MessageApproval {
  // The table's CHECKs keep a message's target and a new work item's options.
  return readRow('messageApprovals', APPROVAL, row) as MessageApproval;
}

/** The requests held for the operator's Allow (`messageApprovals`) and what each work item may do on each environment (`messageGrants`). */
export class MessageApprovalQueries {
  readonly #statements: Statements;

  constructor(db: DatabaseSync) {
    this.#statements = new Statements(db);
  }

  /** Holds a request for the operator's Allow; null when the session already has one held. */
  hold(approval: Omit<MessageApproval, 'id'>): MessageApproval | null {
    const row = this.#statements
      .prepared(
        'INSERT INTO messageApprovals (sessionId, workItemId, environment, machine, kind, target, options, text, at) VALUES (:sessionId, :workItemId, :environment, :machine, :kind, :target, :options, :text, :at) ON CONFLICT (sessionId) DO NOTHING RETURNING *',
      )
      .get(writeRow('messageApprovals', APPROVAL, approval));

    return row === undefined ? null : decode(row);
  }

  /** The session's held request, or null. */
  forSession(sessionId: string): MessageApproval | null {
    const row = this.#statements.prepared('SELECT * FROM messageApprovals WHERE sessionId = ?').get(sessionId);

    return row === undefined ? null : decode(row);
  }

  /** Every held request, oldest first. */
  all(): MessageApproval[] {
    return this.#statements.prepared('SELECT * FROM messageApprovals ORDER BY id').all().map(decode);
  }

  /** The work items with a held request. */
  workItemsAsking(): Set<number> {
    return new Set(this.#statements.prepared('SELECT DISTINCT workItemId FROM messageApprovals').all().map((row) => Number(row['workItemId'])));
  }

  /** Takes the held request `id` of session `sessionId` out, so no other answer finds it: the request, or null when it is gone. */
  consume(id: number, sessionId: string): MessageApproval | null {
    const row = this.#statements.prepared('DELETE FROM messageApprovals WHERE id = ? AND sessionId = ? RETURNING *').get(id, sessionId);

    return row === undefined ? null : decode(row);
  }

  /** Lets the work item message sessions on the environment (`message`), or make work items there (`new`), from now on. */
  grant(workItemId: number, environment: string, kind: ApprovalKind, at: number): void {
    this.#statements.prepared('INSERT OR IGNORE INTO messageGrants (workItemId, environment, kind, at) VALUES (?, ?, ?, ?)').run(workItemId, environment, kind, at);
  }

  /** Whether the operator allowed the work item to message sessions on the environment (`message`), or make work items there (`new`). */
  granted(workItemId: number, environment: string, kind: ApprovalKind): boolean {
    return this.#statements.prepared('SELECT 1 FROM messageGrants WHERE workItemId = ? AND environment = ? AND kind = ?').get(workItemId, environment, kind) !== undefined;
  }
}
