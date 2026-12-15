import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClaudeTranscripts } from '../file.js';

// `TranscriptFile` itself is tested in core (`@volant/core/transcript/jsonlFile`).

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-file-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('ClaudeTranscripts', () => {
  it("finds a session's transcript once it is written, and gives every reader the same file", () => {
    const transcripts = new ClaudeTranscripts(join(dir, 'projects'));

    expect(transcripts.file('D:/repo', 'n1')).toBeNull();
    mkdirSync(join(dir, 'projects', 'D--repo'), { recursive: true });
    writeFileSync(join(dir, 'projects', 'D--repo', 'n1.jsonl'), '');

    const file = transcripts.file('D:/repo', 'n1');

    expect(file?.path).toBe(`${join(dir, 'projects')}/D--repo/n1.jsonl`);
    expect(transcripts.file('D:/repo', 'n1')).toBe(file);
    expect(transcripts.file('D:/repo', 'n2')).toBeNull();
  });
});
