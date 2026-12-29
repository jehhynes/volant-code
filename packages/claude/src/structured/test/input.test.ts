import { describe, expect, it, vi } from 'vitest';
import type { DeliveryOutcome, ResolveGuard, SendGuard } from '@volant/domain/contract/conversation';
import { HolderError } from '@volant/holder';
import { StructuredInput } from '../input.js';
import { CONTROL_MS } from '../live.js';
import { permissionLine } from '../requests.js';
import type { ToolRequest } from '../stream.js';
import { message, recordedUuid, setup, tick } from './leg.js';

/** A guard that reserves the session's input, or refuses with `refused`, and whose check finds `why`. */
function guard(why: string | null = null, refused?: string): SendGuard & ResolveGuard {
  return { check: () => why, reserve: async () => (refused === undefined ? { current: () => true, release: () => {} } : { refused }), pasting: () => {} } as unknown as SendGuard & ResolveGuard;
}

/**
 * The run `name` followed fresh under L1, its initialize answered. Each line written goes to `write` when it returns true, which then stands for
 * the CLI, and else to the replay.
 */
async function followed(name: string, write?: (line: Record<string, unknown>, one: ReturnType<typeof setup>) => boolean) {
  const one = setup(name);
  const access = one.holder.access();
  const writePipe = async (session: string, launch: string, data: string) => (write?.(JSON.parse(data) as Record<string, unknown>, one) === true ? undefined : access.writePipe(session, launch, data));
  const live = await one.sessions.follow('s1', 'L1', { ...access, writePipe } as never, true);

  void one.sessions.control(live, { subtype: 'initialize' });
  await tick();
  return { ...one, live };
}

/** A leg whose every later `initialize` Claude answers with `answer` beside the request ID, or leaves unanswered when it is null. */
function initializeAnswers(answer: Record<string, unknown> | null) {
  let first = true;

  return (line: Record<string, unknown>, one: ReturnType<typeof setup>): boolean => {
    if ((line['request'] as Record<string, unknown> | undefined)?.['subtype'] !== 'initialize' || first) {
      first = false;
      return false;
    }

    if (answer !== null) one.holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: line['request_id'], ...answer } });
    return true;
  };
}

describe('a message to a structured leg (§6)', () => {
  it('is not sent, and nothing is written, when the input is not reserved, the guard refuses, or the launch is not followed', async () => {
    const one = await followed('multiturn');
    const outcomes: DeliveryOutcome[] = [];
    const sent = (gate: SendGuard, stored = one.stored()) => one.input.send(stored, message('m-1'), 'hi', (outcome) => outcomes.push(outcome), gate);

    await sent(guard(null, 'Another message is being sent.'));
    await sent(guard('Session ended.'));
    one.setStored({ launchId: 'L2' });
    await sent(guard());
    expect(outcomes).toEqual([
      { delivery: 'not-sent', error: 'Another message is being sent.' },
      { delivery: 'not-sent', error: 'Session ended.' },
      { delivery: 'not-sent', error: 'Volant Code is not following this session yet. Send the message again in a moment.' },
    ]);
    expect(one.holder.writes.filter((line) => line['type'] === 'user')).toEqual([]);
  });

  it('is uncertain when the terminal host does not confirm the write, ending its error once', async () => {
    const one = await followed('multiturn');
    const outcomes: DeliveryOutcome[] = [];

    one.holder.writeError = new HolderError('The terminal host did not answer.');
    await one.input.send(one.stored(), message('m-1'), 'hi', (outcome) => outcomes.push(outcome), guard());
    expect(outcomes).toEqual([{ delivery: 'uncertain', error: 'The terminal host did not confirm the message: The terminal host did not answer. Check whether Claude has the message before you send it again.' }]);
  });

  it('left open by a stopped server is sent when the stream shows Claude took it, uncertain when not, and not sent when never written', async () => {
    const one = await followed('multiturn');
    const uuid = recordedUuid('multiturn', 0);
    const outcomes: DeliveryOutcome[] = [];

    await one.send(`m-${uuid}`);
    one.input.resolve({ ...message(`m-${uuid}`), pastedAt: 5 }, (outcome) => outcomes.push(outcome));
    one.input.resolve({ ...message('m-00000000-0000-4000-8000-000000000009'), pastedAt: 5 }, (outcome) => outcomes.push(outcome));
    one.input.resolve(message('m-00000000-0000-4000-8000-000000000009'), (outcome) => outcomes.push(outcome));
    expect(outcomes).toEqual([
      { delivery: 'sent' },
      { delivery: 'uncertain', error: 'The server restarted while sending the message. Check whether Claude has the message before you send it again.' },
      { delivery: 'not-sent', error: 'The server restarted before sending the message. Send the message again.' },
    ]);
  });
});

describe("the operator's answer to a structured request (§8)", () => {
  async function asking() {
    const one = await followed('permission');

    await one.send(`m-${recordedUuid('permission', 0)}`, 'Run this exact shell command');
    await vi.waitFor(() => expect(one.live.reader.open()).toHaveLength(1));
    return { ...one, card: { id: one.live.reader.open()[0]!.requestId } };
  }

  /** The `control_response` for a permission answer with the decision `decision`. */
  const answer = (decision: string) => (request: ToolRequest) => permissionLine(request, { decision });

  it('is refused while Volant Code is unsure whether Claude still asks', async () => {
    const one = await asking();

    one.live.uncertain = 'Volant Code may have missed a question from Claude.';
    await expect(one.input.answer(one.stored(), one.card.id, answer('allow'))).rejects.toThrow('Volant Code may have missed a question from Claude.');
    expect(one.holder.writes.filter((line) => line['type'] === 'control_response')).toEqual([]);
  });

  it('whose write the holder may have run leaves the request unanswerable, while one it refused can be answered again', async () => {
    const refused = await asking();

    refused.holder.writeError = new HolderError('The terminal host refused it.', true);
    await expect(refused.input.answer(refused.stored(), refused.card.id, answer('allow'))).rejects.toThrow('The terminal host refused it.');
    expect(refused.live.reader.requests.get(refused.card.id)?.unknown ?? null).toBeNull();
    refused.holder.writeError = null;
    await refused.input.answer(refused.stored(), refused.card.id, answer('deny'));
    expect(refused.live.reader.open()).toEqual([]);

    const lost = await asking();

    lost.holder.writeError = new HolderError('The terminal host did not answer.');
    await expect(lost.input.answer(lost.stored(), lost.card.id, answer('allow'))).rejects.toThrow('The terminal host did not answer.');
    lost.holder.writeError = null;
    await expect(lost.input.answer(lost.stored(), lost.card.id, answer('allow'))).rejects.toThrow('Could not tell whether Claude got the answer: The terminal host did not answer.');
  });
});

describe('an interrupt of a structured turn (§6, D3)', () => {
  it('is refused without the input reserved, when the guard refuses, while not followed, and while another is on its way', async () => {
    // Claude never answers the interrupt.
    const one = await followed('interrupt', (line) => (line['request'] as Record<string, unknown> | undefined)?.['subtype'] === 'interrupt');

    expect(await one.input.interrupt(one.stored(), guard(null, 'A message is being sent.'))).toBe('A message is being sent.');
    expect(await one.input.interrupt(one.stored(), guard('Session ended.'))).toBe('Session ended.');
    one.setStored({ launchId: 'L2' });
    expect(await one.input.interrupt(one.stored(), guard())).toBe('Volant Code is not following this session yet. Send the message again in a moment.');
    one.setStored({ launchId: 'L1' });

    await one.send(`m-${recordedUuid('interrupt', 0)}`, 'Count from 1 to 400');

    const first = one.input.interrupt(one.stored(), guard());

    await tick();
    expect(await one.input.interrupt(one.stored(), guard())).toBe('Claude is already being interrupted.');
    one.fire(CONTROL_MS);
    expect(await first).toBe('Claude did not answer interrupt within 10 seconds. It is not known what happened to the request.');
    expect(one.live.reader.interrupt).toBeNull();
  });

  /** A turn running with one message of the operator's queued and one of another session's. */
  const queued = async (write?: Parameters<typeof followed>[1]) => {
    const one = await followed('interrupt-queued', write);
    const ids = [0, 1, 2].map((index) => `m-${recordedUuid('interrupt-queued', index)}`);

    await one.send(ids[0]!, 'Run exactly `sleep 20` with Bash in the foreground, then say done.');
    await one.send(ids[1]!, 'Say apple.');
    await one.send(ids[2]!, 'Say banana.');
    return { ...one, ids, stop: () => one.input.interrupt(one.stored(), { ...guard(), returns: (id) => id !== ids[2] }) };
  };
  const controls = (one: { holder: { writes: Array<Record<string, unknown>> } }) => one.holder.writes.filter((line) => line['type'] === 'control_request').slice(1).map((line) => line['request']);

  it("cancels the operator's queued message first, which is dropped, while another session's still runs as its own turn", async () => {
    const one = await queued();
    const uuid = one.ids[1]!.slice(2);

    expect(await one.stop()).toBeNull();
    expect(controls(one)).toEqual([{ subtype: 'cancel_async_message', message_uuid: uuid }, { subtype: 'interrupt' }]);
    expect(one.heard.filter((event) => event[0] === 'dropped')).toEqual([['dropped', 's1', uuid]]);
    expect(one.heard).toContainEqual(['accepted', 's1', one.ids[2]!.slice(2), true]);
  });

  it('still ends the turn when a cancel fails, and says that Claude runs the message it kept', async () => {
    const one = await queued((line) => {
      if ((line['request'] as Record<string, unknown> | undefined)?.['message_uuid'] === recordedUuid('interrupt-queued', 2)) throw new HolderError('The terminal host refused it.', true);
      return false;
    });

    // Claude's recorded answer to the interrupt names that message, the third, as still queued.
    expect(await one.input.interrupt(one.stored(), { ...guard(), returns: () => true })).toBe('The turn stopped, but Claude kept your waiting message and is now working on the message.');
    expect(one.heard.filter((event) => event[0] === 'dropped')).toEqual([['dropped', 's1', one.ids[1]!.slice(2)]]);
  });
});

describe('a structured leg before its stop (§6 Stop)', () => {
  it("interrupts a running turn with cancel_queued and expects the exit, logging the interrupt's failure", async () => {
    const interrupts: Array<Record<string, unknown>> = [];
    const one = await followed('interrupt', (line) => {
      if (line['type'] !== 'control_request' || (line['request'] as Record<string, unknown>)['subtype'] !== 'interrupt') return false;
      interrupts.push(line);
      throw new HolderError('The terminal host did not answer.');
    });
    const log = vi.fn();
    const input = new StructuredInput({ sessions: one.sessions, session: () => one.stored(), now: () => 0, log });

    await one.send(`m-${recordedUuid('interrupt', 0)}`, 'Count from 1 to 400');
    await input.beforeStop('s1', 'L1');
    expect(one.live.expectExit).toBe(true);
    expect(interrupts).toEqual([{ type: 'control_request', request_id: expect.any(String), request: { subtype: 'interrupt', cancel_queued: true } }]);
    expect(log).toHaveBeenCalledWith('session s1: the interrupt before its stop failed: The terminal host did not answer.', 'warn');
  });

  it('writes nothing to an idle leg or another launch, and expects only its own launch to exit', async () => {
    const one = await followed('multiturn');
    const writes = one.holder.writes.length;

    await one.input.beforeStop('s1', 'L2');
    expect(one.live.expectExit).toBe(false);
    await one.input.beforeStop('s1', 'L1');
    expect(one.live.expectExit).toBe(true);
    expect(one.holder.writes).toHaveLength(writes);
  });
});

describe("a structured leg's idle release (D4)", () => {
  it('waits while the launch is not followed or the stream shows work', async () => {
    const one = await followed('multiturn');

    expect(await one.input.releaseRefusal('s1', 'L2')).toBe('Volant Code is not following the session, so it is not known whether the session is idle.');
    expect(await one.input.releaseRefusal('s2', 'L1')).toBe('Volant Code is not following the session, so it is not known whether the session is idle.');
    one.holder.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' });
    expect(await one.input.releaseRefusal('s1', 'L1')).toBe('A turn is running.');
  });

  it('releases only when a fresh initialize answers idle with nothing pending and no background work', async () => {
    const idle = { pid: 1, session_state: 'idle', work_in_flight: { background_tasks: 0, session_crons: 0 } };
    const cases: Array<[Record<string, unknown>, string | null]> = [
      [{ response: idle, pending_permission_requests: [] }, null],
      [{ response: { ...idle, session_state: 'running' }, pending_permission_requests: [] }, 'A turn is running.'],
      [{ response: idle, pending_permission_requests: [{ request_id: 'r1' }] }, 'A turn is running.'],
      [{ response: { ...idle, work_in_flight: { background_tasks: 2, session_crons: 1 } }, pending_permission_requests: [] }, '2 background tasks run and 1 wakeup is scheduled'],
      [{ response: idle }, 'Claude did not say what it is doing.'],
    ];

    for (const [answer, refusal] of cases) {
      const one = await followed('multiturn', initializeAnswers(answer));

      expect(await one.input.releaseRefusal('s1', 'L1')).toBe(refusal);
    }

    const mute = await followed('multiturn', initializeAnswers(null));
    const asked = mute.input.releaseRefusal('s1', 'L1');

    await tick();
    mute.fire(CONTROL_MS);
    expect(await asked).toBe('Claude did not answer initialize within 10 seconds. It is not known what happened to the request.');
  });
});

describe('a switch of a structured leg’s model and effort (M192)', () => {
  /** A leg whose `set_model` and `apply_flag_settings` Claude answers with `answers` by subtype, as the probe recorded them; none for no answer. */
  function switching(answers: Record<string, ((request: Record<string, unknown>) => Record<string, unknown>) | null>) {
    return followed('multiturn', (line, one) => {
      const request = line['request'] as Record<string, unknown> | undefined;
      const subtype = String(request?.['subtype'] ?? '');

      if (!(subtype in answers)) return false;

      const answer = answers[subtype];

      if (answer !== null && answer !== undefined) one.holder.emit({ type: 'control_response', response: { request_id: line['request_id'], ...answer(request!) } });
      return true;
    });
  }

  it('switches permissions without settling a question but keeps a tool approval pending', async () => {
    const one = await switching({ set_permission_mode: () => ({ subtype: 'success' }) });
    const open = vi.spyOn(one.live.reader, 'open').mockReturnValue([{ toolName: 'AskUserQuestion' } as ToolRequest]);
    await one.input.setPermissionMode(one.stored(), 'acceptEdits');
    expect(one.input.permissionMode(one.stored())).toBe('acceptEdits');
    open.mockReturnValue([{ toolName: 'Bash' } as ToolRequest]);
    await expect(one.input.setPermissionMode(one.stored(), 'auto')).rejects.toThrow('permission');
    open.mockRestore();
  });

  it("sends set_model and then the effort, and hears what Claude took with the model ID it answered", async () => {
    const asked: Record<string, unknown>[] = [];
    const one = await switching({
      set_model: (request) => (asked.push(request), { subtype: 'success', response: { model: 'claude-sonnet-5-5' } }),
      apply_flag_settings: (request) => (asked.push(request), { subtype: 'success' }),
    });
    const heard: unknown[] = [];

    await one.input.switchModel(one.stored(), { model: { requested: { follow: 'sonnet' }, id: 'sonnet' }, effort: null }, guard(), (applied, resolved) => heard.push([applied, resolved]));
    expect(asked).toEqual([{ subtype: 'set_model', model: 'sonnet' }, { subtype: 'apply_flag_settings', settings: { effortLevel: null } }]);
    expect(heard).toEqual([[{ model: { requested: { follow: 'sonnet' }, id: 'sonnet' }, effort: null }, 'claude-sonnet-5-5']]);
  });

  it("sends the model's ID, and refuses with Claude's reason, leaving what it did not take unheard", async () => {
    const asked: Record<string, unknown>[] = [];
    const one = await switching({
      set_model: (request) => (asked.push(request), { subtype: 'error', error: 'Unable to validate model', error_code: 'check_failed' }),
    });
    const heard: unknown[] = [];

    await expect(one.input.switchModel(one.stored(), { model: { requested: { follow: 'mythos' }, id: 'claude-mythos-5-2' } }, guard(), (...args) => heard.push(args))).rejects.toThrow('Claude refused claude-mythos-5-2: Unable to validate model (check_failed)');
    expect(asked).toEqual([{ subtype: 'set_model', model: 'claude-mythos-5-2' }]);
    expect(heard).toEqual([]);
  });

  it('keeps a model Claude took when the effort after it gets no answer, whose outcome is then unknown', async () => {
    const one = await switching({ set_model: () => ({ subtype: 'success', response: { model: 'claude-opus-5-5' } }), apply_flag_settings: null });
    const heard: unknown[] = [];
    const switched = one.input.switchModel(one.stored(), { model: { requested: { id: 'claude-opus-5-5' }, id: 'claude-opus-5-5' }, effort: 'high' }, guard(), (...args) => heard.push(args));

    await tick();
    await tick();
    one.fire(CONTROL_MS);
    await expect(switched).rejects.toThrow('Claude did not answer apply_flag_settings within 10 seconds. It is not known what happened to the request.');
    expect(heard).toEqual([[{ model: { requested: { id: 'claude-opus-5-5' }, id: 'claude-opus-5-5' } }, 'claude-opus-5-5']]);
  });

  it('writes nothing when the input is not reserved, the guard refuses, or the launch is not followed', async () => {
    const asked: Record<string, unknown>[] = [];
    const one = await switching({ apply_flag_settings: (request) => (asked.push(request), { subtype: 'success' }) });
    const to = { effort: 'high' };

    await expect(one.input.switchModel(one.stored(), to, guard(null, 'A message is being sent.'), () => {})).rejects.toThrow('A message is being sent.');
    await expect(one.input.switchModel(one.stored(), to, guard('Session ended.'), () => {})).rejects.toThrow('Session ended.');
    one.setStored({ launchId: 'L2' });
    await expect(one.input.switchModel(one.stored(), to, guard(), () => {})).rejects.toThrow('Volant Code is not following this session yet');
    expect(asked).toEqual([]);
  });
});
