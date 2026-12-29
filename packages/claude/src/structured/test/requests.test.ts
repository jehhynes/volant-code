import { t } from '@volant/shared/language/serverTexts';
import { describe, expect, it } from 'vitest';
import { structuredResumeArgs, structuredStartArgs } from '../args.js';
import { StreamReader } from '../stream.js';
import type { ToolRequest } from '../stream.js';
import type { CardContext } from '../requests.js';
import { answerLine, DENIED, KEEP_PLANNING, nativeRequest, permissionLine, permissionRequest } from '../requests.js';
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

const ARTIFACTS = 'C:/work/repo/.volant/artifacts/w7';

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

  it('asks several questions together, takes plain option strings, and cannot answer a question list it cannot read', () => {
    const many = nativeRequest(asked('AskUserQuestion', { questions: [{ question: 'Color?', options: ['Red', { label: 'Blue' }, { label: ' ' }, 7] }, { question: 'Size?' }, { options: ['no question'] }] }), null);

    expect(many).toMatchObject({ title: 'Claude asks you some questions', kind: 'question', questions: [{ id: 'q0', question: 'Color?', options: ['Red', 'Blue'] }, { id: 'q1', question: 'Size?', options: [] }] });
    expect(nativeRequest(asked('AskUserQuestion', { questions: 'Color?' }), null)).toMatchObject({ kind: 'unsupported', questions: [] });
  });

  it('leaves every other tool to the permission card, so a page of an older build is told to reload', () => {
    expect(() => answerLine(request('permission', 'Bash'), 'allow')).toThrow('Reload the page to answer.');
  });
});

/** A `can_use_tool` request for `tool` with `body` beside its input. */
const asked = (tool: string, input: unknown, body: Record<string, unknown> = {}): ToolRequest => ({
  requestId: 'r1', seq: 1, toolName: tool, toolUseId: null, request: { subtype: 'can_use_tool', tool_name: tool, input, ...body }, settled: false, answered: false,
});
const context: CardContext = { agents: new Map<string, string>(), covered: new Set<string>(), uncertain: null };
const card = (one: ToolRequest, more: Partial<typeof context> = {}) => permissionRequest(one, 'L1', 7, { ...context, ...more });
const response = (one: ToolRequest, decision: string, reason?: string) => (permissionLine(one, { decision, ...(reason === undefined ? {} : { reason }) }) as { response: { request_id: string; response: Record<string, unknown> } }).response;
/** Spike S5's main-thread request: one exact rule Claude keeps in the project's local settings. */
const node = asked('Bash', { command: 'node -e "console.log(5)"', description: 'Run node one-liner that prints 5' }, {
  display_name: 'Bash',
  permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'node -e "console.log(5)"' }], behavior: 'allow', destination: 'localSettings' }],
  decision_reason: 'This command requires approval',
  decision_reason_type: 'other',
});

describe('a structured permission request as its card (design §3, §6.1)', () => {
  it('names the call, who asks and why, and offers allow once, its rule kept where Claude says, and Deny with words', () => {
    expect(card(node)).toEqual({
      id: 'L1:r1',
      tool: 'Bash',
      summary: 'node -e "console.log(5)"',
      detail: 'Run node one-liner that prints 5',
      asker: { kind: 'main' },
      why: 'This command requires approval',
      since: 7,
      expires: null,
      decisions: [
        { id: 'allow', kind: 'allow-once', label: 'Allow once' },
        { id: 'always', kind: 'allow-always', label: 'Allow `node -e "console.log(5)"` in this project' },
        { id: 'deny', kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for "Deny" (optional)' } },
      ],
      more: false,
      notNow: null,
    });
  });

  it('sends the whole suggestion set back as updatedPermissions as Claude offered it, and never a mode change', () => {
    const offered = node.request['permission_suggestions'];

    expect(response(node, 'always').response).toEqual({ behavior: 'allow', updatedInput: node.request['input'], updatedPermissions: offered });
    expect(response(node, 'allow').response).toEqual({ behavior: 'allow', updatedInput: node.request['input'] });

    const withMode = asked('Write', { file_path: 'new.txt', content: 'hi' }, { permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });

    expect(card(withMode).decisions.map((one) => one.id)).toEqual(['allow', 'deny']);
    expect(() => response(withMode, 'always')).toThrow('Choose one of the offered answers.');
  });

  it('names each rule and folder with where Claude keeps it, the session included', () => {
    const mixed = asked('Bash', { command: 'echo a > sa.txt' }, {
      permission_suggestions: [
        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo a *' }], behavior: 'allow', destination: 'localSettings' },
        { type: 'addDirectories', directories: ['C:\\work\\repo'], destination: 'session' },
      ],
    });
    const folder = asked('Bash', { command: 'echo x > x.txt' }, { permission_suggestions: [{ type: 'addDirectories', directories: ['C:\\work\\repo'], destination: 'session' }] });
    const tools = asked('WebFetch', { url: 'https://example.com' }, {
      permission_suggestions: [
        { type: 'addRules', rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }, { toolName: 'mcp__tinymcp__shout' }], destination: 'userSettings' },
      ],
    });

    expect(card(mixed).decisions.filter((one) => one.kind === 'allow-always').map((one) => one.label)).toEqual(['Allow `echo a *` in this project and the folder `C:\\work\\repo` for this session']);
    expect(card(folder).decisions).toEqual([
      { id: 'allow', kind: 'allow-once', label: 'Allow once' },
      { id: 'always', kind: 'allow-always', label: 'Allow the folder `C:\\work\\repo` for this session' },
      { id: 'deny', kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for "Deny" (optional)' } },
    ]);
    expect(card(tools).decisions.find((one) => one.id === 'always')?.label).toBe('Allow `WebFetch(domain:example.com)` and `mcp__tinymcp__shout` in your user settings');
    // Claude's PermissionUpdate requires a behavior: the allow the card says is sent.
    expect((response(tools, 'always').response['updatedPermissions'] as Array<Record<string, unknown>>)[0]?.['behavior']).toBe('allow');
  });

  it('offers no lasting answer when Claude says not to, or when a suggestion names a place or a rule it cannot say', () => {
    const offered = node.request['permission_suggestions'];
    const ids = (body: Record<string, unknown>) => card(asked('Bash', { command: 'ls' }, body)).decisions.map((one) => one.id);

    expect(ids({ permission_suggestions: offered, suppress_always_allow_rule: true })).toEqual(['allow', 'deny']);
    expect(ids({ permission_suggestions: offered, auto_mode_unchecked: true })).toEqual(['allow', 'deny']);
    expect(ids({ permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], destination: 'cliArg' }] })).toEqual(['allow', 'deny']);
    expect(ids({ permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'deny', destination: 'localSettings' }] })).toEqual(['allow', 'deny']);
    expect(ids({ permission_suggestions: [{ type: 'addRules', rules: [], destination: 'localSettings' }] })).toEqual(['allow', 'deny']);
    // A code span cannot show a backtick, so a rule or folder with one is not offered rather than shown as another rule.
    expect(ids({ permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo `pwd` *' }], destination: 'localSettings' }] })).toEqual(['allow', 'deny']);
    expect(ids({ permission_suggestions: [{ type: 'addDirectories', directories: ['C:\\odd`name'], destination: 'session' }] })).toEqual(['allow', 'deny']);
    expect(card(asked('Bash', { command: 'ls' }, { auto_mode_unchecked: true })).why).toBe('Auto mode could not check this call.');
    // Only the declared places count, not what every object inherits.
    expect(ids({ permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], destination: 'constructor' }] })).toEqual(['allow', 'deny']);
  });

  it('offers no lasting answer when any member of a set cannot be named, so the answer never sends a rule or folder the card left out', () => {
    // The recorded request with one malformed rule added: no lasting answer is offered, and one sent anyway is refused.
    const recordedRequest = request('permission', 'Bash');
    const suggestion = (recordedRequest.request['permission_suggestions'] as Array<Record<string, unknown>>)[0]!;
    const mixed = { ...recordedRequest, request: { ...recordedRequest.request, permission_suggestions: [{ ...suggestion, rules: [...(suggestion['rules'] as unknown[]), { ruleContent: 'rm -rf *' }] }] } };

    expect(card(recordedRequest).decisions.map((one) => one.id)).toEqual(['allow', 'always', 'deny']);
    expect(card(mixed).decisions.map((one) => one.id)).toEqual(['allow', 'deny']);
    expect(() => response(mixed, 'always')).toThrow('Choose one of the offered answers.');

    const ids = (suggestions: unknown[]) => card(asked('Bash', { command: 'ls' }, { permission_suggestions: suggestions })).decisions.map((one) => one.id);
    const rule = { toolName: 'Bash', ruleContent: 'ls *' };

    expect(ids([{ type: 'addRules', rules: [rule, { ruleContent: 'rm -rf *' }], behavior: 'allow', destination: 'localSettings' }])).toEqual(['allow', 'deny']);
    expect(ids([{ type: 'addRules', rules: [rule, 'Bash(rm *)'], behavior: 'allow', destination: 'localSettings' }])).toEqual(['allow', 'deny']);
    expect(ids([{ type: 'addRules', rules: [rule, { toolName: 'Bash', ruleContent: 7 }], behavior: 'allow', destination: 'localSettings' }])).toEqual(['allow', 'deny']);
    expect(ids([{ type: 'addDirectories', directories: ['C:\\work\\repo', 7], destination: 'session' }])).toEqual(['allow', 'deny']);
    expect(ids([{ type: 'addRules', rules: [rule], behavior: 'allow', destination: 'localSettings' }, { type: 'addDirectories', directories: [], destination: 'session' }])).toEqual(['allow', 'deny']);
  });

  it('sends the rules and folders its label names and no field Claude added beside them', () => {
    const extra = asked('Bash', { command: 'ls' }, {
      permission_suggestions: [
        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls *', scope: 'everything' }], behavior: 'allow', destination: 'localSettings', also: ['Bash(rm *)'] },
        { type: 'addDirectories', directories: ['C:\\work\\repo'], destination: 'session' },
      ],
    });

    expect(card(extra).decisions.find((one) => one.id === 'always')?.label).toBe('Allow `ls *` in this project and the folder `C:\\work\\repo` for this session');
    expect(response(extra, 'always').response['updatedPermissions']).toEqual([
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls *' }], behavior: 'allow', destination: 'localSettings' },
      { type: 'addDirectories', directories: ['C:\\work\\repo'], destination: 'session' },
    ]);
  });

  it("names a subagent by its task's label, else as a subagent, and notes a saved rule that may cover the call", () => {
    const sub = asked('Bash', { command: 'ls' }, { agent_id: 'a1' });

    expect(card(sub, { agents: new Map([['a1', 'general-purpose agent']]) }).asker).toEqual({ kind: 'agent', label: 'general-purpose agent' });
    expect(card(sub).asker).toEqual({ kind: 'agent', label: 'subagent' });
    expect(card(node, { covered: new Set(['r1']) }).why).toBe(`This command requires approval ${t('claude.mayCover.note')}`);
    expect(card(asked('Bash', { command: 'ls' }), { covered: new Set(['r2']) }).why).toBeNull();
  });

  it('shows the plan with Approve plan and Keep planning, and leaving plan mode when the plan is missing', () => {
    const plan = request('plan', 'ExitPlanMode');

    expect(card(plan)).toMatchObject({ tool: 'ExitPlanMode', summary: 'Context', detail: expect.stringContaining('Create `hello.txt`'), decisions: [{ id: 'allow', kind: 'allow-once', label: 'Approve plan' }, { id: 'deny', kind: 'deny', label: 'Keep planning', reason: { placeholder: 'What to change in the plan (optional)' } }] });
    expect(card(asked('ExitPlanMode', {}))).toMatchObject({ summary: 'Leave plan mode', detail: null });
    expect(response(plan, 'deny').response).toEqual({ behavior: 'deny', message: KEEP_PLANNING });
    expect(response(plan, 'allow').response).toEqual({ behavior: 'allow', updatedInput: plan.request['input'] });
  });

  it("names a tool's command, file or URL, preferring its display name, and shows no answer while it cannot be answered", () => {
    expect(card(asked('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }))).toMatchObject({ summary: 'src/a.ts', detail: '- a\n+ b' });
    expect(card(asked('WebFetch', { url: 'https://example.com', prompt: 'Read it' }, { display_name: 'Fetch' }))).toMatchObject({ tool: 'Fetch', summary: 'https://example.com', detail: 'Read it' });
    expect(card(asked('mcp__x__y', { page: 2 }))).toMatchObject({ summary: 'mcp__x__y', detail: '{\n  "page": 2\n}' });
    expect(card(request('permission', 'Bash'), { uncertain: 'Volant Code may have missed a question from Claude.' })).toMatchObject({ decisions: [], notNow: 'Volant Code may have missed a question from Claude.' });
  });
});

describe("Deny with the operator's reason (§16 q7)", () => {
  it("sends the operator's words after the fixed message's opening, and the fixed message for blank words", () => {
    const bash = request('permission', 'Bash');
    const plan = request('plan', 'ExitPlanMode');

    expect(response(bash, 'deny', '  Use yarn, not npm.  ')).toEqual({ subtype: 'success', request_id: bash.requestId, response: { behavior: 'deny', message: 'The operator denied this in Volant Code: Use yarn, not npm.' } });
    expect(response(plan, 'deny', 'Add a test step.').response).toEqual({ behavior: 'deny', message: 'The operator wants to keep planning: Add a test step.' });
    expect(response(bash, 'deny', '   ').response).toEqual({ behavior: 'deny', message: DENIED });
    expect(response(plan, 'deny').response).toEqual({ behavior: 'deny', message: KEEP_PLANNING });
  });
});

describe('structured arguments (§4)', () => {
  const settings = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1]!) as { env?: Record<string, string> } & Record<string, unknown>;
  const action = { kind: 'task' as const, permissionMode: 'acceptEdits', name: 'Task 7', model: 'haiku', contract: 'Report to Volant Code.', cwd: 'C:/work/repo', workItemId: 7, artifacts: ARTIFACTS };

  it('starts with stream-json on both pipes and the stdio permission prompt tool, Code Mode in the settings env block, and no terminal-only prompt', () => {
    const args = structuredStartArgs(action, 'native-1', true);

    expect(args.slice(0, 11)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio', '--session-id']);
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits', '-n', 'Task 7', '--model', 'haiku']));
    // Without Focus view, Claude Code adds no "Focus mode" section, which says only the final message is seen.
    expect(settings(args)).toEqual({ env: expect.any(Object), permissions: { allow: ['Read(//c/work/repo/.volant/artifacts/w*/**)', 'Edit(//c/work/repo/.volant/artifacts/w7/**)'] } });
    expect(settings(args).env?.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');
    expect(settings(structuredStartArgs(action, 'native-1', false))).not.toHaveProperty('env');

    const prompt = args[args.indexOf('--append-system-prompt') + 1]!;

    expect(prompt.startsWith('Report to Volant Code.')).toBe(true);
    expect(prompt).not.toContain('Focus view');
    expect(prompt).not.toContain('Links in this terminal');
    // The page draws a structured leg's AskUserQuestion as a card, so only terminal legs and children turn it off.
    expect(args).not.toContain('--disallowedTools');
  });

  it('resumes with the stdio permission prompt tool, Code Mode, the contract and the rules as a start has them, and no model', () => {
    const args = structuredResumeArgs('task', 'native-1', 'auto', 'Report to Volant Code.', ARTIFACTS, true);

    expect(settings(args)).toEqual({ env: expect.any(Object), permissions: { allow: ['Read(//c/work/repo/.volant/artifacts/w*/**)', 'Edit(//c/work/repo/.volant/artifacts/w7/**)'] } });
    expect(settings(args).env?.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');
    expect(settings(structuredResumeArgs('task', 'native-1', 'auto', 'C', ARTIFACTS, false))).not.toHaveProperty('env');

    expect(args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'stdio', '--resume', 'native-1']));
    // A folder's name is no pattern.
    expect(settings(structuredStartArgs({ ...action, artifacts: '/work/[a]*/w7' }, 'native-1', false))['permissions']).toEqual({ allow: ['Read(//work/\\[a\\]\\*/w*/**)', 'Edit(//work/\\[a\\]\\*/w7/**)'] });
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe(structuredStartArgs(action, 'native-1', true).at(-3));
    expect(args).not.toContain('--disallowedTools');
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--effort');
    expect(JSON.parse(args.at(-1)!).env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');
    expect(structuredResumeArgs('task', 'native-1', 'auto', 'C', ARTIFACTS, true, 'high')).toEqual(expect.arrayContaining(['--effort', 'high']));
    expect(structuredResumeArgs('task', 'native-1', 'auto', 'C', ARTIFACTS, true, 'high', 'claude-sonnet-5-5')).toEqual(expect.arrayContaining(['--model', 'claude-sonnet-5-5']));
    expect(structuredResumeArgs('task', 'native-1', 'auto', 'C', ARTIFACTS, true, 'high')).not.toContain('--model');
    expect(structuredStartArgs({ kind: 'task', permissionMode: 'auto', name: '', model: 'opus', effort: 'max', contract: 'C', artifacts: ARTIFACTS }, 'native-1', true)).toEqual(expect.arrayContaining(['--model', 'opus', '--effort', 'max']));
  });
});

describe("a structured child's arguments", () => {
  it('turn off AskUserQuestion at its start and resume, since a child asks its parent in its reply', () => {
    const child = { kind: 'child' as const, permissionMode: 'auto', name: 'Asker', model: null, contract: 'C', artifacts: ARTIFACTS };
    const off = ['--disallowedTools', 'AskUserQuestion'];
    const has = (args: string[]) => args.some((arg, index) => arg === off[0] && args[index + 1] === off[1]);

    expect(has(structuredStartArgs(child, 'native-1', true))).toBe(true);
    expect(has(structuredResumeArgs('child', 'native-1', 'auto', 'C', ARTIFACTS, true))).toBe(true);
    expect(has(structuredStartArgs({ ...child, kind: 'task' }, 'native-1', true))).toBe(false);
    expect(has(structuredResumeArgs('task', 'native-1', 'auto', 'C', ARTIFACTS, true))).toBe(false);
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