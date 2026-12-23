import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunningCalls, TerminalTools, createToolsLog, toolsLogPath } from '../tools.js';

const start = (id: string, command: string) => ({ e: 'start', id, tool: 'Bash', input: { command } });
const end = (id: string) => ({ e: 'end', id });

/** The label after replaying `lines` in order. */
function replay(...lines: Array<Record<string, unknown>>): string | null {
  const calls = new RunningCalls();

  for (const line of lines) calls.apply(line);
  return calls.label();
}

describe('RunningCalls', () => {
  it('shows the newest running call and how many others run, and leaves out Code Mode wrappers and Volant Code commands', () => {
    expect(replay({ e: 'turn' }, start('a', 'sleep 15; echo a'), start('b', 'sleep 25; echo b'))).toBe('Bash: sleep 25; echo b and 1 more');
    expect(replay(start('a', 'sleep 15; echo a'), start('b', 'sleep 25; echo b'), end('b'))).toBe('Bash: sleep 15; echo a');
    expect(replay({ e: 'start', id: 'r', tool: 'REPL', input: null }, start('v', 'node "C:/Users/a/.volant/server.js" report stage s1 "2/3 testing"'))).toBeNull();
  });

  it('ends only the denied call', () => {
    expect(replay(start('a', 'npm test'), start('b', 'rm -rf build'), end('b'))).toBe('Bash: npm test');
  });

  it('ends every call a batch settles, as an auto-mode prompt that expired fires no end of its own, and drops a later start of one', () => {
    expect(replay(start('a', 'npm test'), start('b', 'rm -rf build'), start('c', 'npm run lint'), { e: 'batch', ids: ['a', 'b'] })).toBe('Bash: npm run lint');
    expect(replay({ e: 'batch', ids: ['a'] }, start('a', 'echo a'))).toBeNull();
  });

  it("drops a start whose end came first, as async hooks may finish out of order", () => {
    expect(replay(end('a'), start('a', 'echo a'))).toBeNull();
  });

  it('empties the set at a turn end and at the next turn, after an interrupt that fired no hook', () => {
    expect(replay(start('a', 'npm test'), { e: 'stop' })).toBeNull();
    // Esc fires no hook; the next prompt's turn line empties the set.
    expect(replay(start('a', 'npm test'), { e: 'turn' }, start('b', 'npm run lint'))).toBe('Bash: npm run lint');
  });

  it("keeps a start that came after its turn's stop only until its end or the next turn", () => {
    // The page shows the set only while the session runs, which it does not after the stop.
    expect(replay(start('a', 'npm test'), { e: 'stop' }, start('late', 'echo late'))).toBe('Bash: echo late');
    expect(replay(start('a', 'npm test'), { e: 'stop' }, start('late', 'echo late'), end('late'))).toBeNull();
    expect(replay(start('a', 'npm test'), { e: 'stop' }, start('late', 'echo late'), { e: 'turn' })).toBeNull();
  });
});

describe('TerminalTools', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-tools-'));
    createToolsLog(dir, 'L1');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const append = (launch: string, ...lines: Array<Record<string, unknown> | string>) =>
    appendFileSync(toolsLogPath(dir, launch), lines.map((line) => (typeof line === 'string' ? line : `${JSON.stringify(line)}\n`)).join(''));

  it('reads what the log added, says when it added lines, and waits for a line still being written', () => {
    const tools = new TerminalTools(dir);

    append('L1', { e: 'turn' }, start('a', 'npm test'));
    expect(tools.read('s1', 'L1')).toBe(true);
    expect(tools.read('s1', 'L1')).toBe(false);
    // A call that started and ended since leaves the label, and still counts, also when a view read its lines first.
    append('L1', start('quick', 'ls'), end('quick'));
    expect(tools.activity('s1', 'L1')).toBe('Bash: npm test');
    expect(tools.read('s1', 'L1')).toBe(true);
    append('L1', '{"e":"start","id":"b","tool":"Grep","input":{"pattern":"TO');
    expect(tools.activity('s1', 'L1')).toBe('Bash: npm test');
    append('L1', 'DO"}}\n');
    expect(tools.activity('s1', 'L1')).toBe('Grep: TODO and 1 more');
  });

  it('gives the same set when a restarted server replays the same log', () => {
    append('L1', { e: 'turn' }, start('a', 'npm test'), end('x'), start('b', 'npm run lint'), end('a'), start('x', 'echo x'));
    const before = new TerminalTools(dir).activity('s1', 'L1');

    expect(before).toBe('Bash: npm run lint');
    expect(new TerminalTools(dir).activity('s1', 'L1')).toBe(before);
  });

  it("starts again from a new launch's own log, and shows nothing for a launch without one", () => {
    const tools = new TerminalTools(dir);

    append('L1', start('a', 'npm test'));
    expect(tools.activity('s1', 'L1')).toBe('Bash: npm test');
    createToolsLog(dir, 'L2');
    expect(tools.activity('s1', 'L2')).toBeNull();
    expect(tools.activity('s1', 'L3')).toBeNull();
  });
});
