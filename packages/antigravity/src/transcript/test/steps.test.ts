import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { callLabel, carried, parseStep, readSteps, STEP_IGNORED, STEP_READ, stepCalls, stepItem, userText } from '../steps.js';
import { exportAgy } from '../export.js';

/** A recorded conversation: a command turn, a long reply, an interrupt (CANCELED), /compact (CHECKPOINT), a question, a resume and a subagent. */
const RECORDED = join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'transcript_full.jsonl');
const dirs: string[] = [];

function transcript(text: string, extra?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'volant-agy-'));
  const path = join(dir, 'transcript_full.jsonl');

  dirs.push(dir);
  writeFileSync(path, text);

  if (extra !== undefined) {
    mkdirSync(join(dir, 'chunks', 'transcript_full'), { recursive: true });
    writeFileSync(join(dir, 'chunks', 'transcript_full', extra), '');
  }

  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('transcript steps', () => {
  it('reads the operator’s messages and the replies, dimming a reply that goes on to tool calls, and leaves out system steps', () => {
    const read = readSteps(RECORDED);

    if ('error' in read) throw new Error(read.error);

    const items = read.steps.map(stepItem).filter((item) => item !== null);

    expect(items.slice(0, 3)).toEqual([
      { kind: 'message', text: 'Run git status --short, then reply with the result in one short sentence.' },
      { kind: 'reply', text: 'The working tree is clean (`git status --short` returned no output).', aside: false },
      { kind: 'message', text: 'Write a 400-word story about a lighthouse keeper.\nUse three paragraphs.' },
    ]);
    expect(items.filter((item) => item.kind === 'message').map((item) => item.text)).toContain('/compact');
    expect(items.some((item) => item.text.startsWith('# Resuming from a compaction'))).toBe(false);
    expect(read.signs).toEqual({ chunked: false, unrecognized: 0, split: false });
  });

  it('marks a reply an interrupt canceled partway as cut off, and notes an error step', () => {
    // The recorded interrupt's step, which agy 1.5.30 also writes with the text it had written so far (AG19).
    const canceled = JSON.parse(readFileSync(RECORDED, 'utf8').split('\n').find((line) => line.includes('"CANCELED"'))!) as Record<string, unknown>;
    const step = (patch: Record<string, unknown>) => stepItem(parseStep({ ...canceled, ...patch })!);

    expect(step({ content: 'The keeper climbed the stairs' })).toEqual({ kind: 'reply', text: 'The keeper climbed the stairs', aside: false, cut: true });
    expect(step({ content: 'The keeper climbed the stairs', status: 'DONE' })).toEqual({ kind: 'reply', text: 'The keeper climbed the stairs', aside: false });
    expect(step({})).toBeNull();
    expect(step({ type: 'ERROR_MESSAGE', source: 'SYSTEM', status: 'DONE', content: 'Model quota exceeded.' })).toEqual({ kind: 'note', text: 'Antigravity reported an error: Model quota exceeded.' });
    expect(step({ type: 'ERROR_MESSAGE', source: 'SYSTEM', status: 'DONE' })).toEqual({ kind: 'note', text: 'Antigravity reported an error.' });
  });

  it('carries messages, replies and one line per tool call for a handoff', () => {
    const read = readSteps(RECORDED);

    if ('error' in read) throw new Error(read.error);

    const entries = carried(read.steps);

    expect(entries.slice(0, 3)).toEqual([
      { role: 'user', text: 'Run git status --short, then reply with the result in one short sentence.' },
      { role: 'tool', text: 'run_command: git status --short' },
      { role: 'assistant', text: 'The working tree is clean (`git status --short` returned no output).' },
    ]);
    expect(entries.some((entry) => entry.role === 'tool' && entry.text.startsWith('invoke_subagent'))).toBe(true);
  });

  it('counts each call after the message or reply before it, timed by its result step', () => {
    const read = readSteps(RECORDED);

    if ('error' in read) throw new Error(read.error);

    const conversation = 'c';

    // A planner step with calls and no text is no entry, so its calls follow the message before it; a subagent's call counts once.
    expect(stepCalls(conversation, read.steps)).toEqual([
      { after: 'c:0', at: Date.parse('2026-12-15T02:04:49Z'), label: 'run_command: git status --short' },
      { after: 'c:10', at: Date.parse('2026-12-15T02:06:22Z'), label: 'ask_question' },
      { after: 'c:14', at: Date.parse('2026-12-15T02:07:00Z'), label: 'invoke_subagent: Reply with the single word: done' },
    ]);
  });

  it('counts a reply’s own calls after it, marks a stage report’s own command, and times a call with no result yet by its step', () => {
    const at = '2026-12-15T02:04:48Z';
    const report = 'node "C:/Users/me/.volant/server.js" report stage --headline "1/2 reading" --token vsc_abc';
    const lines = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at, content: '<USER_REQUEST>\nGo\n</USER_REQUEST>' },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at, content: 'Reading first.', tool_calls: [{ name: 'run_command', args: { CommandLine: report } }, { name: 'run_command', args: { CommandLine: `npm test; ${report}` } }, { name: 'read_file', args: { Path: 'C:\\work\\README.md' } }] },
      { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: at, content: 'ok' },
    ];
    const read = readSteps(transcript(lines.map((line) => JSON.stringify(line)).join('\n') + '\n'));

    if ('error' in read) throw new Error(read.error);

    expect(stepCalls('c', read.steps)).toEqual([
      { after: 'c:1', at: Date.parse(at), label: '', stage: true },
      // One that does something else too is a call before the report.
      { after: 'c:1', at: Date.parse(at), label: expect.stringMatching(/^run_command: npm test; /) as string },
      { after: 'c:1', at: Date.parse(at), label: '', stage: true },
      { after: 'c:1', at: Date.parse(at), label: 'read_file: C:\\work\\README.md' },
    ]);
  });

  it('labels a call by its command, else its path by the path’s end, else its first text argument, redacted before the cut', () => {
    const credential = `vsc_${'A'.repeat(43)}`;
    const long = `C:\\${'deep\\'.repeat(30)}file.ts`;

    expect(callLabel('run_command', { CommandLine: `curl -H "${credential}"\nsecond line`, toolSummary: 'Fetch' })).toBe('run_command: curl -H "vsc_[redacted]"');
    expect(callLabel('read_file', { Path: long })).toMatch(/^read_file: ….*file\.ts$/);
    expect(callLabel('read_file', { Path: long })).toHaveLength('read_file: '.length + 120);
    expect(callLabel('list_dir', { Recursive: true, Glob: '*.ts' })).toBe('list_dir: *.ts');
    expect(callLabel('ask_question', { questions: [] })).toBe('ask_question');
  });

  it('marks a failed command’s output as its error, each parallel call matched to its own result', () => {
    const at = '2026-12-15T02:04:48Z';
    const lines = [
      { step_index: 0, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at, tool_calls: [{ name: 'run_command', args: { CommandLine: 'node report' } }, { name: 'run_command', args: { CommandLine: 'git status' } }] },
      { step_index: 1, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: at, exit_code: 0, content: 'ok' },
      { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: at, exit_code: 128, content: 'fatal: not a git repository' },
    ];
    const read = readSteps(transcript(lines.map((line) => JSON.stringify(line)).join('\n') + '\n'));

    if ('error' in read) throw new Error(read.error);

    expect(carried(read.steps)).toEqual([
      { role: 'tool', text: 'run_command: node report' },
      { role: 'tool', text: 'run_command: git status', error: 'fatal: not a git repository' },
    ]);
  });

  it('notes a second chunk, a line it cannot read, and a step index written again as another type, and passes over a line still being written', () => {
    const step = (index: number, type: string) => JSON.stringify({ step_index: index, source: 'MODEL', type, status: 'DONE', created_at: '2026-12-15T02:04:48Z' });
    const read = readSteps(transcript([step(0, 'USER_INPUT'), '{"type":"PLANNER_RESPONSE"}', step(0, 'PLANNER_RESPONSE'), '{"step_index":1,'].join('\n'), '00000001.jsonl'));

    expect('signs' in read && read.signs).toEqual({ chunked: true, unrecognized: 1, split: true });
    expect(readSteps(join(tmpdir(), 'volant-no-such', 'transcript_full.jsonl'))).toMatchObject({ error: expect.stringContaining('could not be read') });
  });

  it('exports a session’s conversation, none before it reported one, and an error for an unreadable transcript, never an empty history', () => {
    expect(exportAgy({ nativeSessionId: null }, () => RECORDED)).toEqual([]);
    expect((exportAgy({ nativeSessionId: 'c1' }, () => RECORDED) as unknown[]).length).toBeGreaterThan(5);
    expect(exportAgy({ nativeSessionId: 'c1' }, () => join(tmpdir(), 'volant-no-such.jsonl'))).toMatchObject({ error: expect.any(String) });
    expect(userText('no tags')).toBe('no tags');
    expect(readFileSync(RECORDED, 'utf8')).not.toMatch(/@gmail|Users\\\\Jon/);
  });
});

describe('the step shape audit', () => {
  it('reads or ignores every step type of the recorded conversation and ERROR_MESSAGE (agy 1.5.16), and no type is both', () => {
    const read = readSteps(RECORDED);
    const types = 'error' in read ? [] : read.steps.map((step) => step.type);

    expect(types.length).toBeGreaterThan(0);
    expect([...types, 'ERROR_MESSAGE'].filter((type) => !STEP_READ.has(type) && !Object.hasOwn(STEP_IGNORED, type))).toEqual([]);
    expect([...STEP_READ].filter((type) => Object.hasOwn(STEP_IGNORED, type))).toEqual([]);
  });
});
