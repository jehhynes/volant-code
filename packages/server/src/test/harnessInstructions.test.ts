import { describe, expect, it } from 'vitest';
import { claudeHarness } from '@volant/claude';
import type { ClaudeReportPorts, ClaudeRunnerPorts, ClaudeSignalPorts, ClaudeStopPorts, HeldResumePorts, MarkerWatchPorts } from '@volant/claude';
import { codexHarness } from '@volant/codex';
import type { CodexReadPorts, CodexRunnerPorts, CodexStopPorts, ThreadResumePorts } from '@volant/codex';
import { conversationRules } from '@volant/domain/conversation/conversationRules';
import type { Exec, HarnessInstructions } from '@volant/domain/contract/harness';

const exec: Exec = async () => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false });
const INSTRUCTIONS: Record<string, HarnessInstructions> = {
  claude: claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec, settingsPath: '', held: {} as HeldResumePorts, stops: {} as ClaudeStopPorts, signals: { onHolderGone: () => {} } as unknown as ClaudeSignalPorts, markers: {} as Omit<MarkerWatchPorts, 'read'>, reports: {} as ClaudeReportPorts, runners: { held: {}, background: {} } as unknown as ClaudeRunnerPorts }).instructions,
  codex: codexHarness({ conversation: {} as never, exec, appServer: { request: async () => ({}), close: () => {} }, codexHome: '', env: {}, threads: {} as ThreadResumePorts, stops: {} as Omit<CodexStopPorts, 'consoles'>, reads: {} as CodexReadPorts, consoles: { ensure: async () => {}, end: async () => {}, close: async () => {}, unended: () => [] }, runners: { thread: {}, exec: {} } as unknown as CodexRunnerPorts, titles: { title: () => null } }).instructions,
};

describe("the harnesses' instructions", () => {
  it("add Codex's file mention line after the state rule, nothing for Claude or a harness not registered, and no way to ask but a card", () => {
    const dir = 'D:/git/app/.wip/artifacts/w7';
    const shared = conversationRules(dir, undefined);

    expect(conversationRules(dir, INSTRUCTIONS['claude'])).toBe(shared);
    expect(conversationRules(dir, INSTRUCTIONS['codex'])).toBe(shared.replace('`ready for review`.\n\n### Questions', `\`ready for review\`.\n${INSTRUCTIONS['codex']!.view}\n\n### Questions`));
    expect(INSTRUCTIONS['codex']!.view).toMatch(/^- In a message, `@path`/);
    expect(shared).not.toMatch(/request_user_input|question report|AskUserQuestion/);
  });
});