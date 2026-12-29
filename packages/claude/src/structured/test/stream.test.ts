import { t } from '@volant/shared/language/serverTexts';
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { initializeAnswer, STREAM_IGNORED, STREAM_READ, StreamReader } from '../stream.js';
import type { StreamChange } from '../stream.js';
import { recorded, stdout } from './fixtures.js';
import { PERMISSION_PROMPT } from '../../view.js';

/** Reads a recorded run's stdout into a reader, collecting every change and the state after each line. */
function read(name: string, reader = new StreamReader(), until = Infinity): { reader: StreamReader; changes: StreamChange[]; states: Array<string | null> } {
  const changes: StreamChange[] = [];
  const states: Array<string | null> = [];

  for (const { seq, line } of stdout(name).filter((one) => one.seq <= until)) {
    changes.push(...reader.line(seq, line));
    states.push(reader.state === null ? null : `${reader.state.state}${reader.state.detail === null ? '' : `:${reader.state.detail}`}`);
  }

  return { reader, changes, states };
}

/** The UUIDs of the messages a run wrote, in order. */
function sent(name: string): string[] {
  return recorded(name).flatMap((one) => (one.dir === 'out' && one.e['type'] === 'user' ? [String(one.e['uuid'])] : []));
}

/** The seq of the first stdout line that matches. */
function seqOf(name: string, match: (e: Record<string, unknown>) => boolean): number {
  return stdout(name).find((one) => match(JSON.parse(one.line) as Record<string, unknown>))!.seq;
}

describe('StreamReader', () => {
  it('keeps the permission mode reported between turns until the next mode update', () => {
    const reader = new StreamReader();
    reader.line(1, JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'plan' }));
    reader.line(2, JSON.stringify({ type: 'system', subtype: 'status', status: null, permissionMode: 'default' }));
    reader.line(3, JSON.stringify({ type: 'system', subtype: 'status', status: 'requesting' }));
    expect(reader.permissionMode).toBe('default');
  });

  it('reads turns: running from the start of each, idle at its result, with every command accepted and finished', () => {
    const { reader, changes, states } = read('multiturn');
    const uuids = sent('multiturn');

    expect(states).toContain('running');
    expect(reader.state).toEqual({ state: 'idle', detail: null });
    expect(reader.inTurn).toBe(false);
    // Each message is confirmed by its own UUID, consumed once it started.
    for (const uuid of uuids) {
      expect(changes).toContainEqual({ type: 'accepted', uuid, consumed: true });
      expect(reader.commands.get(uuid)?.end).not.toBeNull();
    }

    expect(reader.unfinished()).toEqual([]);
    expect(reader.busy()).toBeNull();
    expect(reader.floor()).toBe(reader.last);
  });

  it('waits on a permission request until its tool result settles it, and keeps the floor below it meanwhile', () => {
    const name = 'permission';
    const request = seqOf(name, (e) => e['type'] === 'control_request');
    const during = read(name, new StreamReader(), request);

    expect(during.reader.state).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
    expect(during.reader.open().map((one) => one.toolName)).toEqual(['Bash']);
    expect(during.reader.floor()).toBeLessThan(request);
    expect(during.reader.busy()).not.toBeNull();

    const after = read(name);

    expect(after.reader.open()).toEqual([]);
    expect(after.reader.unsettled()).toEqual([]);
    expect(after.reader.floor()).toBe(after.reader.last);
  });

  it('reads an AskUserQuestion request as a question, not a permission prompt', () => {
    const name = 'permission';
    const questions = stdout(name).filter((one) => JSON.parse(one.line).type === 'control_request');
    const reader = new StreamReader();

    for (const { seq, line } of stdout(name).filter((one) => one.seq <= questions.at(-1)!.seq)) reader.line(seq, line);

    expect(reader.open().at(-1)?.toolName).toBe('AskUserQuestion');
    expect(reader.state).toEqual({ state: 'waiting', detail: null });
  });

  it('waits on a permission while ExitPlanMode is open beside AskUserQuestion, and on a question only while every open request is one', () => {
    const reader = new StreamReader();
    const request = (id: string, tool: string) => JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input: {}, tool_use_id: `t-${id}` } });

    reader.line(1, request('q', 'AskUserQuestion'));
    expect(reader.state).toEqual({ state: 'waiting', detail: null });
    reader.line(2, request('p', 'ExitPlanMode'));
    expect(reader.state).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
    reader.line(3, JSON.stringify({ type: 'control_cancel_request', request_id: 'p' }));
    expect(reader.state).toEqual({ state: 'waiting', detail: null });
  });

  it("ends a permission request once from Claude's evidence: canceled, its result with no answer from here, or answered while unfollowed", () => {
    const reader = new StreamReader();
    const request = (id: string, tool = 'Bash') => JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input: {}, tool_use_id: `t-${id}` } });
    const result = (id: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t-${id}` }] }, parent_tool_use_id: null });
    const ends = (changes: StreamChange[]) => changes.flatMap((one) => (one.type === 'ended' ? [[one.requestId, one.end]] : []));

    reader.line(1, request('cancelled'));
    expect(ends(reader.line(2, JSON.stringify({ type: 'control_cancel_request', request_id: 'cancelled' })))).toEqual([['cancelled', { how: 'withdrawn', why: t('claude.withdrawn.note') }]]);
    expect(ends(reader.line(3, JSON.stringify({ type: 'control_cancel_request', request_id: 'cancelled' })))).toEqual([]);

    reader.line(4, request('ran'));
    expect(ends(reader.line(5, result('ran')))).toEqual([['ran', { how: 'result' }]]);

    // Volant Code's own answer is noted where it is written; its result ends nothing more.
    reader.line(6, request('mine'));
    reader.answer('mine');
    expect(ends(reader.line(7, result('mine')))).toEqual([]);

    // A question's end is never a permission's.
    reader.line(8, request('q', 'AskUserQuestion'));
    expect(ends(reader.line(9, result('q')))).toEqual([]);

    reader.line(10, request('unseen'));
    const answer = { type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'running' }, pending_permission_requests: [] } };
    const changes: StreamChange[] = [];

    reader.initialized(answer, changes);
    reader.initialized(answer, changes);
    expect(ends(changes)).toEqual([['unseen', { how: 'gone', why: t('claude.answeredUnseen.note') }]]);
    expect(ends(reader.line(11, result('unseen')))).toEqual([]);
  });

  it("keeps the session waiting on a background agent's request after the main turn ends or a reattach reads it idle, and idle once it closes", () => {
    const reader = new StreamReader();
    const request = JSON.stringify({ type: 'control_request', request_id: 'bg', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, tool_use_id: 't-bg', agent_id: 'a1' } });

    reader.line(1, JSON.stringify({ type: 'command_lifecycle', command_uuid: 'c1', state: 'started' }));
    reader.line(2, request);
    reader.line(3, JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
    expect(reader.state).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
    reader.line(4, JSON.stringify({ type: 'control_cancel_request', request_id: 'bg' }));
    expect(reader.state).toEqual({ state: 'idle', detail: null });

    const again = new StreamReader();

    again.line(1, request);
    again.gap(false);
    again.initialized({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'idle' }, pending_permission_requests: [JSON.parse(request)] } });
    expect(again.state).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });

    // An interrupt then withdraws the request; with no turn running, its answer alone settles it.
    again.interrupting('int');
    again.line(2, JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'int', response: { still_queued: [] } } }));
    expect(again.settled()).toBe(true);
  });

  it("starts no turn on a background agent's lines after the main turn's result: idle while it writes, waiting without a turn while it asks", () => {
    const name = 'background-request';
    const firstResult = seqOf(name, (e) => e['type'] === 'result');
    const subagentLine = seqOf(name, (e) => e['type'] === 'assistant' && e['parent_tool_use_id'] != null);
    const request = seqOf(name, (e) => e['type'] === 'control_request');

    expect(subagentLine).toBeGreaterThan(firstResult);

    const writing = read(name, new StreamReader(), subagentLine);

    expect(writing.reader.state).toEqual({ state: 'idle', detail: null });
    expect(writing.reader.inTurn).toBe(false);

    const asking = read(name, new StreamReader(), request);

    expect(asking.reader.state).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
    expect(asking.reader.inTurn).toBe(false);
  });

  it("reads a recovered requires_action as a turn only when the main agent's request is pending", () => {
    const pending = (agent: string | null) => ({ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Write', input: {}, tool_use_id: 't', ...(agent === null ? {} : { agent_id: agent }) } });
    const recover = (agent: string | null) => {
      const reader = new StreamReader();

      reader.initialized({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'requires_action' }, pending_permission_requests: [pending(agent)] } });
      return reader;
    };

    expect(recover('a1').inTurn).toBe(false);
    expect(recover('a1').state).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
    expect(recover(null).inTurn).toBe(true);
  });

  it("names a subagent's requests by the Agent call its task started from", () => {
    const reader = new StreamReader();

    reader.line(1, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { subagent_type: 'general-purpose', prompt: 'Run it' } }, { type: 'tool_use', id: 'toolu_b', name: 'Agent', input: { prompt: 'Run it' } }] }, parent_tool_use_id: null }));
    reader.line(2, JSON.stringify({ type: 'system', subtype: 'task_started', task_id: 'agent-a', tool_use_id: 'toolu_a', task_type: 'local_agent' }));
    reader.line(3, JSON.stringify({ type: 'system', subtype: 'task_started', task_id: 'agent-b', tool_use_id: 'toolu_b', task_type: 'local_agent' }));
    reader.line(4, JSON.stringify({ type: 'system', subtype: 'task_started', task_id: 'shell', tool_use_id: 'toolu_c', task_type: 'local_bash' }));

    expect([...reader.agents]).toEqual([
      ['agent-a', 'general-purpose agent'],
      ['agent-b', 'subagent'],
    ]);
  });

  it('shows its background subagents and its unanswered Agent calls working, and neither once they end', () => {
    const reader = new StreamReader();

    reader.line(1, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { prompt: 'Look' } }, { type: 'tool_use', id: 'toolu_r', name: 'Read', input: { file_path: 'a' } }] }, parent_tool_use_id: null }));
    reader.line(2, JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'agent-b', task_type: 'local_agent' }, { task_id: 'shell', task_type: 'local_bash' }] }));
    expect(reader.runningAgents()).toEqual({ tasks: new Set(['agent-b']), agentCalls: new Set(['toolu_a']), recent: null });

    reader.line(3, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a' }] }, parent_tool_use_id: null }));
    reader.line(4, JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }));
    expect(reader.runningAgents()).toEqual({ tasks: new Set(), agentCalls: new Set(), recent: null });
  });

  it('settles an interrupt during a prompt on its answer, the result and the command canceled; the cancel removes the request', () => {
    const name = 'interrupt-prompt';
    const reader = new StreamReader();
    const lines = stdout(name);
    const interrupt = recorded(name).find((one) => one.dir === 'out' && (one.e['request'] as { subtype?: string } | undefined)?.subtype === 'interrupt')!;
    const at = seqOf(name, (e) => e['type'] === 'control_request');

    for (const { seq, line } of lines.filter((one) => one.seq <= at)) reader.line(seq, line);

    reader.interrupting(String(interrupt.e['request_id']));
    expect(reader.settled()).toBe(false);

    const changes: StreamChange[] = [];
    let settledAt: string | null = null;

    for (const { seq, line } of lines.filter((one) => one.seq > at)) {
      changes.push(...reader.line(seq, line));

      if (settledAt === null && reader.settled()) settledAt = String(JSON.parse(line).type);
    }

    // The last of the three is the command's `cancelled`.
    expect(settledAt).toBe('command_lifecycle');
    expect(reader.open()).toEqual([]);
    // The interrupt marker's transcript line places the "Interrupted." note.
    expect(changes).toContainEqual(expect.objectContaining({ type: 'result', interrupted: true, limit: false, failure: null, marker: 'b2d9d87b-230c-4d4f-8181-063083e7e74c' }));
    // The interrupted command had started: its message was sent; the interruption is the turn's outcome.
    expect(changes.filter((change) => change.type === 'dropped')).toEqual([]);
  });

  it('drops only a command canceled before it was consumed (G-D)', () => {
    const reader = new StreamReader();
    const line = (seq: number, e: object) => reader.line(seq, JSON.stringify(e));

    line(1, { type: 'command_lifecycle', command_uuid: 'a', state: 'queued' });
    line(2, { type: 'command_lifecycle', command_uuid: 'a', state: 'started' });
    line(3, { type: 'command_lifecycle', command_uuid: 'b', state: 'queued' });

    expect(line(4, { type: 'command_lifecycle', command_uuid: 'b', state: 'cancelled' })).toEqual([{ type: 'dropped', uuid: 'b' }]);
    expect(line(5, { type: 'command_lifecycle', command_uuid: 'a', state: 'cancelled' })).toEqual([]);
  });

  it('keeps the message of an API-error turn, whose started command is canceled without an interrupt, and fails the turn (D2)', () => {
    const { reader, changes } = read('api-error');
    const [uuid] = sent('api-error');

    expect(changes).toContainEqual({ type: 'accepted', uuid, consumed: true });
    expect(changes.filter((change) => change.type === 'dropped')).toEqual([]);
    expect(reader.commands.get(uuid!)?.end).toBe('cancelled');
    expect(reader.state?.state).toBe('failed');
    expect(changes).toContainEqual(expect.objectContaining({ type: 'result', interrupted: false, limit: false }));
  });

  it('reads a background task apart from the turn: idle after its turn while it runs, then a turn without a command when it ends', () => {
    const name = 'background';
    const firstResult = seqOf(name, (e) => e['type'] === 'result');
    const during = read(name, new StreamReader(), firstResult);

    expect(during.reader.background).toEqual(['shell']);
    expect(during.reader.state).toEqual({ state: 'idle', detail: null });

    const after = read(name);

    expect(after.reader.background).toEqual([]);
    // The task's end started a turn with no command, which ran and ended.
    expect(after.states.slice(firstResult)).toContain('running');
    expect(after.reader.state).toEqual({ state: 'idle', detail: null });
  });

  it('keeps the floor below a queued command folded into the running turn until both complete (D3)', () => {
    const name = 'fold';
    const [first, second] = sent(name);
    const queuedB = seqOf(name, (e) => e['type'] === 'command_lifecycle' && e['command_uuid'] === second && e['state'] === 'queued');
    const during = read(name, new StreamReader(), queuedB);

    expect(during.reader.floor()).toBeLessThan(seqOf(name, (e) => e['command_uuid'] === first && e['state'] === 'queued'));
    expect(during.reader.busy()).toBe('A turn is running.');

    const after = read(name);

    expect(after.reader.commands.get(first!)?.end).toBe('completed');
    expect(after.reader.commands.get(second!)?.end).toBe('completed');
    expect(after.changes.filter((change) => change.type === 'result')).toHaveLength(1);
  });

  it('takes pending requests from a reattach initialize and counts the rest as answered (D1)', () => {
    const reader = new StreamReader();
    const request = (id: string, tool: string) => ({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input: {}, tool_use_id: `t-${id}` } });

    reader.line(1, JSON.stringify(request('r1', 'Bash')));
    reader.line(2, JSON.stringify(request('r2', 'Bash')));
    reader.initialized({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'requires_action', work_in_flight: { background_tasks: 0, session_crons: 1 } }, pending_permission_requests: [request('r2', 'Bash')] } });

    expect(reader.open().map((one) => one.requestId)).toEqual(['r2']);
    expect(reader.requests.get('r1')?.answered).toBe(true);
    // An answered request holds the floor until its tool result.
    expect(reader.floor()).toBe(0);
    expect(reader.crons).toBe(1);
  });

  it('trusts no quiet point after a gap until a fresh initialize answers idle with nothing pending, or a later result', () => {
    const answer = (state: string, background = 0, crons = 0) => ({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: state, work_in_flight: { background_tasks: background, session_crons: crons } }, pending_permission_requests: [] } });

    // A reattach to an idle session, which writes no `result` until its next turn.
    for (const lost of [true, false]) {
      const reader = new StreamReader();

      reader.gap(lost);
      expect(reader.busy()).not.toBeNull();
      reader.initialized(answer('idle'));
      expect(reader.busy()).toBeNull();
    }

    for (const [state, background, crons] of [['running', 0, 0], ['idle', 1, 0], ['idle', 0, 1]] as const) {
      const reader = new StreamReader();

      reader.gap();
      reader.initialized(answer(state, background, crons));
      expect(reader.busy()).not.toBeNull();
      reader.line(5, JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
      expect(reader.busy()).toBeNull();
    }
  });

  it('counts the background tasks a recovery answer reports when the replay shows no list of them, until the next list', () => {
    const reader = new StreamReader();

    reader.gap();
    reader.initialized({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'idle', work_in_flight: { background_tasks: 2, session_crons: 0 } }, pending_permission_requests: [] } });
    expect(reader.background).toEqual(['other', 'other']);
    reader.line(5, JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }));
    expect(reader.background).toEqual([]);
  });

  it('reads a turn ended at a usage limit as a limit, not a failure', () => {
    const reader = new StreamReader();

    reader.line(1, JSON.stringify({ type: 'assistant', error: 'rate_limit', message: { content: [] } }));
    const changes = reader.line(2, JSON.stringify({ type: 'result', subtype: 'success', is_error: true, terminal_reason: 'blocking_limit' }));

    expect(changes).toEqual([{ type: 'result', interrupted: false, limit: true, failure: null, marker: null }]);
    expect(reader.state).toEqual({ state: 'failed', detail: 'rate_limit' });
  });

  it("shows the CLI's own API retries as the state detail", () => {
    const { states } = read('api-retry');

    expect(states).toContain('running:Retrying the API request (2 of 10)');
  });

  it("reads a recorded initialize answer's pending requests beside its inner response, and takes an error or a missing list as no evidence", () => {
    const answers = recorded('permission').filter((one) => one.dir === 'in' && one.e['type'] === 'control_response').map((one) => one.e);

    expect(answers.map(initializeAnswer)[0]).toMatchObject({ state: 'idle', background: 0, crons: 0, pending: [] });
    expect(initializeAnswer({ type: 'control_response', response: { subtype: 'error', request_id: 'i', error: 'busy' } })).toBeNull();
    expect(initializeAnswer({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'idle' } }, pending_permission_requests: [] })).toBeNull();
  });
  it('drops a message only on evidence that the CLI queued it and never took it, read with no gap (G-D)', () => {
    const lines = (uuid: string, ...states: string[]) => states.map((state) => JSON.stringify({ type: 'command_lifecycle', command_uuid: uuid, state }));
    const dropped = (reader: StreamReader, raw: string[]) => raw.flatMap((line, index) => reader.line(index + 1, line)).filter((change) => change.type === 'dropped');

    expect(dropped(new StreamReader(), lines('u1', 'queued', 'cancelled'))).toEqual([{ type: 'dropped', uuid: 'u1' }]);
    // Its queued line was not read, as after a reattach above the floor.
    expect(dropped(new StreamReader(), lines('u2', 'cancelled'))).toEqual([]);
    // Replayed, so taken, though its started line was not read.
    expect(dropped(new StreamReader(), [...lines('u3', 'queued'), JSON.stringify({ type: 'user', uuid: 'u3', isReplay: true, message: { role: 'user', content: 'hi' } }), ...lines('u3', 'cancelled')])).toEqual([]);

    const gapped = new StreamReader();

    gapped.line(1, lines('u4', 'queued')[0]!);
    gapped.gap();
    expect(dropped(gapped, ['{}', lines('u4', 'cancelled')[0]!])).toEqual([]);
  });
});

/** Each API message's text as its `assistant` lines carry it, their text blocks joined as the transcript import joins a message's lines. */
function assistantTexts(name: string): Map<string, string> {
  const texts = new Map<string, string[]>();

  for (const one of recorded(name)) {
    const message = one.e['message'] as { id?: string; content?: Array<{ type: string; text?: string }> } | undefined;

    if (one.dir === 'in' && one.e['type'] === 'assistant' && message?.id !== undefined) {
      const text = (message.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '');

      if (text.length > 0) texts.set(message.id, [...(texts.get(message.id) ?? []), ...text]);
    }
  }

  return new Map([...texts].map(([id, blocks]) => [id, blocks.join('\n\n')]));
}

/** The last text each message's `text` changes showed. */
function streamed(changes: readonly StreamChange[]): Map<string, string> {
  const texts = new Map<string, string>();

  for (const change of changes) if (change.type === 'text') texts.set(change.messageId, change.blocks.join('\n\n'));
  return texts;
}

describe('StreamReader live text', () => {
  it('builds each message text from its deltas, equal to the finished text Claude wrote, an interrupted reply included', () => {
    for (const name of ['multiturn', 'interrupt']) {
      expect(streamed(read(name).changes)).toEqual(assistantTexts(name));
    }
  });

  it('grows a message text delta by delta and names the command its turn runs for', () => {
    const { changes } = read('multiturn');
    const first = changes.filter((change) => change.type === 'text' && change.messageId === 'msg_011ChurTiivpWWFaZXH6aF3z');

    expect(first.map((change) => change.type === 'text' && change.blocks.join(''))).toEqual(['Hello there', 'Hello there,', 'Hello there, friend.']);
    expect(first.every((change) => change.type === 'text' && change.command === sent('multiturn')[0])).toBe(true);
  });

  it('shows no text of a message whose start it did not read, nor a subagent text', () => {
    const lines = stdout('multiturn');
    const start = lines.find((one) => one.line.includes('"text_delta","text":"Hello there"'))!.seq;
    const reader = new StreamReader();
    const changes = lines.filter((one) => one.seq >= start).flatMap((one) => reader.line(one.seq, one.line));

    // The first message's deltas came without its block's start: they would show it cut short.
    expect(streamed(changes).has('msg_011ChurTiivpWWFaZXH6aF3z')).toBe(false);
    expect(streamed(changes).get('msg_011ChurTtqtDygSmSHccygto')).toBe('The first word is "banana".');

    const sub = new StreamReader();
    const subagent = lines.map((one) => ({ ...one, line: one.line.replaceAll('"parent_tool_use_id":null', '"parent_tool_use_id":"toolu_parent"') }));

    expect(subagent.flatMap((one) => sub.line(one.seq, one.line)).filter((change) => change.type === 'text' || change.type === 'activity')).toEqual([]);
  });

  it('stops showing the text of a message a gap cut, so a lost delta never shows', () => {
    const lines = stdout('interrupt');
    const reader = new StreamReader();
    const before: StreamChange[] = [];
    const after: StreamChange[] = [];
    const middle = lines.findIndex((one) => one.line.includes('text_delta')) + 3;

    lines.slice(0, middle).forEach((one) => before.push(...reader.line(one.seq, one.line)));
    reader.gap();
    lines.slice(middle + 1).forEach((one) => after.push(...reader.line(one.seq, one.line)));

    const [cut] = [...streamed(before).keys()];

    expect(streamed(before).size).toBe(1);
    // The message the gap cut waits for its transcript copy; a later message, read from its start, shows.
    expect(streamed(after).has(cut!)).toBe(false);
    expect(streamed(after).size).toBeGreaterThan(0);
  });
});

describe('StreamReader running tool', () => {
  it('shows the tool by name from its start, with its input once read, until its result', () => {
    const lines = stdout('multiturn');
    const reader = new StreamReader();
    const seen: Array<string | null> = [];

    for (const { seq, line } of lines) {
      const changes = reader.line(seq, line);

      if (changes.some((change) => change.type === 'activity')) seen.push(reader.activity());
    }

    // The recorded Read of notes.txt: its name at its block's start, its input from the assistant line, cleared by its tool result.
    expect(seen).toEqual(['Read', 'Read: C:\\work\\repo\\notes.txt', null]);
  });

  it('shows overlapping tool calls, and the older one when the newer ends first', () => {
    const reader = new StreamReader();
    const event = (seq: number, event: Record<string, unknown>) => reader.line(seq, JSON.stringify({ type: 'stream_event', event, parent_tool_use_id: null, api_message_id: 'm1' }));
    const call = (seq: number, id: string, name: string, input: Record<string, unknown>) =>
      reader.line(seq, JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'tool_use', id, name, input }] } }));
    const result = (seq: number, id: string) => reader.line(seq, JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id }] } }));

    event(1, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Bash', input: {} } });
    event(2, { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":"npm te' } });
    expect(reader.activity()).toBe('Bash');
    event(3, { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: 'st"}' } });
    event(4, { type: 'content_block_stop', index: 0 });
    expect(reader.activity()).toBe('Bash: npm test');
    call(5, 't2', 'Grep', { pattern: 'TODO' });
    expect(reader.activity()).toBe('Grep: TODO and 1 more');
    result(6, 't2');
    expect(reader.activity()).toBe('Bash: npm test');
    result(7, 't1');
    expect(reader.activity()).toBeNull();
  });

  it('shows every running call, newest first with how many others run, leaving out Code Mode wrappers and Volant Code commands', () => {
    const reader = new StreamReader();
    const call = (seq: number, id: string, name: string, input: Record<string, unknown>) =>
      reader.line(seq, JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${seq}`, content: [{ type: 'tool_use', id, name, input }] } }));
    const result = (seq: number, id: string) => reader.line(seq, JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id }] } }));

    // Two calls a Code Mode script dispatched at once, as measured (toolu_cc_* IDs, no REPL block), then a Poll that waits on them.
    call(1, 'toolu_cc_a', 'Bash', { command: 'sleep 8; echo alpha' });
    call(2, 'toolu_cc_b', 'Bash', { command: 'echo beta' });
    call(3, 'p1', 'Poll', {});
    expect(reader.activity()).toBe('Bash: echo beta and 1 more');
    // They finish in reverse order.
    result(4, 'toolu_cc_b');
    expect(reader.activity()).toBe('Bash: sleep 8; echo alpha');
    call(5, 'r1', 'Bash', { command: 'node "C:/Users/a/.volant/server.js" report stage s1 "2/3 testing"' });
    expect(reader.activity()).toBe('Bash: sleep 8; echo alpha');
    result(6, 'toolu_cc_a');
    // Only the wrapper and the report run: the turn row shows Thinking.
    expect(reader.activity()).toBeNull();
    // A command that also reports is a call.
    call(7, 't3', 'Bash', { command: 'npm test && node "C:/Users/a/.volant/server.js" report stage s1 "3/3 done"' });
    expect(reader.activity()).toMatch(/^Bash: npm test && /);
  });

  it('forgets the running tool at the turn result and after a gap', () => {
    const reader = new StreamReader();

    reader.line(1, JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'sleep 9' } }] } }));
    reader.gap();
    expect(reader.activity()).toBeNull();
    reader.line(2, JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm2', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'sleep 9' } }] } }));
    expect(reader.line(3, JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true }))).toContainEqual({ type: 'activity' });
    expect(reader.activity()).toBeNull();
  });

  it('shows no text of a message whose replay starts at a later block, so a stored reply never shrinks to that block', () => {
    const lines = stdout('multiturn');
    const start = lines.find((one) => one.line.includes('"content_block_start","index":1,"content_block":{"type":"text"'))!.seq;
    const reader = new StreamReader();
    const changes = lines.filter((one) => one.seq >= start).flatMap((one) => reader.line(one.seq, one.line));

    expect(streamed(changes).has('msg_011ChurTxRSVoJPT7ViUrcKm')).toBe(false);
    expect(streamed(changes).get('msg_011ChurU2yHYDivNpkgXSY9t')).toBe('banana');
  });

  it('keeps a message text and the running tool across a reattach that loses no line', () => {
    const lines = stdout('multiturn');
    const reader = new StreamReader();
    const middle = lines.findIndex((one) => one.line.includes('"text_delta","text":","'));

    lines.slice(0, middle).forEach((one) => reader.line(one.seq, one.line));
    reader.gap(false);

    const after = lines.slice(middle).flatMap((one) => reader.line(one.seq, one.line));

    expect(streamed(after).get('msg_011ChurTiivpWWFaZXH6aF3z')).toBe('Hello there, friend.');
  });

  it('tells each finished text block once, with its whole text', () => {
    const { changes } = read('multiturn');

    expect(changes.filter((change) => change.type === 'block').map((change) => change.type === 'block' && change.text)).toEqual(['Hello there, friend.', 'The first word is "banana".', '1\n2\n3\n4', 'banana']);
  });
});

/**
 * The stdout shapes Claude Code 2.1.347 can send beyond the recorded runs, from the structured-JSON research
 * (2026-12-15): add a shape here when a new CLI sends it, and read or ignore it.
 */
const DOCUMENTED = [
  'system/task_progress',
  'system/hook_progress',
  'system/local_command_output',
  'system/files_persisted',
  'system/elicitation_complete',
  'tool_progress',
  'tool_use_summary',
  'auth_status',
  'prompt_suggestion',
  'keep_alive',
  'control_request/elicitation',
  'control_request/request_user_dialog',
  'control_request/hook_callback',
  'control_request/mcp_message',
];

describe('the stream shape audit', () => {
  it('reads or ignores every shape of the recorded runs and the documented ones, and no shape is both', () => {
    const recordedShapes = readdirSync(join(import.meta.dirname, 'fixtures'))
      .filter((file) => !file.includes('.transcript.'))
      .flatMap((file) => read(file.replace(/\.jsonl$/, '')).changes.flatMap((change) => (change.type === 'unknown' ? [change.shape] : [])));
    const documented = DOCUMENTED.filter((shape) => !STREAM_READ.has(shape) && !Object.hasOwn(STREAM_IGNORED, shape));

    expect([...recordedShapes, ...documented]).toEqual([]);
    expect([...STREAM_READ].filter((shape) => Object.hasOwn(STREAM_IGNORED, shape))).toEqual([]);
  });

  it('reports a line of an unknown shape, and a control request other than can_use_tool as unsupported', () => {
    const reader = new StreamReader();

    expect(reader.line(1, JSON.stringify({ type: 'system', subtype: 'brand_new', text: 'secret' }))).toEqual([{ type: 'unknown', shape: 'system/brand_new' }]);
    expect(reader.line(2, JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'hook_callback' } }))).toEqual([{ type: 'unsupported', requestId: 'r1', subtype: 'hook_callback' }]);
    expect(reader.line(3, JSON.stringify({ type: 'control_request', request_id: 'r2', request: { subtype: 'brand_new' } }))).toEqual([
      { type: 'unknown', shape: 'control_request/brand_new' },
      { type: 'unsupported', requestId: 'r2', subtype: 'brand_new' },
    ]);
    expect(reader.line(4, JSON.stringify({ type: 'result', subtype: 'error_brand_new', is_error: true }))[0]).toEqual({ type: 'unknown', shape: 'result/error_brand_new' });
    expect(reader.open()).toEqual([]);
  });
});
