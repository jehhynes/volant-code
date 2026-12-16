import type { DatabaseSync } from 'node:sqlite';
import type { ChildResult, ResultOutcome } from '@volant/domain/conversation/childResults';
import { json, number, oneOf, optional, optionalNumber, optionalText, readRow, Statements, text } from './columns.js';
import type { Columns, StoredRow } from './columns.js';

const RESULT: Columns<ChildResult> = {
  id: number,
  childId: text,
  parentId: text,
  fromOrd: number,
  openedAt: number,
  artifacts: json((value): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string'), 'a JSON list of paths'),
  outcome: optional(oneOf<ResultOutcome>({ done: true, failed: true, stopped: true })),
  reply: optionalText,
  cause: optionalText,
  frozenAt: optionalNumber,
  deliveredAt: optionalNumber,
};

function decodeResult(row: StoredRow): ChildResult {
  return readRow('childResults', RESULT, row);
}

/** Child sessions' results for their parents (`childResults`), written outside the activity log. */
export class ChildResultQueries {
  readonly #statements: Statements;

  constructor(db: DatabaseSync) {
    this.#statements = new Statements(db);
  }

  /** The child's open result, or null. */
  open(childId: string): ChildResult | null {
    const row = this.#statements.prepared('SELECT * FROM childResults WHERE childId = ? AND outcome IS NULL').get(childId);

    return row === undefined ? null : decodeResult(row);
  }

  /** Every open result, oldest first. */
  allOpen(): ChildResult[] {
    return this.#statements.prepared('SELECT * FROM childResults WHERE outcome IS NULL ORDER BY id').all().map(decodeResult);
  }

  /** Opens a result for the child, unless one is open, which the parent's message then joins; returns the open one. */
  openFor(childId: string, parentId: string, fromOrd: number, openedAt: number): ChildResult {
    this.#statements.prepared('INSERT INTO childResults (childId, parentId, fromOrd, openedAt) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(childId, parentId, fromOrd, openedAt);

    return this.open(childId)!;
  }

  /** Adds a file the child announced to its open result. */
  announced(childId: string, path: string): void {
    this.#statements
      .prepared("UPDATE childResults SET artifacts = json_insert(artifacts, '$[#]', ?) WHERE childId = ? AND outcome IS NULL AND NOT EXISTS (SELECT 1 FROM json_each(artifacts) WHERE value = ?)")
      .run(path, childId, path);
  }

  /** Freezes the open result `id`, `delivered` with nothing to deliver; false when it was frozen already. */
  freeze(id: number, outcome: ResultOutcome, reply: string | null, cause: string | null, at: number, delivered = false): boolean {
    return (
      Number(this.#statements.prepared('UPDATE childResults SET outcome = ?, reply = ?, cause = ?, frozenAt = ?, deliveredAt = ? WHERE id = ? AND outcome IS NULL').run(outcome, reply, cause, at, delivered ? at : null, id).changes) > 0
    );
  }

  /** The frozen results not delivered yet, in the order they froze. */
  undelivered(): ChildResult[] {
    return this.#statements.prepared('SELECT * FROM childResults WHERE outcome IS NOT NULL AND deliveredAt IS NULL ORDER BY frozenAt, id').all().map(decodeResult);
  }

  /** Whether a result for the parent is open or waits for delivery, so a child's work for it goes on. */
  pending(parentId: string): boolean {
    return this.#statements.prepared('SELECT 1 FROM childResults WHERE parentId = ? AND deliveredAt IS NULL LIMIT 1').get(parentId) !== undefined;
  }

  /** Takes the result for delivery; false when a run took it already. */
  claim(id: number, at: number): boolean {
    return Number(this.#statements.prepared('UPDATE childResults SET deliveredAt = ? WHERE id = ? AND outcome IS NOT NULL AND deliveredAt IS NULL').run(at, id).changes) > 0;
  }

  /** Gives back a claim whose delivery never began, so a later run delivers the result. */
  unclaim(id: number): void {
    this.#statements.prepared('UPDATE childResults SET deliveredAt = NULL WHERE id = ?').run(id);
  }
}
