import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HOOK_SOURCE, launchFiles } from '../script.js';
import { emptyHooks, hookState, parseEvent, runningCalls, withEvent } from '../../sessions/events.js';
import { callLabel, readSteps, stepCalls } from '../../transcript/steps.js';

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

  it('logs a call’s arguments whole, which label it as its transcript step and an ACP tool_call do', () => {
    const { run, files } = setup();
    const asked = payloads('run1').find((payload) => payload['hookEventName'] === 'PreToolUse')!;
    const read = readSteps(join(FIXTURES, 'transcript_full.jsonl'));

    if ('error' in read) throw new Error(read.error);
    run(asked);

    const hooks = readFileSync(files.events, 'utf8').trim().split('\n').map((line) => parseEvent(JSON.parse(line) as Record<string, unknown>)!).reduce(withEvent, emptyHooks());
    const step = stepCalls('c', read.steps)[0]!;

    expect(hooks.running.get(asked['stepIdx'] as number)?.args).toEqual((asked['toolCall'] as { args: unknown }).args);
    // `agy` 1.6.1's ACP tool_call carries the same arguments as `rawInput`.
    expect(runningCalls(hooks)).toEqual([step.label]);
    expect(callLabel('run_command', { CommandLine: 'git status --short', WaitMsBeforeAsync: 5000, toolSummary: 'Git status check' })).toBe(step.label);
  });

  it('leaves out arguments longer than 4,000 characters whole, and the label never shows a report credential near that cut', () => {
    const { run, files } = setup();
    const credential = `vsc_${'k'.repeat(43)}`;
    const asked = payloads('run1').find((payload) => payload['hookEventName'] === 'PreToolUse')!;
    const call = (step: number, command: string) => ({ ...asked, stepIdx: step, toolCall: { ...(asked['toolCall'] as object), args: { CommandLine: command } } });
    // At the start of a command too long to log whole; across the command line's 4,000-character cut; inside arguments short enough to log.
    const commands = [`curl -H "Authorization: ${credential}" ${'x'.repeat(4_000)}`, `${'echo a; '.repeat(497)}curl ${credential}`, `curl -H "${credential}" ${'y'.repeat(3_800)}`];

    commands.forEach((command, at) => run(call(at + 2, command)));

    const lines = readFileSync(files.events, 'utf8').trim().split('\n');
    const events = lines.map((line) => parseEvent(JSON.parse(line) as Record<string, unknown>)!);

    expect(lines.map((line) => (JSON.parse(line) as { args: unknown }).args === null)).toEqual([true, true, false]);
    expect(events[1]!.cmd).toHaveLength(4_000);
    expect(events[1]!.cmd).toContain('vsc_k');

    const labels = runningCalls(events.reduce(withEvent, emptyHooks()));

    expect(labels).toHaveLength(3);
    expect(labels.join('\n')).not.toMatch(/vsc_k/);
    expect(labels[0]).toBe(`run_command: curl -H "Authorization: vsc_[redacted]" ${'x'.repeat(120 - 41)}…`);
    expect(labels[2]).toMatch(/^run_command: curl -H "vsc_\[redacted\]" y+…$/);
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
