import { describe, expect, it } from 'vitest';
import { initializeAnswer, StreamReader } from '../stream.js';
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

  it('settles an interrupt during a prompt on its answer, the result and the command cancelled; the cancel removes the request', () => {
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

  it('drops only a command cancelled before it was consumed (G-D)', () => {
    const reader = new StreamReader();
    const line = (seq: number, e: object) => reader.line(seq, JSON.stringify(e));

    line(1, { type: 'command_lifecycle', command_uuid: 'a', state: 'queued' });
    line(2, { type: 'command_lifecycle', command_uuid: 'a', state: 'started' });
    line(3, { type: 'command_lifecycle', command_uuid: 'b', state: 'queued' });

    expect(line(4, { type: 'command_lifecycle', command_uuid: 'b', state: 'cancelled' })).toEqual([{ type: 'dropped', uuid: 'b' }]);
    expect(line(5, { type: 'command_lifecycle', command_uuid: 'a', state: 'cancelled' })).toEqual([]);
  });

  it('keeps the message of an API-error turn, whose started command is cancelled without an interrupt, and fails the turn (D2)', () => {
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
    expect(after.states.filter((state) => state === 'running').length).toBeGreaterThan(0);
    expect(after.reader.state).toEqual({ state: 'idle', detail: null });
  });

  it('keeps the floor below a queued command folded into the running turn until both complete (D3)', () => {
    const name = 'fold';
    const [first, second] = sent(name);
    const queuedB = seqOf(name, (e) => e['type'] === 'command_lifecycle' && e['command_uuid'] === second && e['state'] === 'queued');
    const during = read(name, new StreamReader(), queuedB);

    expect(during.reader.floor()).toBeLessThan(seqOf(name, (e) => e['command_uuid'] === first && e['state'] === 'queued'));
    expect(during.reader.busy()).toBe('A turn runs.');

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

  it('trusts no quiet point after a gap until a fresh initialize and a later result', () => {
    const reader = new StreamReader();

    reader.gap();
    expect(reader.busy()).not.toBeNull();
    reader.initialized({ type: 'control_response', response: { subtype: 'success', request_id: 'i', response: { session_state: 'idle', work_in_flight: { background_tasks: 0, session_crons: 0 } }, pending_permission_requests: [] } });
    expect(reader.busy()).not.toBeNull();
    reader.line(5, JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
    expect(reader.busy()).toBeNull();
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

  it("reports the CLI's warning that the session left Code Mode", () => {
    const { changes } = read('left-code-mode');

    expect(changes).toContainEqual(expect.objectContaining({ type: 'left-code-mode', text: expect.stringContaining('Code Mode') }));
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
