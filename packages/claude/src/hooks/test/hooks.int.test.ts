import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_SOURCE, TOOL_INPUT_LIMIT } from '../hooks.js';
import { TerminalTools } from '../../terminal/tools.js';

/** The test's environment without the variables the hook reads, so a run inside a Volant Code session's terminal, which sets VOLANT_LAUNCH, gives the same result. */
const HOOK_ENV: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'VOLANT_LAUNCH'));

describe('hook writer', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-hook-'));
    writeFileSync(join(dir, 'hook.mjs'), HOOK_SOURCE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(payload: unknown, env: NodeJS.ProcessEnv = HOOK_ENV, args: string[] = []): { status: number | null; stdout: string } {
    const result = spawnSync(process.execPath, [join(dir, 'hook.mjs'), ...args], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env });

    return { status: result.status, stdout: result.stdout };
  }

  const markerPath = () => join(dir, 'activity', 'abc-123.json');

  it("carries a permission request's tool to the permission_prompt notification that replaces its marker", () => {
    const written = () => JSON.parse(readFileSync(markerPath(), 'utf8'));

    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'PowerShell' });
    expect(written()).toMatchObject({ event: 'PermissionRequest', toolName: 'PowerShell', promptTool: 'PowerShell' });
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' });
    expect(written()).toMatchObject({ event: 'Notification', toolName: null, promptTool: 'PowerShell' });
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' });
    expect(written().promptTool).toBe('PowerShell');

    // A notification after any other event, or with no marker, carries none.
    run({ session_id: 'abc-123', hook_event_name: 'PostToolBatch' });
    expect(written().promptTool).toBeNull();
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' });
    expect(written().promptTool).toBeNull();
    run({ session_id: 'abc-123', hook_event_name: 'SessionEnd' });
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' });
    expect(written().promptTool).toBeNull();
  });

  it("records a Code Mode process's launch, and keeps a clear, fork or resume start source across later events of the session ID", () => {
    const written = () => JSON.parse(readFileSync(markerPath(), 'utf8'));
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };

    run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source: 'startup' }, held);
    expect(written()).toMatchObject({ event: 'SessionStart', launch: 'launch-1', startSource: null });
    run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source: 'clear' }, held);
    run({ session_id: 'abc-123', hook_event_name: 'UserPromptSubmit' }, held);
    run({ session_id: 'abc-123', hook_event_name: 'Stop' }, held);
    expect(written()).toMatchObject({ event: 'Stop', launch: 'launch-1', startSource: 'clear' });

    // Compaction keeps the session ID, so it keeps how the ID began.
    run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source: 'compact' }, held);
    expect(written()).toMatchObject({ event: 'SessionStart', source: 'compact', startSource: 'clear' });
    run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source: 'startup' }, held);
    expect(written()).toMatchObject({ startSource: null });

    for (const source of ['fork', 'resume']) {
      run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source }, held);
      run({ session_id: 'abc-123', hook_event_name: 'PostToolBatch' }, held);
      expect(written()).toMatchObject({ event: 'PostToolBatch', startSource: source });
    }
  });

  it("keeps the permission mode of a launch's latest event that says one", () => {
    const written = () => JSON.parse(readFileSync(markerPath(), 'utf8'));
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };

    // Claude Code 2.1.356's payloads as a plan was approved with auto mode (M213).
    run({ session_id: 'abc-123', hook_event_name: 'UserPromptSubmit', permission_mode: 'plan' }, held);
    expect(written().permissionMode).toBe('plan');
    run({ session_id: 'abc-123', hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', permission_mode: 'auto' }, held);
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' }, held);
    expect(written()).toMatchObject({ event: 'Notification', permissionMode: 'auto' });
    // Another launch may have started in another mode.
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' }, { ...held, VOLANT_LAUNCH: 'launch-2' });
    expect(written().permissionMode).toBeNull();
  });

  /** Hook payloads of the permission prompts spike's steps S1 and S2 (Claude Code 2.1.346), rebuilt in the shape the hooks receive. */
  const recorded = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'permission-hooks.json'), 'utf8')) as Array<{ run: string; payload: Record<string, unknown> }>;
  const permissionLog = () => join(dir, 'activity', 'launch-1.permissions.jsonl');
  const logLines = () => readFileSync(permissionLog(), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);

  it("appends each agent's permission requests, batches, denials, the main thread's background agents and permission notifications to a launch's permission log", () => {
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };

    run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source: 'startup' }, held);
    writeFileSync(permissionLog(), '');

    for (const event of recorded.filter((one) => one.run === 's1')) {
      run(event.payload, held);
    }

    run({ session_id: 'abc-123', hook_event_name: 'PermissionDenied', agent_id: 'agent-1', agent_type: 'general-purpose', tool_name: 'Bash', tool_input: { command: 'rm x' }, reason: 'Denied by auto mode' }, held);
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions: [] } }, held);

    const lines = logLines();
    const asks = lines.filter((line) => line['e'] === 'ask');

    // S1 asked twice on the main thread and once from a background subagent; a question writes no line.
    expect(asks.map((line) => [line['agentType'], line['tool']])).toEqual([[null, 'Bash'], [null, 'Bash'], ['general-purpose', 'Bash']]);
    expect(lines.every((line) => line['sid'] === 'abc-123' && typeof line['at'] === 'number')).toBe(true);
    // Each request's input is found again in the batch that ran its call, by agent and hash.
    for (const ask of asks) {
      expect(lines.some((line) => line['e'] === 'done' && line['agent'] === ask['agent'] && (line['calls'] as Array<Record<string, unknown>>).some((call) => call['tool'] === 'Bash' && call['hash'] === ask['hash'] && typeof call['id'] === 'string'))).toBe(true);
    }
    // The Stop while the background subagent ran lists it; a Stop of a subagent writes no line.
    const subagent = asks[2]!['agent'];
    expect(lines.filter((line) => line['e'] === 'tasks').some((line) => (line['agents'] as string[]).includes(subagent as string))).toBe(true);
    expect(lines.filter((line) => line['e'] === 'notified').map((line) => line['type'])).toEqual(['permission_prompt', 'permission_prompt']);
    expect(lines.filter((line) => line['e'] === 'denied')).toEqual([expect.objectContaining({ agent: 'agent-1', tool: 'Bash', reason: 'Denied by auto mode' })]);
  });

  it("names its permission log line from a permission request's marker, and from the notification after it, by the time the hook ran", () => {
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };

    mkdirSync(join(dir, 'activity'), { recursive: true });
    writeFileSync(permissionLog(), '');
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } }, held);
    const [ask] = logLines();

    expect(JSON.parse(readFileSync(markerPath(), 'utf8')).promptAt).toBe(ask!['at']);
    run({ session_id: 'abc-123', hook_event_name: 'Notification', notification_type: 'permission_prompt' }, held);
    expect(JSON.parse(readFileSync(markerPath(), 'utf8'))).toMatchObject({ event: 'Notification', promptAt: ask!['at'] });
  });

  it("hashes an input by its values whatever their keys' order, and keeps their types apart", () => {
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };

    mkdirSync(join(dir, 'activity'), { recursive: true });
    writeFileSync(permissionLog(), '');
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Agent', tool_input: { prompt: 'p', run_in_background: true } }, held);
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Agent', tool_input: { run_in_background: true, prompt: 'p' } }, held);
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Agent', tool_input: { run_in_background: 'true', prompt: 'p' } }, held);

    const [one, reordered, retyped] = logLines().map((line) => line['hash']);

    expect(reordered).toBe(one);
    expect(retyped).not.toBe(one);
  });

  it('loses no line when many hooks and the tracker append to one log at once', async () => {
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };
    const hooks = 16;

    mkdirSync(join(dir, 'activity'), { recursive: true });
    writeFileSync(permissionLog(), '');

    // Inputs near the log's limit, as long commands are.
    const runs = Array.from({ length: hooks }, (_, index) => new Promise<void>((resolve) => {
      const child = spawn(process.execPath, [join(dir, 'hook.mjs')], { env: held, stdio: ['pipe', 'ignore', 'ignore'] });

      child.on('exit', () => resolve());
      child.stdin.end(JSON.stringify({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', agent_id: `agent-${index}`, agent_type: 'general-purpose', tool_name: 'Bash', tool_input: { command: 'x'.repeat(8_000) } }));
    }));
    const tracker = Array.from({ length: hooks }, (_, index) => appendFileSync(permissionLog(), `${JSON.stringify({ e: 'left', id: `launch-1:${index}`, how: 'gone', at: index })}\n`));

    await Promise.all(runs);

    const lines = logLines();
    expect(tracker).toHaveLength(hooks);
    expect(new Set(lines.filter((line) => line['e'] === 'ask').map((line) => line['agent'])).size).toBe(hooks);
    expect(lines.filter((line) => line['e'] === 'left')).toHaveLength(hooks);
  });

  it("writes no permission line without the launch's log, as for a structured launch, nor without VOLANT_LAUNCH, and never creates the log", () => {
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } }, { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' });
    expect(existsSync(permissionLog())).toBe(false);

    writeFileSync(permissionLog(), '');
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
    // The prompt-suggestion agent, whose type is empty, is not one that asks.
    run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', agent_id: 'a1', agent_type: '', tool_name: 'Bash', tool_input: { command: 'ls' } }, { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' });
    expect(readFileSync(permissionLog(), 'utf8')).toBe('');
  });

  it('records no launch or start source for a session without VOLANT_LAUNCH', () => {
    const env = { ...HOOK_ENV };

    delete env['VOLANT_LAUNCH'];
    run({ session_id: 'abc-123', hook_event_name: 'SessionStart', source: 'clear' }, env);
    run({ session_id: 'abc-123', hook_event_name: 'Stop' }, { ...env, VOLANT_LAUNCH: '' });

    const marker = JSON.parse(readFileSync(markerPath(), 'utf8'));

    expect('launch' in marker).toBe(false);
    expect('startSource' in marker).toBe(false);
  });

  it('writes a marker, ignores subagent events, deletes it on SessionEnd, and always exits 0 silently', () => {
    expect(run({ session_id: 'abc-123', hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'x'.repeat(600), cwd: 'D:/x' })).toEqual({ status: 0, stdout: '' });

    const marker = JSON.parse(readFileSync(markerPath(), 'utf8'));
    expect(marker).toEqual({
      v: 1,
      sessionId: 'abc-123',
      event: 'StopFailure',
      at: expect.any(Number),
      cwd: 'D:/x',
      notificationType: null,
      source: null,
      toolName: null,
      promptTool: null,
      promptAt: null,
      backgroundTasks: 0,
      backgroundTypes: [],
      error: 'rate_limit',
      errorMessage: 'x'.repeat(500),
    });

    run({ session_id: 'abc-123', agent_id: 'sub', hook_event_name: 'PostToolBatch' });
    expect(JSON.parse(readFileSync(markerPath(), 'utf8')).event).toBe('StopFailure');

    run({ session_id: 'abc-123', hook_event_name: 'Stop', background_tasks: [{}, {}] });
    expect(JSON.parse(readFileSync(markerPath(), 'utf8'))).toMatchObject({ event: 'Stop', backgroundTasks: 2, backgroundTypes: ['unknown', 'unknown'], error: null, errorMessage: null });

    // As Claude Code 2.1.330 lists them.
    run({ session_id: 'abc-123', hook_event_name: 'Stop', background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: 'sleeper', agent_type: 'general-purpose' }, { id: 'b1', type: 'shell', status: 'running', description: 'Sleep', command: 'sleep 25' }] });
    expect(JSON.parse(readFileSync(markerPath(), 'utf8'))).toMatchObject({ event: 'Stop', backgroundTasks: 2, backgroundTypes: ['subagent', 'shell'] });

    expect(run({ session_id: 'abc-123', hook_event_name: 'SessionEnd' })).toEqual({ status: 0, stdout: '' });
    expect(existsSync(markerPath())).toBe(false);

    expect(run('not json')).toEqual({ status: 0, stdout: '' });
    expect(run({ session_id: '../escape', hook_event_name: 'Stop' })).toEqual({ status: 0, stdout: '' });
    expect(existsSync(join(dir, 'escape.json'))).toBe(false);
  });

  describe("run by a launch's own tool entries", () => {
    const held = { ...HOOK_ENV, VOLANT_LAUNCH: 'launch-1' };
    const toolsLog = () => join(dir, 'activity', 'launch-1.tools.jsonl');
    const toolLines = () => readFileSync(toolsLog(), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    const tools = (payload: Record<string, unknown>) => run({ session_id: 'abc-123', ...payload }, held, ['tools']);

    beforeEach(() => {
      mkdirSync(join(dir, 'activity'), { recursive: true });
      writeFileSync(toolsLog(), '');
      writeFileSync(permissionLog(), '');
    });

    it("appends the main agent's call starts and ends and its turns' starts and ends, and nothing else", () => {
      expect(tools({ hook_event_name: 'UserPromptSubmit', prompt: 'go' })).toEqual({ status: 0, stdout: '' });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_cc_a', tool_input: { command: 'sleep 8; echo alpha', description: 'Wait', timeout: 9000 } });
      // Code Mode hands a script's result back inside the turn.
      tools({ hook_event_name: 'UserPromptSubmit', source: 'poll_event' });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'q1', tool_input: { questions: [] } });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'sub', agent_id: 'agent-1', tool_input: { command: 'ls' } });
      tools({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'toolu_cc_a' });
      tools({ hook_event_name: 'PermissionDenied', tool_name: 'Bash', tool_use_id: 'd1', tool_input: { command: 'rm x' } });
      tools({ hook_event_name: 'PostToolBatch', tool_calls: [{ tool_name: 'Bash', tool_input: { command: 'rm y' }, tool_use_id: 'x1' }, { tool_name: 'Read', tool_input: {} }] });
      tools({ hook_event_name: 'PostToolBatch', agent_id: 'agent-1', tool_calls: [{ tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'sub' }] });
      tools({ hook_event_name: 'Notification', notification_type: 'permission_prompt' });
      tools({ hook_event_name: 'StopFailure', error: 'server_error' });

      const lines = toolLines();

      expect(lines.every((line) => typeof line['at'] === 'number')).toBe(true);
      expect(lines.map(({ at: _at, ...line }) => line)).toEqual([
        { e: 'turn' },
        { e: 'start', id: 'toolu_cc_a', tool: 'Bash', input: { command: 'sleep 8; echo alpha', description: 'Wait' } },
        { e: 'end', id: 'toolu_cc_a' },
        { e: 'end', id: 'd1' },
        { e: 'batch', ids: ['x1'] },
        { e: 'stop' },
      ]);
      // It writes no marker and no permission line, which the global entries write.
      expect(existsSync(markerPath())).toBe(false);
      expect(readFileSync(permissionLog(), 'utf8')).toBe('');
    });

    it("leaves a permission wait's marker as it is when a parallel call starts or ends", () => {
      run({ session_id: 'abc-123', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }, held);
      const marker = readFileSync(markerPath(), 'utf8');
      const permissions = readFileSync(permissionLog(), 'utf8');

      tools({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: 'D:/repo/notes.txt' } });
      tools({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'r1' });

      expect(readFileSync(markerPath(), 'utf8')).toBe(marker);
      expect(readFileSync(permissionLog(), 'utf8')).toBe(permissions);
      expect(toolLines().map((line) => line['e'])).toEqual(['start', 'end']);
    });

    it('shows a call whose end the log took before its start as not running, and the calls still running', () => {
      tools({ hook_event_name: 'UserPromptSubmit', prompt: 'go' });
      tools({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'b1' });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'echo beta' } });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'a1', tool_input: { command: 'sleep 8; echo alpha' } });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: 'g1', tool_input: { pattern: 'TODO' } });

      expect(new TerminalTools(dir).activity('s1', 'launch-1')).toBe('Grep: TODO and 1 more');
    });

    it('keeps no input longer than its limit, and redacts a report credential in the label it gives', () => {
      const credential = `vsc_${'A'.repeat(43)}`;

      tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'long', tool_input: { command: `echo ${'x'.repeat(TOOL_INPUT_LIMIT)}` } });
      tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'secret', tool_input: { command: `curl -H "X-Token: ${credential}" https://example.test` } });

      expect(toolLines().map((line) => line['input'])).toEqual([null, { command: `curl -H "X-Token: ${credential}" https://example.test` }]);
      expect(new TerminalTools(dir).activity('s1', 'launch-1')).toBe('Bash: curl -H "X-Token: vsc_[redacted]" https://example.test and 1 more');
    });

    it("writes nothing without the launch's tools log, as for a structured launch, and never creates it", () => {
      rmSync(toolsLog());
      expect(tools({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'ls' } })).toEqual({ status: 0, stdout: '' });
      expect(existsSync(toolsLog())).toBe(false);
    });
  });
});
