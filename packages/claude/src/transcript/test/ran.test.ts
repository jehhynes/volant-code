import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TranscriptFile } from '../file.js';
import { RAN_TAIL_BYTES, transcriptRan } from '../ran.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ran-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const request = (model: string, effort?: string) => JSON.stringify({ type: 'assistant', ...(effort === undefined ? {} : { effort }), message: { model, content: [], usage: { input_tokens: 2, output_tokens: 40 } } });
const written = (...lines: string[]): TranscriptFile => {
  const path = join(dir, 'a.jsonl');

  writeFileSync(path, `${lines.join('\n')}\n`);
  return new TranscriptFile(path);
};

describe('transcriptRan', () => {
  it("reads the latest main-chain request's model and effort, leaving out a subagent's request and an API error", () => {
    // The recorded transcript's latest main-chain request has no effort, though the one before it has.
    const recorded = new TranscriptFile(fileURLToPath(new URL('../../test/fixtures/transcripts/ran.jsonl', import.meta.url)));

    expect(transcriptRan(recorded)).toEqual({ model: 'claude-opus-5-5', effort: null });
    expect(transcriptRan(written(request('claude-sonnet-5', 'high'), request('claude-opus-5-5', 'low'), 'not json with "usage"', request('<synthetic>')))).toEqual({ model: 'claude-opus-5-5', effort: 'low' });
  });

  it('keeps them through a compaction, and knows none before the end it reads or without a transcript', () => {
    const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual', postTokens: 6_000 } });
    const long = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(RAN_TAIL_BYTES) } });

    expect(transcriptRan(written(request('claude-opus-5-5', 'max'), boundary))).toEqual({ model: 'claude-opus-5-5', effort: 'max' });
    expect(transcriptRan(written(request('claude-opus-5-5', 'max'), long))).toEqual({ model: null, effort: null });
    expect(transcriptRan(new TranscriptFile(join(dir, 'missing.jsonl')))).toEqual({ model: null, effort: null });
    expect(transcriptRan(null)).toEqual({ model: null, effort: null });
  });
});
