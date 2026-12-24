import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One line of a recorded `claude -p` stream-json run (scrubbed): what the CLI wrote (`in`) or what was written to it (`out`). */
export interface Recorded {
  dir: 'in' | 'out';
  e: Record<string, unknown>;
}

/** A recorded run from `fixtures/<name>.jsonl`, recorded with Claude Code 2.1.345/2.1.346 (`background-request`: 2.1.353; `interrupt-queued`: 2.1.356) in a sandbox folder. */
export function recorded(name: string): Recorded[] {
  return readFileSync(join(import.meta.dirname, 'fixtures', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Recorded);
}

/** The CLI's lines of a run, numbered from 1 as the holder numbers a launch's stdout. */
export function stdout(name: string): Array<{ seq: number; line: string }> {
  return recorded(name)
    .filter((one) => one.dir === 'in')
    .map((one, index) => ({ seq: index + 1, line: JSON.stringify(one.e) }));
}
