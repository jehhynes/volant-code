import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLAUDE_INSTRUCTIONS, claudeHarness } from '@volant/claude';
import type { ClaudeReportPorts, ClaudeRunnerPorts, ClaudeSignalPorts, ClaudeStopPorts, HeldResumePorts, MarkerWatchPorts } from '@volant/claude';
import { codexHarness } from '@volant/codex';
import type { CodexInstructionPorts, CodexReadPorts, CodexRunnerPorts, CodexStopPorts, ThreadResumePorts } from '@volant/codex';
import { conversationRules } from '@volant/domain/conversation/conversationRules';
import { reportTools } from '@volant/domain/reports/reports';
import { sessionContract } from '@volant/domain/settings/template';
import type { Exec, HarnessInstructions } from '@volant/domain/contract/harness';

const fixture = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')) as T;

const exec: Exec = async () => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false });
const INSTRUCTIONS: Record<string, HarnessInstructions> = {
  claude: claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec, settingsPath: '', held: {} as HeldResumePorts, stops: {} as ClaudeStopPorts, signals: { onHolderGone: () => {} } as unknown as ClaudeSignalPorts, markers: {} as Omit<MarkerWatchPorts, 'read'>, reports: {} as ClaudeReportPorts, runners: { held: {}, background: {} } as unknown as ClaudeRunnerPorts }).instructions,
  codex: codexHarness({ conversation: {} as never, exec, appServer: { request: async () => ({}), close: () => {} }, codexHome: '', env: {}, threads: {} as ThreadResumePorts, stops: {} as Omit<CodexStopPorts, 'consoles'>, reads: {} as CodexReadPorts, consoles: { ensure: async () => {}, end: async () => {}, close: async () => {}, unended: () => [] }, instructions: {} as CodexInstructionPorts, runners: { thread: {}, exec: {} } as unknown as CodexRunnerPorts, titles: { title: () => null } }).instructions,
};

describe("the harnesses' instructions", () => {
  it('give every contract the server wrote before they moved into the harnesses, byte for byte', () => {
    const contracts = fixture<{ harness: string; reports: string[]; contract: string }[]>('server/src/reports/test/fixtures/contracts.json');
    const tools = reportTools();

    expect(new Set(contracts.map((one) => one.harness))).toEqual(new Set(['claude', 'codex']));

    for (const { harness, reports, contract } of contracts) {
      expect(sessionContract('s-1', 'node "C:/h/server.js" report', reports, INSTRUCTIONS[harness]!.ask, tools)).toBe(contract);
    }
  });

  it('give the conversation rules the server wrote before they moved into the harnesses, byte for byte', () => {
    const rules = fixture<{ harness: string; dir: string; rules: string }[]>('domain/src/conversation/test/fixtures/rules.json');

    expect(rules.map((one) => one.harness)).toEqual(['claude', 'claude', 'codex', 'codex']);

    for (const { harness, dir, rules: text } of rules) {
      expect(conversationRules(dir, INSTRUCTIONS[harness]!.rules)).toBe(text);
    }
  });

  it('offer only Codex sessions the question report, because a background Codex run cannot wait on the operator', () => {
    expect(INSTRUCTIONS['codex']!.questionReport).toBe(true);
    expect(INSTRUCTIONS['claude']!.questionReport).toBe(false);
  });

  it('leave the harness lines out of the conversation rules of a harness not registered', () => {
    const claude = conversationRules('D:/git/app/.wip/artifacts/w7', CLAUDE_INSTRUCTIONS.rules);
    const unknown = conversationRules('D:/git/app/.wip/artifacts/w7', undefined);

    expect(unknown).toBe(claude.replace(`${CLAUDE_INSTRUCTIONS.rules.view}\n`, '').replace(`${CLAUDE_INSTRUCTIONS.rules.ask}\n`, ''));
    expect(unknown).not.toContain('AskUserQuestion in this session');
    expect(unknown).not.toContain('request_user_input');
  });
});
