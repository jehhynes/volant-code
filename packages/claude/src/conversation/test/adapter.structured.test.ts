import { t } from '@volant/shared/language/serverTexts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import type { DeliveryOutcome, ResolveGuard } from '@volant/domain/contract/conversation';
import type { Ticket, WorkItem } from '@volant/domain/model';
import { ClaudeConversationAdapter } from '../adapter.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { PERMISSION_PROMPT } from '../../view.js';
import { ReplayHolder } from '../../structured/test/replay.js';
import { message, recordedUuid, setup, tick } from '../../structured/test/leg.js';
import { MemoryConversations, RecordingLog, settling } from './fakes.js';
import { HolderError } from '@volant/holder';

const REPO = 'C:\\work\\repo';
const guard: ResolveGuard = { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-structured-permissions-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Two background subagents asking at once, as spike S5 measured (rebuilt in `subagents.jsonl`), followed by a structured leg and read through
 * Claude's conversation adapter, whose ends are heard as the server hears them.
 */
async function asking(answering?: (line: Record<string, unknown>, holder: ReturnType<typeof setup>['holder']) => void) {
  const leg = setup('subagents');
  const ended: Array<[string, PermissionRequest, PermissionEnd]> = [];
  const conversations = new MemoryConversations();
  const adapter = new ClaudeConversationAdapter(
    {
      store: {
        sessions: { session: () => leg.stored() },
        work: { workItem: () => ({ id: 1, ticketId: 1, playbook: null }) as WorkItem, ticket: () => ({ id: 1, source: 'adhoc' }) as Ticket },
        conversations,
      },
      transcripts: new ClaudeTranscripts(join(dir, 'projects')),
      claudeConfig: join(dir, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => 5_000,
      newId: () => 'id',
      log: () => {},
      sessionLog: (session) => new RecordingLog(conversations, session.id, session.workItemId),
      delivery: settling(conversations),
      structured: { sessions: leg.sessions, input: leg.input },
      permissionEnded: (sessionId, request, end) => ended.push([sessionId, request, end]),
    },
    () => {},
  );
  const access = leg.holder.access();
  // A control response's write goes to `answering` first, which stands for what Claude does while it is written.
  const writePipe = async (session: string, launch: string, data: string) => {
    const line = JSON.parse(data) as Record<string, unknown>;

    if (line['type'] === 'control_response') answering?.(line, leg.holder);
    return access.writePipe(session, launch, data);
  };
  const live = await leg.sessions.follow('s1', 'L1', { ...access, writePipe } as never, true);

  void leg.sessions.control(live, { subtype: 'initialize' });
  await tick();
  await leg.send(`m-${recordedUuid('subagents', 0)}`, 'Start two background agents.');
  await vi.waitFor(() => expect(adapter.permissions!.open(leg.stored())).toHaveLength(2));

  const responses = () => leg.holder.writes.filter((one) => one['type'] === 'control_response').map((one) => (one['response'] as Record<string, unknown>)['response']);

  return { ...leg, adapter, conversations, permissions: adapter.permissions!, live, ended, responses };
}

describe("a structured leg's permission requests as permission cards (design §6.1)", () => {
  it("knows a structured leg's requests once its launch is followed and its reattach initialize settled them", async () => {
    const { permissions, stored, live } = await asking();

    expect(permissions.ready!(stored())).toBe(true);
    live.recovering = true;
    expect(permissions.ready!(stored())).toBe(false);
    // A failed initialize shows its requests as uncertain cards, which hold messages themselves.
    live.recovering = false;
    live.uncertain = t('claude.missed.note');
    expect(permissions.ready!(stored())).toBe(true);
    expect(permissions.ready!({ ...stored(), launchId: 'L2' })).toBe(false);
    expect(permissions.ready!({ ...stored(), launchId: 'L2', state: 'ended' })).toBe(true);
  });

  it("shows two subagents' requests at once, each with its asker, why, and its suggestions kept where Claude says", async () => {
    const { permissions, stored, responses } = await asking();
    const [a, b] = permissions.open(stored());

    expect(a).toEqual({
      id: 'L1:e29d7b10-4c2a-4f3e-9d1b-2a3c4d5e6f70',
      tool: 'Bash',
      summary: 'echo a > sa.txt',
      detail: 'Write a into sa.txt',
      // The rebuilt run gives each task_started the task ID of its agent's `agent_id`, as the terminal's background task IDs equal the hooks'
      // agent IDs; that this holds for structured legs is unmeasured (a live acceptance check), and the label falls back to "subagent".
      asker: { kind: 'agent', label: 'general-purpose agent' },
      why: 'This command requires approval',
      since: 1_000,
      expires: null,
      decisions: [
        { id: 'allow', kind: 'allow-once', label: 'Allow once' },
        { id: 'always', kind: 'allow-always', label: `Allow \`echo a *\` in this project and the folder \`${REPO}\` for this session` },
        { id: 'deny', kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for "Deny" (optional)' } },
      ],
      more: false,
      notNow: null,
    });
    expect(b).toMatchObject({ id: 'L1:b39b8c21-5d3b-4a4f-8e2c-3b4d5e6f7081', summary: 'echo b > sb.txt' });
    expect(stored()).toMatchObject({ state: 'waiting', stateDetail: PERMISSION_PROMPT });
    // The oldest holds messages; nothing is answered until the operator answers.
    expect(permissions.blocker(stored())).toEqual({ requestId: a!.id });
    expect(responses()).toEqual([]);
  });

  it('answers them out of order, each by its own ID, and notes each answer once with the device', async () => {
    const { permissions, stored, responses, ended, live } = await asking();
    const [a, b] = permissions.open(stored());

    expect(await permissions.answer(stored(), b!.id, { decision: 'deny', reason: 'Use the file name sc.txt instead.' }, 'Phone', guard)).toBeUndefined();
    expect(responses()).toEqual([{ behavior: 'deny', message: 'The operator denied this in Volant Code: Use the file name sc.txt instead.' }]);
    expect(permissions.open(stored()).map((one) => one.id)).toEqual([a!.id]);

    await permissions.answer(stored(), a!.id, { decision: 'always' }, 'Desktop', guard);
    // The whole set goes back as Claude offered it.
    expect(responses()[1]).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'echo a > sa.txt', description: 'Write a into sa.txt' },
      updatedPermissions: [
        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo a *' }], behavior: 'allow', destination: 'localSettings' },
        { type: 'addDirectories', directories: [REPO], destination: 'session' },
      ],
    });
    // Subagent b asks again; the tool results of answered requests end nothing more.
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));
    expect(ended.map(([, request, end]) => [request.id, end])).toEqual([
      [b!.id, { how: 'answered', kind: 'deny', from: 'Phone' }],
      [a!.id, { how: 'answered', kind: 'allow-always', from: 'Desktop' }],
    ]);
    await expect(permissions.answer(stored(), a!.id, { decision: 'allow' }, 'Phone', guard)).rejects.toThrow('This prompt has changed. Answer the card again.');
  });

  it("notes on another open card of the same set that the rule just saved may cover it, and leaves it open with its buttons", async () => {
    const { permissions, stored, holder } = await asking();
    const [a, b] = permissions.open(stored());

    await permissions.answer(stored(), b!.id, { decision: 'deny' }, 'Phone', guard);
    // Another call of agent a's with the same suggestions, before its answer.
    const request = JSON.parse(holder.lines.find((line) => line.includes('e29d7b10'))!) as { request: Record<string, unknown> };

    holder.emit({ type: 'control_request', request_id: 'same-set', request: { ...request.request, tool_use_id: 'toolu_echo_a_again' } });
    await permissions.answer(stored(), a!.id, { decision: 'always' }, 'Phone', guard);

    const other = permissions.open(stored()).find((one) => one.id === 'L1:same-set');

    expect(other).toMatchObject({ why: `This command requires approval ${t('claude.mayCover.note')}`, notNow: null });
    expect(other!.decisions.map((one) => one.id)).toEqual(['allow', 'always', 'deny']);

    // A request of the same set Claude asks after the rule was saved is its own.
    holder.emit({ type: 'control_request', request_id: 'after', request: { ...request.request, tool_use_id: 'toolu_echo_a_after' } });
    await vi.waitFor(() => expect(permissions.open(stored()).find((one) => one.id === 'L1:after')).toMatchObject({ why: 'This command requires approval' }));
  });

  it('ends a request Claude cancels withdrawn, and one still open when the process exits gone, each once', async () => {
    const { permissions, stored, sessions, live, ended, holder } = await asking();
    const [a, b] = permissions.open(stored());

    await permissions.answer(stored(), b!.id, { decision: 'deny' }, 'Phone', guard);
    await permissions.answer(stored(), a!.id, { decision: 'allow' }, 'Phone', guard);
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));

    const retry = permissions.open(stored())[0]!;

    void sessions.control(live, { subtype: 'interrupt' });
    await vi.waitFor(() => expect(permissions.open(stored())).toEqual([]));
    expect(ended.slice(2).map(([, request, end]) => [request.id, end])).toEqual([[retry.id, { how: 'withdrawn', why: t('claude.withdrawn.note') }]]);

    holder.emit({ type: 'control_request', request_id: 'late', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_late' } });
    holder.exit(1, '');
    expect(ended.slice(3).map(([, request, end]) => [request.id, end])).toEqual([['L1:late', { how: 'gone', why: t('harness.processEnded.note') }]]);
  });

  it("notes Claude's cancel read while an answer is written as the end, not the answer, whether or not the write went", async () => {
    const cancel = (line: Record<string, unknown>, holder: ReturnType<typeof setup>['holder']) => holder.emit({ type: 'control_cancel_request', request_id: (line['response'] as Record<string, unknown>)['request_id'] });
    const written = await asking(cancel);
    const [, b] = written.permissions.open(written.stored());

    await written.permissions.answer(written.stored(), b!.id, { decision: 'deny' }, 'Phone', guard);
    expect(written.ended.map(([, request, end]) => [request.id, end])).toEqual([[b!.id, { how: 'withdrawn', why: t('claude.withdrawn.note') }]]);

    const refused = await asking((line, holder) => {
      cancel(line, holder);
      throw new HolderError('The terminal host refused it.', true);
    });
    const [, other] = refused.permissions.open(refused.stored());

    await expect(refused.permissions.answer(refused.stored(), other!.id, { decision: 'deny' }, 'Phone', guard)).rejects.toThrow('The terminal host refused it.');
    expect(refused.ended.map(([, request, end]) => [request.id, end])).toEqual([[other!.id, { how: 'withdrawn', why: t('claude.withdrawn.note') }]]);
  });

  it('leaves a request whose answer may not have arrived to the evidence that follows', async () => {
    let lose = true;
    const { permissions, stored, ended, holder } = await asking(() => {
      if (lose) throw new HolderError('The terminal host did not answer.');
    });
    const [, b] = permissions.open(stored());

    await expect(permissions.answer(stored(), b!.id, { decision: 'deny' }, 'Phone', guard)).rejects.toThrow('The terminal host did not answer.');
    expect(permissions.open(stored()).find((one) => one.id === b!.id)).toMatchObject({ decisions: [], notNow: expect.stringContaining('tell whether Claude got the answer') });
    lose = false;
    holder.emit({ type: 'control_cancel_request', request_id: b!.id.slice('L1:'.length) });
    expect(ended.map(([, request, end]) => [request.id, end])).toEqual([[b!.id, { how: 'withdrawn', why: t('claude.withdrawn.note') }]]);
  });

  it('keeps AskUserQuestion a question, and refuses an answer from a page of an older build to a permission request', async () => {
    const { adapter, permissions, stored, responses, holder } = await asking();
    const [a] = permissions.open(stored());

    holder.emit({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }] }, tool_use_id: 'toolu_q' } });
    await vi.waitFor(() => expect(adapter.requests(stored())).toHaveLength(1));
    expect(adapter.requests(stored())[0]).toMatchObject({ id: 'q1', kind: 'question' });
    expect(permissions.open(stored())).toHaveLength(2);
    await expect(adapter.answer(stored(), a!.id.slice('L1:'.length), 'allow')).rejects.toThrow('Reload the page to answer.');
    expect(responses()).toEqual([]);
  });

  it('refuses an answer the card does not offer, words on Allow, and an answer the guard refuses, writing nothing', async () => {
    const { permissions, stored, responses } = await asking();
    const [a] = permissions.open(stored());

    await expect(permissions.answer(stored(), a!.id, { decision: 'setMode' }, 'Phone', guard)).rejects.toThrow('Choose one of the offered answers.');
    await expect(permissions.answer(stored(), a!.id, { decision: 'allow', reason: 'Go.' }, 'Phone', guard)).rejects.toThrow('You cannot add a reason to "Allow once".');
    await expect(permissions.answer(stored(), a!.id, { decision: 'allow' }, 'Phone', { ...guard, check: () => 'This session has ended.' })).rejects.toThrow('This session has ended.');
    await expect(permissions.answer(stored(), 'L0:e29d7b10-4c2a-4f3e-9d1b-2a3c4d5e6f70', { decision: 'allow' }, 'Phone', guard)).rejects.toThrow('This prompt has changed. Answer the card again.');
    expect(responses()).toEqual([]);
  });
});

describe("a structured leg's MCP servers that failed", () => {
  it('get one stored note each per launch, though every turn names them again', async () => {
    const t = await asking();
    // As Claude Code 2.1.356 writes it with a server whose command exits, each turn.
    const init = { type: 'system', subtype: 'init', mcp_servers: [{ name: 'broken', status: 'failed', source: 'dynamic' }, { name: 'docs', status: 'connected' }, { name: 'mail', status: 'needs-auth' }] };
    const notes = () => t.conversations.items('s1').flatMap((item) => (item.type === 'reply' && item.kind === 'note' ? [item.opening] : []));
    const note = 'Claude Code could not start the MCP server broken.';

    t.holder.emit(init);
    t.holder.emit(init);
    expect(notes()).toEqual([note]);

    const next = new ReplayHolder('multiturn', 's1', 'L2');

    t.setStored({ launchId: 'L2' });
    await t.sessions.follow('s1', 'L2', next.access(), true);
    next.emit(init);
    next.emit(init);
    expect(notes()).toEqual([note, note]);
    t.adapter.close();
    t.sessions.close();
  });
});

describe("Claude's adapter sending a dictated message to a structured leg", () => {
  it('writes the tagged words as dictated, with none of the terminal escaping', async () => {
    const leg = setup('multiturn');
    const conversations = new MemoryConversations();
    const adapter = new ClaudeConversationAdapter(
      {
        store: { sessions: { session: () => leg.stored() }, work: { workItem: () => null, ticket: () => null }, conversations },
        transcripts: new ClaudeTranscripts(join(dir, 'projects')),
        claudeConfig: join(dir, '.claude.json'),
        screen: async () => null,
        input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => { throw new Error('A structured leg is never typed into.'); }, cannotType: () => null },
        now: () => 1_000,
        newId: () => 'id',
        log: () => {},
        sessionLog: (session) => new RecordingLog(conversations, session.id, session.workItemId),
        delivery: settling(conversations),
        structured: { sessions: leg.sessions, input: leg.input },
      },
      () => {},
    );
    const live = await leg.sessions.follow('s1', 'L1', leg.holder.access(), true);

    void leg.sessions.control(live, { subtype: 'initialize' });
    await tick();

    const outcomes: DeliveryOutcome[] = [];
    const spoken = { ...message(`m-${recordedUuid('multiturn', 0)}`), origin: 'voice' as const, text: '/compact\tthe plan' };

    // The server sends the words after the voice tag as dictated (`typedText`).
    adapter.send(leg.stored(), spoken, '[voice] /compact\tthe plan', (outcome) => outcomes.push(outcome), { ...guard, pasting: () => {} });
    await vi.waitFor(() => expect(outcomes).toHaveLength(1));
    expect(leg.holder.writes.filter((line) => line['type'] === 'user').map((line) => (line['message'] as { content: unknown }).content)).toEqual(['[voice] /compact\tthe plan']);
    adapter.close();
    leg.sessions.close();
  });
});

describe("a structured leg's transcript", () => {
  it('adds no message for a queue line none of its messages match, as one a Stop gave back leaves', async () => {
    const t = await asking();
    const folder = join(dir, 'projects', 'C--work-repo');

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'native-1.jsonl'), `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(1_000).toISOString(), sessionId: 'native-1', content: 'Given back' })}\n`);
    t.adapter.readNow(t.stored());
    expect(t.conversations.checkpoint('s1')?.offset).toBeGreaterThan(0);
    expect(t.conversations.items('s1')).toEqual([]);
    t.adapter.close();
    t.sessions.close();
  });
});
