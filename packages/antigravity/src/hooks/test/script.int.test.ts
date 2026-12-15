import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HOOK_SOURCE, launchFiles } from '../script.js';
import { emptyHooks, hookState, parseEvent, withEvent } from '../../sessions/events.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
/** Hook payloads `agy` 1.5.31 gave a fresh start (run1) and a resumed launch that ran a subagent (run2). */
const payloads = (run: string) => readFileSync(join(FIXTURES, `hooks-${run}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Volant Code folder with the script and a recorded launch, and a transcript the payloads point at. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'volant-agy-hook-'));
  const folder = join(root, '.volant');
  const transcript = join(root, 'transcript_full.jsonl');

  dirs.push(root);
  mkdirSync(join(folder, 'activity'), { recursive: true });
  writeFileSync(join(folder, 'agy.mjs'), HOOK_SOURCE);
  writeFileSync(transcript, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT' })}\n`);

  const files = launchFiles(folder, 'L1');

  writeFileSync(files.events, '');
  writeFileSync(files.instructions, 'Report with server.js.');

  const run = (payload: Record<string, unknown>, env: Record<string, string> = { VOLANT_FOLDER: folder, VOLANT_LAUNCH: 'L1' }) => {
    const result = spawnSync(process.execPath, [join(folder, 'agy.mjs')], { input: JSON.stringify({ ...payload, transcriptPath: transcript }), env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8' });

    expect(result.status).toBe(0);
    return result.stdout;
  };

  return { folder, transcript, files, run };
}

const INJECTED = JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: 'Report with server.js.' } }] });

describe('the agy hook script', () => {
  it('injects at a fresh start once, then again only after a newer checkpoint, and logs every event', () => {
    const { run, transcript, files } = setup();
    const [start, invocation] = payloads('run1');

    expect(run(start!)).toBe(INJECTED);
    expect(run(invocation!)).toBe('');
    appendFileSync(transcript, `${JSON.stringify({ step_index: 9, type: 'CHECKPOINT' })}\n`);
    expect(run(invocation!)).toBe(INJECTED);
    expect(run(invocation!)).toBe('');

    const events = readFileSync(files.events, 'utf8').trim().split('\n').map((line) => parseEvent(JSON.parse(line) as Record<string, unknown>)!);

    expect(events.map((one) => one.e)).toEqual(['SessionStart', 'PreInvocation', 'PreInvocation', 'PreInvocation']);
    expect(JSON.parse(readFileSync(files.injected, 'utf8'))).toMatchObject({ injected: true, checkpoint: 9 });
  });

  it('injects at a resumed launch’s first model call, never for a subagent, and gives the parent’s turn end after its subagent’s (AG26)', () => {
    const { run, files } = setup();
    const outputs = payloads('run2').map((payload) => run(payload));

    // The resumed launch's first parent PreInvocation alone injects; the subagent's SessionStart and calls do not.
    expect(outputs.filter((out) => out !== '')).toEqual([INJECTED]);
    expect(outputs[0]).toBe(INJECTED);

    const hooks = readFileSync(files.events, 'utf8').trim().split('\n').map((line) => parseEvent(JSON.parse(line) as Record<string, unknown>)!).reduce(withEvent, emptyHooks());

    expect(hooks.subagents.size).toBe(1);
    expect(hookState(hooks)).toEqual({ state: 'idle', detail: null });
    // The latest tool call of any conversation, with its command line, names what a permission prompt asks about.
    expect(hooks.asked).toMatchObject({ e: 'PreToolUse', tool: expect.any(String) });
  });

  it('logs a tool call’s step and command line, which a permission card shows whole', () => {
    const { run, files } = setup();
    const asked = payloads('run1').find((payload) => payload['hookEventName'] === 'PreToolUse')!;

    expect(run(asked)).toBe('');
    expect(parseEvent(JSON.parse(readFileSync(files.events, 'utf8')) as Record<string, unknown>)).toMatchObject({ e: 'PreToolUse', tool: 'run_command', step: 2, cmd: 'git status --short' });
  });

  it('does nothing for an agy that another folder or no Volant Code started, or a launch it did not record', () => {
    const { run, folder } = setup();
    const [start] = payloads('run1');

    expect(run(start!, {})).toBe('');
    expect(run(start!, { VOLANT_FOLDER: join(folder, '..', 'other', '.volant'), VOLANT_LAUNCH: 'L1' })).toBe('');
    expect(run(start!, { VOLANT_FOLDER: folder, VOLANT_LAUNCH: 'L2' })).toBe('');
    expect(run(start!, { VOLANT_FOLDER: folder, VOLANT_LAUNCH: '../L1' })).toBe('');
    expect(existsSync(launchFiles(folder, 'L2').events)).toBe(false);
    expect(readFileSync(launchFiles(folder, 'L1').events, 'utf8')).toBe('');
  });
});
