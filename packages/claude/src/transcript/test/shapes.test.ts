import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TRANSCRIPT_IGNORED, TRANSCRIPT_READ, transcriptShape } from '../shapes.js';

const SRC = join(import.meta.dirname, '..', '..');

/** The shapes of every line of a JSONL fixture. */
function shapesOf(path: string): string[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => transcriptShape(JSON.parse(line) as Record<string, unknown>));
}

/** The JSONL files of a fixture folder. */
function jsonl(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.jsonl'))
    .map((file) => join(dir, file));
}

describe('the transcript shape audit', () => {
  it('reads or ignores every shape of the shape list and the recorded transcripts, and no shape is both', () => {
    const listed = readFileSync(join(import.meta.dirname, 'fixtures', 'shapes.txt'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));
    const recorded = [...jsonl(join(SRC, 'test', 'fixtures', 'transcripts')), ...jsonl(join(SRC, 'sessions', 'test', 'fixtures')), join(SRC, 'structured', 'test', 'fixtures', 'multiturn.transcript.jsonl')].flatMap(shapesOf);

    expect([...new Set([...listed, ...recorded])].filter((shape) => !TRANSCRIPT_READ.has(shape) && !Object.hasOwn(TRANSCRIPT_IGNORED, shape))).toEqual([]);
    expect([...TRANSCRIPT_READ].filter((shape) => Object.hasOwn(TRANSCRIPT_IGNORED, shape))).toEqual([]);
  });

  it('names a system line by its subtype, an attachment by its kind and a queue line by its operation', () => {
    expect(transcriptShape({ type: 'system', subtype: 'api_error' })).toBe('system/api_error');
    expect(transcriptShape({ type: 'attachment', attachment: { type: 'plan_mode' } })).toBe('attachment/plan_mode');
    expect(transcriptShape({ type: 'queue-operation', operation: 'remove' })).toBe('queue-operation/remove');
    expect(transcriptShape({ type: 'user' })).toBe('user');
  });
});
