import { describe, expect, it } from 'vitest';
import { codeModeSettings } from '../../sessions/codeMode.js';
import { structuredResumeArgs, structuredStartArgs } from '../args.js';
import { StreamReader } from '../stream.js';
import type { ToolRequest } from '../stream.js';
import { answerLine, DENIED, KEEP_PLANNING, nativeRequest } from '../requests.js';
import { recorded, stdout } from './fixtures.js';
import { structuredCommands } from '../../conversation/adapter.js';

/** The recorded run's first `can_use_tool` request for `tool`, as the stream reader keeps it. */
function request(name: string, tool: string): ToolRequest {
  const reader = new StreamReader();

  for (const { seq, line } of stdout(name)) reader.line(seq, line);
  return [...reader.requests.values()].find((one) => one.toolName === tool)!;
}

/** What the recorded run answered that request with. */
function recordedAnswer(name: string, id: string): unknown {
  return recorded(name).find((one) => one.dir === 'out' && one.e['type'] === 'control_response' && (one.e['response'] as Record<string, unknown>)['request_id'] === id)!.e;
}

describe('requests as cards (§8)', () => {
  it('asks AskUserQuestion as questions and answers with the choice under its question text, as the recorded run did', () => {
    const asked = request('permission', 'AskUserQuestion');
    const card = nativeRequest(asked, null);

    expect(card).toEqual({ shape: 'request', id: asked.requestId, title: 'Claude asks you', kind: 'question', questions: [{ id: 'q0', question: 'Do you prefer red or blue?', options: ['Red', 'Blue'] }], decisions: [] });
    expect(answerLine(asked, { q0: 'Blue' })).toEqual(recordedAnswer('permission', asked.requestId));
    expect(() => answerLine(asked, {})).toThrow('Answer "Do you prefer red or blue?" first.');
  });

  it('asks a multi-select question with several options, joined in the answer', () => {
    const asked = request('multi-select', 'AskUserQuestion');

    expect(nativeRequest(asked, null).questions).toEqual([{ id: 'q0', question: 'Which fruits do you like?', options: ['apple', 'pear', 'plum'], multiple: true }]);
    expect(answerLine(asked, { q0: 'apple, plum' })).toEqual(recordedAnswer('multi-select', asked.requestId));
  });

  it('shows ExitPlanMode as the plan with Approve plan and Keep planning', () => {
    const plan = request('plan', 'ExitPlanMode');

    expect(nativeRequest(plan, null)).toMatchObject({ kind: 'permission', title: expect.stringContaining('Create `hello.txt`'), decisions: [{ id: 'allow', label: 'Approve plan' }, { id: 'deny', label: 'Keep planning' }] });
    expect(answerLine(plan, 'deny')).toEqual({ type: 'control_response', response: { subtype: 'success', request_id: plan.requestId, response: { behavior: 'deny', message: KEEP_PLANNING } } });
  });

  it('allows or denies any other tool, and draws a request it cannot answer with no decisions', () => {
    const bash = request('permission', 'Bash');

    expect(answerLine(bash, 'allow')).toMatchObject({ response: { response: { behavior: 'allow', updatedInput: { command: 'echo hi > out.txt' } } } });
    expect(answerLine(bash, 'deny')).toMatchObject({ response: { response: { behavior: 'deny', message: DENIED } } });
    expect(nativeRequest(bash, 'Volant Code may have missed a question from Claude.')).toMatchObject({ decisions: [], uncertain: 'Volant Code may have missed a question from Claude.' });
  });
});

describe('what a card says about a request Claude sends', () => {
  /** A `can_use_tool` request for `tool` with `body` beside its input. */
  const asked = (tool: string, input: unknown, body: Record<string, unknown> = {}): ToolRequest => ({
    requestId: 'r1', seq: 1, toolName: tool, toolUseId: null, request: { subtype: 'can_use_tool', tool_name: tool, input, ...body }, settled: false, answered: false,
  });
  const title = (tool: string, input: unknown, body?: Record<string, unknown>) => nativeRequest(asked(tool, input, body), null).title;

  it("names a tool's file, path, URL or description, preferring its display name, and only the tool when it says nothing", () => {
    expect(title('Edit', { file_path: 'src/a.ts', description: 'Fix it' })).toBe('Edit: src/a.ts');
    expect(title('Glob', { path: 'src' })).toBe('Glob: src');
    expect(title('WebFetch', { url: 'https://example.com' }, { display_name: 'Fetch' })).toBe('Fetch: https://example.com');
    expect(title('Task', { description: 'Find the tests' })).toBe('Task: Find the tests');
    expect(title('mcp__x__y', {}, { description: 'Reads a page' })).toBe('mcp__x__y: Reads a page');
    expect(title('Bash', { command: '  ' })).toBe('Claude asks to use Bash.');
    expect(nativeRequest({ ...asked('Bash', null), request: { input: 'none' } }, null).title).toBe('Claude asks to use A tool.');
  });

  it('asks several questions together, takes plain option strings, and cannot answer a question list it cannot read', () => {
    const card = nativeRequest(asked('AskUserQuestion', { questions: [{ question: 'Colour?', options: ['Red', { label: 'Blue' }, { label: ' ' }, 7] }, { question: 'Size?' }, { options: ['no question'] }] }), null);

    expect(card).toMatchObject({ title: 'Claude asks you some questions', kind: 'question', questions: [{ id: 'q0', question: 'Colour?', options: ['Red', 'Blue'] }, { id: 'q1', question: 'Size?', options: [] }] });
    expect(nativeRequest(asked('AskUserQuestion', { questions: 'Colour?' }), null)).toMatchObject({ kind: 'unsupported', questions: [] });
  });

  it('asks to leave plan mode when the plan is missing, and offers no decision while it cannot be answered', () => {
    expect(nativeRequest(asked('ExitPlanMode', {}), null).title).toBe('Claude asks to leave plan mode.');
    expect(nativeRequest(asked('ExitPlanMode', { plan: 'Do it.' }), 'Volant Code may have missed a question from Claude.')).toMatchObject({ title: 'Do it.', decisions: [] });
  });
});

describe('Deny with the operator\'s reason (§16 q7)', () => {
  const deny = (request: ToolRequest, answer: unknown) => answerLine(request, answer) as { response: { response: Record<string, unknown> } };

  it('offers the card\'s field with Deny and Keep planning only, and none on a card it cannot answer', () => {
    expect(nativeRequest(request('permission', 'Bash'), null).decisions).toEqual([{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny', reason: 'Reason for Deny (optional)' }]);
    expect(nativeRequest(request('plan', 'ExitPlanMode'), null).decisions).toEqual([{ id: 'allow', label: 'Approve plan' }, { id: 'deny', label: 'Keep planning', reason: 'What to change in the plan (optional)' }]);
    expect(nativeRequest(request('permission', 'Bash'), 'Volant Code may have missed a question from Claude.').decisions).toEqual([]);
  });

  it('sends the operator\'s words after the fixed message\'s opening, and the fixed message for blank words', () => {
    const bash = request('permission', 'Bash');
    const plan = request('plan', 'ExitPlanMode');

    expect(deny(bash, { decision: 'deny', reason: '  Use yarn, not npm.  ' })).toEqual({ type: 'control_response', response: { subtype: 'success', request_id: bash.requestId, response: { behavior: 'deny', message: 'The operator denied this in Volant Code: Use yarn, not npm.' } } });
    expect(deny(plan, { decision: 'deny', reason: 'Add a test step.' }).response.response).toEqual({ behavior: 'deny', message: 'The operator wants to keep planning: Add a test step.' });
    expect(deny(bash, { decision: 'deny', reason: '   ' }).response.response).toEqual({ behavior: 'deny', message: DENIED });
    expect(deny(plan, { decision: 'deny' }).response.response).toEqual({ behavior: 'deny', message: KEEP_PLANNING });
  });

  it('refuses words with Allow and an answer of another shape', () => {
    const bash = request('permission', 'Bash');

    expect(() => answerLine(bash, { decision: 'allow', reason: 'Go.' })).toThrow('Expected Allow or Deny.');
    expect(() => answerLine(bash, { decision: 'deny', reason: 7 })).toThrow('Expected Allow or Deny.');
    expect(() => answerLine(bash, { decision: 'deny', reason: 'x', also: 'y' })).toThrow('Expected Allow or Deny.');
    expect(() => answerLine(bash, ['deny'])).toThrow('Expected Allow or Deny.');
  });
});

describe('structured arguments (§4)', () => {
  const action = { permissionMode: 'manual', name: 'Task 7', model: 'haiku', contract: 'Report to Volant Code.', cwd: 'C:/work/repo', workItemId: 7 };

  it('starts with stream-json on both pipes and the stdio permission prompt tool, Code Mode in the settings env block, and no terminal-only prompt', () => {
    const args = structuredStartArgs(action, 'native-1', true);

    expect(args.slice(0, 11)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio', '--session-id']);
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'manual', '-n', 'Task 7', '--model', 'haiku']));
    expect(args.at(-1)).toBe(codeModeSettings(true));
    expect(JSON.parse(args.at(-1)!).env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');

    const prompt = args[args.indexOf('--append-system-prompt') + 1]!;

    expect(prompt.startsWith('Report to Volant Code.')).toBe(true);
    expect(prompt).not.toContain('Focus view');
    expect(prompt).not.toContain('Links in this terminal');
  });

  it('resumes with the stdio permission prompt tool and Code Mode, and no model', () => {
    const args = structuredResumeArgs('native-1', 'auto', 'C:/work/repo/.volant/artifacts/7', true);

    expect(args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'stdio', '--resume', 'native-1']));
    expect(args).not.toContain('--model');
    expect(JSON.parse(args.at(-1)!).env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');
  });
});

describe('structured slash commands (§6)', () => {
  it('offers what system/init names, skills included, without the terminal-only built-ins, and keeps /compact', () => {
    const reader = new StreamReader();

    for (const { seq, line } of stdout('compact')) reader.line(seq, line);

    const names = structuredCommands(reader.init, [{ name: 'compact', description: 'Clear the conversation history but keep a summary in context.' }]).map((one) => one.name);

    expect(names).toContain('compact');
    expect(names).not.toContain('clear');
    expect(names).not.toContain('model');
    expect(structuredCommands(null, [{ name: 'clear', description: '' }, { name: 'compact', description: 'Keep a summary.' }])).toEqual([{ name: 'compact', description: 'Keep a summary.' }]);
  });
});