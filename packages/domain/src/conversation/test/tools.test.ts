import { describe, expect, it } from 'vitest';
import { isStageReport, isVolantCommand, LABEL_CHARS, runningLabel, toolLabel } from '../tools.js';

describe('tool call labels', () => {
  it("shows a target's first line cut at LABEL_CHARS, a long path by its end, and no report credential", () => {
    expect(toolLabel('Bash', `npm run verify -- --force ${'x'.repeat(60)}\nsecond line`)).toBe(`Bash: npm run verify -- --force ${'x'.repeat(60)}`);
    expect(toolLabel('Bash', `npm run verify -- --force ${'x'.repeat(200)}`)).toBe(`Bash: ${`npm run verify -- --force ${'x'.repeat(200)}`.slice(0, LABEL_CHARS - 1)}…`);
    expect(toolLabel('Bash', `curl -H "X: vsc_${'A'.repeat(43)}" ${'x'.repeat(200)}`)).toBe(`Bash: ${`curl -H "X: vsc_[redacted]" ${'x'.repeat(200)}`.slice(0, LABEL_CHARS - 1)}…`);
    // Redacted before the cut, so no part of a credential stays at a path's end.
    expect(toolLabel('Read', `C:/${'d/'.repeat(80)}vsc_${'A'.repeat(43)}`, true)).toBe(`Read: …${`C:/${'d/'.repeat(80)}vsc_[redacted]`.slice(-(LABEL_CHARS - 1))}`);
    expect(toolLabel('Read', `C:/${'d/'.repeat(80)}notes.txt`, true)).toBe(`Read: …${`C:/${'d/'.repeat(80)}notes.txt`.slice(-(LABEL_CHARS - 1))}`);
    expect(toolLabel('TodoWrite', '')).toBe('TodoWrite');
  });

  it('names the newest running call and counts the others', () => {
    expect(runningLabel([])).toBeNull();
    expect(runningLabel(['Bash: npm test'])).toBe('Bash: npm test');
    expect(runningLabel(['Bash: npm test', 'Read: a.ts', 'Grep: TODO'])).toBe('Grep: TODO and 2 more');
  });

  it("knows Volant Code's report and session commands as the contract writes them, and nothing else", () => {
    expect(isVolantCommand('node "C:/Users/a/.volant/server.js" report stage s1 "2/3 testing"')).toBe(true);
    expect(isVolantCommand("node /home/a/.volant/server.js session send s1 --text @msg.md")).toBe(true);
    expect(isVolantCommand('"C:\\Program Files\\nodejs\\node.exe" "C:/Users/a/.volant/server.js" report done s1')).toBe(true);
    expect(isVolantCommand('node server.js --stop')).toBe(false);
    expect(isVolantCommand('grep "server.js report" docs/testing.md')).toBe(false);
    expect(isVolantCommand('npm test')).toBe(false);
    expect(isStageReport('node "C:/Users/a/.volant/server.js" report stage s1 "2/3 testing"')).toBe(true);
    expect(isStageReport('"C:\\Program Files\\nodejs\\node.exe" "C:/Users/a/.volant/server.js" report done s1')).toBe(false);
  });
});
