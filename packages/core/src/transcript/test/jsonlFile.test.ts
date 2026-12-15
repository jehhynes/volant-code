import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TranscriptFile, TranscriptLine } from '../jsonlFile.js';

const dirs: string[] = [];

function file(text: string): { path: string; file: TranscriptFile } {
  const dir = mkdtempSync(join(tmpdir(), 'volant-jsonl-'));
  const path = join(dir, 'log.jsonl');

  dirs.push(dir);
  writeFileSync(path, text);

  return { path, file: new TranscriptFile(path, 64, 2, 1024) };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('TranscriptFile', () => {
  it('hands each cursor the whole lines added since its last read, waiting for a line still being written', async () => {
    const { path, file: log } = file('{"a":1}\n{"a":2}\n{"a"');
    const seen: unknown[] = [];
    const cursor = log.cursor({ at: 0 }, (lines) => seen.push(...lines.map((line) => line.json)));

    await log.read();
    expect(seen).toEqual([{ a: 1 }, { a: 2 }]);

    appendFileSync(path, ':3}\n');
    await log.read(cursor);
    expect(seen).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
    expect(cursor.offset).toBe(log.end());
  });

  it('starts a cursor again from the start of a replaced file, saying so', async () => {
    const { path, file: log } = file('{"a":1}\n{"a":2}\n');
    const heard: Array<{ restarted: boolean; lines: number }> = [];

    log.cursor({ at: 0 }, (lines, restarted) => heard.push({ restarted, lines: lines.length }));
    await log.read();
    writeFileSync(path, '{"b":1}\n');
    await log.read();

    expect(heard.at(-1)).toEqual({ restarted: false, lines: 1 });
    expect(heard.some((one) => one.restarted)).toBe(true);
  });

  it('reads a range, its tail and the end of its last whole line, and nothing from a missing file', () => {
    const { file: log } = file('{"a":1}\n{"a":2}\npartial');

    expect(log.tail(16).map((line) => line.text)).toEqual(['{"a":2}']);
    expect(log.lines(0, 16).map((line) => line.text)).toEqual(['{"a":1}', '{"a":2}']);
    expect(log.end()).toBe(16);

    const missing = new TranscriptFile(join(tmpdir(), 'volant-no-such.jsonl'));

    expect([missing.size(), missing.end(), missing.lines(0, 10), missing.readBatch()]).toEqual([0, 0, [], false]);
  });

  it('decodes a line once, and reads a line that is not an object as null', () => {
    expect(new TranscriptLine('[1]').json).toBeNull();
    expect(new TranscriptLine('nope').json).toBeNull();
    expect(new TranscriptLine('{"x":true}').json).toEqual({ x: true });
  });

  it('passes over a line longer than the longest it reads', async () => {
    const { file: log } = file(`{"long":"${'x'.repeat(2000)}"}\n{"a":1}\n`);
    const seen: unknown[] = [];

    log.cursor({ tail: 100_000 }, (lines) => seen.push(...lines.map((line) => line.json)));
    await log.read();

    expect(seen).toEqual([{ a: 1 }]);
  });
});
