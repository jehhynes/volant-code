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

  /** The result with the ID, or null. */
  result(id: number): ChildResult | null {
    const row = this.#statements.prepared('SELECT * FROM childResults WHERE id = ?').get(id);

    return row === undefined ? null : decodeResult(row);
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

  /** Freezes the open result `id`; false when it was frozen already. */
  freeze(id: number, outcome: ResultOutcome, reply: string | null, cause: string | null, at: number): boolean {
    return Number(this.#statements.prepared('UPDATE childResults SET outcome = ?, reply = ?, cause = ?, frozenAt = ? WHERE id = ? AND outcome IS NULL').run(outcome, reply, cause, at, id).changes) > 0;
  }
}
