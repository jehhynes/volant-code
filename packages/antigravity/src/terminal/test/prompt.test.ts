import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { promptKeys, readPrompt, screenPrompt } from '../prompt.js';

/** A screen recorded from a held `agy` 1.5.31 at 120 by 40, scrubbed. */
const rows = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', `screen-${name}.txt`), 'utf8').split('\n');

describe('readPrompt', () => {
  it('reads a command’s permission prompt: its command and its four options', () => {
    const prompt = readPrompt(rows('permission'))!;

    expect(prompt).toMatchObject({ kind: 'permission', call: 'git status --short', why: null, agent: null });
    expect(prompt.options.map((one) => [one.key, one.selected])).toEqual([['1', true], ['2', false], ['3', false], ['4', false]]);
    expect(prompt.options[2]!.label).toBe("Yes, and always allow for commands that start with 'git status --short' (Persist to settings.json)");
    expect(prompt.lines[0]).toBe('Requesting permission for:');
    expect(prompt.lines.at(-1)).toMatch(/Navigate · tab Amend/);
  });

  it('joins a long command and option labels that wrap onto the next rows', () => {
    const prompt = readPrompt(rows('permissionLong'))!;

    expect(prompt.call).toBe('Write-Output "alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu"');
    expect(prompt.options[1]!.label).toBe("Yes, and always allow in this conversation for commands that start with 'Write-Output \"alpha bravo charlie delta echo foxtrot golf hotel india juliett ki...'");
    expect(prompt.options).toHaveLength(4);
  });

  it('reads the "Reason:" a risk-reviewed prompt shows above the command', () => {
    const screen = rows('permission');
    const at = screen.indexOf('Requesting permission for:');
    const reasoned = [...screen.slice(0, at), 'Reason: The command reaches the network from outside', 'the sandbox.', '', ...screen.slice(at)];

    expect(readPrompt(reasoned)).toMatchObject({ kind: 'permission', why: 'The command reaches the network from outside the sandbox.', call: 'git status --short' });
  });

  it('keeps one identity wherever the cursor is, and another for another command', () => {
    const screen = rows('permission');
    const moved = screen.map((row) => row.replace('> 1. Yes', '  1. Yes').replace('  2. Yes', '> 2. Yes'));
    const other = screen.map((row) => row.replace('   git status --short', '   git log'));

    expect(readPrompt(moved)!.identity).toBe(readPrompt(screen)!.identity);
    expect(readPrompt(moved)!.options[1]!.selected).toBe(true);
    expect(readPrompt(other)!.identity).not.toBe(readPrompt(screen)!.identity);
  });

  it('reads a question menu, and the page’s prompt leaves out Write-in', () => {
    const prompt = readPrompt(rows('question'))!;

    expect(prompt).toMatchObject({ kind: 'question', call: 'Do you prefer tea or coffee?' });
    expect(screenPrompt(prompt)).toEqual({ id: prompt.identity, lines: prompt.lines, options: [{ key: '1', label: 'Tea', selected: true }, { key: '2', label: 'Coffee', selected: false }], next: false });
  });

  it('reads a subagent’s approval panel (AG26) with its agent, tool and command', () => {
    expect(readPrompt(rows('subagentPanel'))).toMatchObject({ kind: 'subagent', agent: 'self', tool: 'Bash', call: 'Get-Date -Format yyyy', options: [] });
  });

  it('reads no prompt on an idle, running or declined screen', () => {
    for (const name of ['idle', 'running', 'declined', 'subagentIdle', 'interrupted']) expect(readPrompt(rows(name))).toBeNull();
  });
});

describe('promptKeys', () => {
  it('presses a digit alone, which agy takes with no Enter, and Esc to skip', () => {
    expect(promptKeys([], '2')).toEqual({ keys: ['2'], confirm: false });
    expect(promptKeys([], 'escape')).toEqual({ keys: ['\u001b'], confirm: false });
  });
});
