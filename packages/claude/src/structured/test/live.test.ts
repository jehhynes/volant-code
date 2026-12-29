import { t } from '@volant/shared/language/serverTexts';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HolderError } from '@volant/holder';
import { heldRecord } from '../../sessions/record.js';
import { PERMISSION_PROMPT } from '../../view.js';
import { ClaudeRunner } from '../dispatch.js';
import { backgroundDetail, BACKGROUND_DETAIL } from '@volant/domain/list/group';
import { LIVE_TEXT_MS, WAKE_MS } from '../live.js';
import { permissionLine, permissionRequest } from '../requests.js';
import type { Live } from '../live.js';
import { recorded } from './fixtures.js';
import { recordedUuid, session, setup, tick } from './leg.js';

/** The oldest open request of a followed launch as its permission card. */
function card(live: Live) {
  const request = live.reader.open()[0]!;

  return permissionRequest(request, 'L1', 0, { agents: live.reader.agents, covered: live.covered, uncertain: request.unknown ?? live.uncertain });
}

describe('a structured leg followed through the holder', () => {
  it("sends a message as a user line under its ID's UUID, sent once the CLI queues it, with each state the stream shows sent under its launch", async () => {
    const { holder, sessions, events, send, heard } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    await sessions.control(live, { subtype: 'initialize' }).catch(() => undefined);
    // The initialize write plays the recorded answer.
    const sent = await send(`m-${recordedUuid('multiturn', 0)}`);

    expect(sent).toEqual({ delivery: 'sent' });
    expect(holder.writes.find((one) => one['type'] === 'user')).toMatchObject({ type: 'user', uuid: recordedUuid('multiturn', 0), message: { role: 'user', content: 'hi' } });
    expect(heard).toContainEqual(['accepted', 's1', recordedUuid('multiturn', 0), true]);
    expect(events.filter((one) => one.type === 'state-observed').map((one) => one.type === 'state-observed' && [one.state, one.launchId])).toEqual([
      ['running', 'L1'],
      ['idle', 'L1'],
    ]);
  });

  it('says whether background tasks still run, none once their end woke the agent or for a session it does not follow', async () => {
    const { holder, sessions } = setup('multiturn');

    await sessions.follow('s1', 'L1', holder.access(), true);
    expect([sessions.backgroundWork('s1'), sessions.backgroundWork('s2')]).toEqual([false, false]);
    holder.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash' }] });
    await tick();
    expect(sessions.backgroundWork('s1')).toBe(true);
    holder.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    await tick();
    expect(sessions.backgroundWork('s1')).toBe(false);
  });

  it('leaves a message whose acceptance never comes uncertain, never writing it again, and one the holder refused not sent', async () => {
    const { holder, sessions, send, fire } = setup('multiturn');

    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    holder.hold = true;

    const pending = send('m-00000000-0000-4000-8000-000000000001');

    await tick();
    fire(10_000);
    expect(await pending).toEqual({ delivery: 'uncertain', error: expect.stringMatching(/did not confirm the message within 10 seconds/) });
    expect(holder.writes.filter((one) => one['type'] === 'user')).toHaveLength(1);

    holder.writeError = new HolderError('The terminal host refused it.', true);
    expect(await send('m-00000000-0000-4000-8000-000000000002')).toEqual({ delivery: 'not-sent', error: 'The terminal host refused it.' });
    // A write whose answer was lost may have reached Claude.
    holder.writeError = new HolderError('The terminal host did not answer.');
    expect((await send('m-00000000-0000-4000-8000-000000000003'))?.delivery).toBe('uncertain');
  });

  it('shows a permission request as a card the operator answers, and only an answer writes a control response', async () => {
    const { holder, sessions, input, send, stored } = setup('permission');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('permission', 0)}`, 'Run this exact shell command');
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));

    const id = live.reader.open()[0]!.requestId;

    expect(card(live)).toMatchObject({ id: `L1:${id}`, tool: 'Bash', summary: 'echo hi > out.txt', decisions: [{ id: 'allow', label: 'Allow once' }, { id: 'always' }, { id: 'deny', label: 'Deny' }] });
    expect(stored()).toMatchObject({ state: 'waiting', stateDetail: PERMISSION_PROMPT });
    expect(holder.writes.filter((one) => one['type'] === 'control_response')).toEqual([]);

    await input.answer(stored(), id, (request) => permissionLine(request, { decision: 'deny' }));
    expect(holder.writes.filter((one) => one['type'] === 'control_response')).toEqual([{ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'deny', message: 'The operator denied this in Volant Code.' } } }]);
    expect(live.reader.open()).toEqual([]);
    await expect(input.answer(stored(), id, (request) => permissionLine(request, { decision: 'allow' }))).rejects.toThrow('Claude no longer waits for an answer to this request.');
  });

  it('settles an interrupt on its answer, the turn result and the canceled command, keeping a queued message to run as its own turn (D3)', async () => {
    const { holder, sessions, input, send, stored, heard } = setup('interrupt');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('interrupt', 0)}`, 'Count from 1 to 400');
    await send(`m-${recordedUuid('interrupt', 1)}`, 'Say only: queued-kept.');
    expect(live.reader.inTurn).toBe(true);

    expect(await input.interrupt(stored(), { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) })).toBeNull();
    expect(holder.writes.find((one) => one['type'] === 'control_request' && (one['request'] as Record<string, unknown>)['subtype'] === 'interrupt')).toEqual({ type: 'control_request', request_id: expect.any(String), request: { subtype: 'interrupt' } });
    expect(live.reader.interrupt).toBeNull();
    // The note follows the interrupt marker's transcript line.
    expect(heard).toContainEqual(['note', 's1', 'Interrupted.', '383f04e1-c61e-4cf5-89b7-e3095378383a']);
    // The queued message was not dropped: it runs as its own turn.
    expect(heard.filter((one) => one[0] === 'dropped')).toEqual([]);
  });

  it("settles an interrupt of a background agent's request after the main turn ended on its answer alone, with no result to wait for", async () => {
    const { holder, sessions, input, send, stored } = setup('background-request');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('background-request', 0)}`, 'Start a background agent');
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));
    expect(live.reader.inTurn).toBe(false);

    expect(await input.interrupt(stored(), { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) })).toBeNull();
    expect(live.reader.open()).toEqual([]);
    expect(live.reader.interrupt).toBeNull();
  });

  it('refuses Interrupt with no turn running', async () => {
    const { holder, sessions, input, stored } = setup('multiturn');

    await sessions.follow('s1', 'L1', holder.access(), true);
    expect(await input.interrupt(stored(), { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) })).toBe('No turn is running.');
  });

  it('acks the floor below an unfinished command and every unsettled request, and the holder keeps the lines above it', async () => {
    const { holder, sessions, send, fire } = setup('permission');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('permission', 0)}`, 'Run');
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));
    fire(1_000);
    await tick();

    const request = live.reader.open()[0]!;

    expect(holder.floor).toBeLessThan(request.seq);
    expect(holder.floor).toBeLessThan(live.reader.commands.get(recordedUuid('permission', 0))!.queuedSeq!);
  });

  it('ends the session with the exit code and the end of stderr when its process exits unexpectedly, and not when a stop expects it', async () => {
    const one = setup('multiturn');

    await one.sessions.follow('s1', 'L1', one.holder.access(), true);
    one.holder.exit(1, 'boom\nError: API key missing');
    expect(one.events).toContainEqual({ type: 'session-ended', sessionId: 's1', launchId: 'L1', cause: 'Claude exited with code 1: boom\nError: API key missing' });

    const two = setup('multiturn');

    await two.sessions.follow('s1', 'L1', two.holder.access(), true);
    two.sessions.expectExit('s1', 'L1');
    two.holder.exit(0, '');
    expect(two.events.filter((event) => event.type === 'session-ended')).toEqual([]);
  });
  it('never answers a request by itself: following every recorded run, with its reattach, writes no control response', async () => {
    for (const name of readdirSync(join(import.meta.dirname, 'fixtures')).map((file) => file.replace(/\.jsonl$/, ''))) {
      const { holder, sessions, fire } = setup(name);

      for (const one of recorded(name).filter((line) => line.dir === 'in')) holder.emit(one.e);
      await sessions.follow('s1', 'L1', holder.access(), false);
      fire(10_000);
      fire(1_000);
      await tick();
      expect(holder.writes.filter((line) => line['type'] === 'control_response')).toEqual([]);
    }
  });

  it('answers a control request it does not handle at once with an error, logged at warn', async () => {
    const { holder, sessions, warnings } = setup('multiturn');

    await sessions.follow('s1', 'L1', holder.access(), true);
    holder.emit({ type: 'control_request', request_id: 'r1', request: { subtype: 'elicitation', message: 'Pick one' } });
    await tick();
    expect(holder.writes.filter((line) => line['type'] === 'control_response')).toEqual([{ type: 'control_response', response: { subtype: 'error', request_id: 'r1', error: 'Unsupported control request subtype: elicitation' } }]);
    expect(warnings).toContain('session s1: Claude sent control request elicitation, which Volant Code answers as unsupported');
  });
  it("gives a roster read a structured session's state from its stream, and follows a live one no server follows yet", async () => {
    const { holder, sessions, input, send } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('multiturn', 0)}`);
    await vi.waitFor(() => expect(live.reader.state).toEqual({ state: 'idle', detail: null }));

    const terminal = { observe: async () => ({ sessions: [{ sessionId: 's1', state: 'running' as const, detail: null }], identities: [], idle: [] }), start: vi.fn(), markers: () => new Map(), stop: vi.fn(), reconcile: vi.fn(), installHooks: vi.fn() };
    const runner = new ClaudeRunner(terminal as never, { runner: {} as never, sessions, input }, () => session());

    expect(await runner.observe([session({ state: 'running' })])).toMatchObject({ sessions: [{ sessionId: 's1', state: 'idle', detail: null }] });
  });
});

describe("a structured child's background work", () => {
  const SHELL = { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash' }] };
  const NONE = { type: 'system', subtype: 'background_tasks_changed', tasks: [] };
  const RESULT = { type: 'result', subtype: 'success', is_error: false };
  const working = { state: 'running', detail: backgroundDetail({ agents: 0, shells: 1, other: 0 }) };
  const held = { state: 'running', detail: BACKGROUND_DETAIL };
  const idle = { state: 'idle', detail: null };
  const states = (events: ReturnType<typeof setup>['events']) => events.flatMap((one) => (one.type === 'state-observed' ? [{ state: one.state, detail: one.detail }] : []));

  it('reads as working from the turn that left a task running to the end of the turn its end starts, however late that turn first writes', async () => {
    const { holder, sessions, events, fire } = setup('multiturn', { kind: 'child', state: 'running' });
    const wake = recorded('background').slice(-8).map((one) => one.e);

    expect(wake.map((one) => one['subtype'] ?? one['type'])).toEqual(['task_notification', 'background_tasks_changed', 'init', 'thinking_tokens', 'thinking_tokens', 'assistant', 'assistant', 'success']);
    await sessions.follow('s1', 'L1', holder.access(), true);
    for (const line of [SHELL, RESULT]) holder.emit(line);
    expect(states(events)).toEqual([working]);
    expect(sessions.stateOf('s1', 'L1')).toEqual(working);

    for (const line of wake.slice(0, 3)) holder.emit(line);
    fire(WAKE_MS);
    expect(states(events)).not.toContainEqual(idle);

    for (const line of wake.slice(3)) holder.emit(line);
    // The awaited turn's end is the child's, with no further wait.
    expect(states(events).slice(-2)).toEqual([{ state: 'running', detail: null }, idle]);
    expect(states(events).filter((one) => one.state === 'idle')).toHaveLength(1);
  });

  it('reads idle once the last task ended and no turn followed, and holds as long after a turn a task ended in', async () => {
    const { holder, sessions, events, fire, setStored } = setup('multiturn', { kind: 'child', state: 'running' });

    await sessions.follow('s1', 'L1', holder.access(), true);
    for (const line of [SHELL, RESULT, NONE]) holder.emit(line);
    expect(sessions.stateOf('s1', 'L1')).toEqual(held);
    expect(states(events)).toEqual([working, held]);
    fire(WAKE_MS);
    expect(states(events).at(-1)).toEqual(idle);
    expect(sessions.stateOf('s1', 'L1')).toEqual(idle);

    setStored({ state: 'running', stateDetail: null });
    for (const line of [{ type: 'system', subtype: 'init' }, SHELL, NONE, RESULT]) holder.emit(line);
    expect(states(events).at(-1)).toEqual(held);
    fire(WAKE_MS);
    expect(states(events).at(-1)).toEqual(idle);
  });

  it('still waits for the turn a task\'s end starts after lines were lost meanwhile', async () => {
    const { holder, sessions, events, fire } = setup('multiturn', { kind: 'child', state: 'running' });
    const access = holder.access();
    let gap: ((first: number) => void) | undefined;
    let request: unknown = null;

    await sessions.follow('s1', 'L1', { ...access, tail: async (options: Parameters<typeof access.tail>[0]) => ((gap = options.onGap), access.tail(options)), writePipe: async (_s: string, _l: string, data: string) => void (request = (JSON.parse(data) as Record<string, unknown>)['request_id']) } as never, true);
    for (const line of [SHELL, RESULT, NONE]) holder.emit(line);
    gap!(1);
    holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: request, response: { pid: 4242, session_state: 'idle', work_in_flight: { background_tasks: 0, session_crons: 0 } }, pending_permission_requests: [] } });
    await tick();
    expect(states(events)).not.toContainEqual(idle);
    fire(WAKE_MS);
    expect(states(events).at(-1)).toEqual(idle);
  });

  it('leaves a session that is no child idle while its tasks run', async () => {
    const { holder, sessions, events } = setup('multiturn', { state: 'running' });

    await sessions.follow('s1', 'L1', holder.access(), true);
    for (const line of [SHELL, RESULT]) holder.emit(line);
    expect(states(events)).toEqual([idle]);
    expect(sessions.stateOf('s1', 'L1')).toEqual(idle);
  });

  /** A child working in the background, reattached to kept lines that lack its task list; `answer` emits its `initialize` answer. */
  async function reattached() {
    const rig = setup('multiturn', { kind: 'child', state: 'running', stateDetail: working.detail });
    let request: unknown = null;

    rig.holder.emit(RESULT);
    await rig.sessions.follow('s1', 'L1', { ...rig.holder.access(), writePipe: async (_s: string, _l: string, data: string) => void (request = (JSON.parse(data) as Record<string, unknown>)['request_id']) } as never, false);
    rig.fire(WAKE_MS);
    expect(states(rig.events)).toEqual([]);
    expect(rig.sessions.stateOf('s1', 'L1')).toEqual(working);

    const answer = async (tasks: number) => {
      rig.holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: request, response: { pid: 4242, session_state: 'idle', work_in_flight: { background_tasks: tasks, session_crons: 0 } }, pending_permission_requests: [] } });
      await tick();
    };

    return { ...rig, answer };
  }

  it('keeps its stored state after a restart until initialize answers, then reads as the answer counts', async () => {
    const one = await reattached();

    await one.answer(1);
    one.fire(WAKE_MS);
    expect(one.stored()).toMatchObject({ state: 'running', stateDetail: backgroundDetail({ agents: 0, shells: 0, other: 1 }) });

    const none = await reattached();

    await none.answer(0);
    expect(none.stored().state).toBe('running');
    none.fire(WAKE_MS);
    expect(none.stored()).toMatchObject({ state: 'idle', stateDetail: null });
  });

  it('follows its stream again after a restart whose initialize gets no answer', async () => {
    const { sessions, fire, stored } = await reattached();

    fire(10_000);
    await vi.waitFor(() => expect(sessions.live('s1')!.uncertain).toBe(t('claude.missed.note')));
    fire(WAKE_MS);
    expect(stored()).toMatchObject({ state: 'idle', stateDetail: null });
  });
});

describe('a structured leg reattached after a server restart (G-R, D1)', () => {
  /** Runs `name` until it waits on its first request, then restarts: the tails close and a new follower reattaches to the kept lines. */
  async function restartedAtRequest(name: string) {
    const first = setup(name);
    const live = await first.sessions.follow('s1', 'L1', first.holder.access(), true);

    void first.sessions.control(live, { subtype: 'initialize' });
    await tick();
    await first.send(`m-${recordedUuid(name, 0)}`, 'go');
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));
    first.fire(1_000);
    await tick();
    first.holder.disconnect();
    first.sessions.close();

    return first;
  }

  it('shows a request the reattach initialize lists as pending, with answer buttons', async () => {
    const { holder } = await restartedAtRequest('permission');
    const again = setup('permission');
    const request = JSON.parse(holder.lines.find((line) => line.includes('can_use_tool'))!) as Record<string, unknown>;
    const access = holder.access();
    const writes: string[] = [];

    // The reattach's initialize is answered as the CLI answers it, listing the open request.
    const reattached = again.sessions.follow('s1', 'L1', { ...access, writePipe: async (_s: string, _l: string, data: string) => {
      writes.push(data);
      const sent = JSON.parse(data) as Record<string, unknown>;

      holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: sent['request_id'], response: { pid: 4242, session_state: 'requires_action', work_in_flight: { background_tasks: 0, session_crons: 0 } }, pending_permission_requests: [request] } });
    } } as never, false);
    const live = await reattached;

    await vi.waitFor(() => expect(live.uncertain).toBeNull());
    expect(live.reader.open().map((one) => one.requestId)).toEqual([request['request_id']]);
    expect(card(live).decisions).toHaveLength(3);
    expect(writes.every((one) => !one.includes('control_response'))).toBe(true);
  });

  it('counts a request the reattach initialize does not list as answered, and one it cannot learn as uncertain, never answering either', async () => {
    const answered = await restartedAtRequest('permission');
    const one = setup('permission');
    const live = await one.sessions.follow('s1', 'L1', { ...answered.holder.access(), writePipe: async (_s: string, _l: string, data: string) => {
      const sent = JSON.parse(data) as Record<string, unknown>;

      answered.holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: sent['request_id'], response: { pid: 4242, session_state: 'running', work_in_flight: { background_tasks: 0, session_crons: 0 } }, pending_permission_requests: [] } });
    } } as never, false);

    await vi.waitFor(() => expect(live.reader.open()).toEqual([]));
    expect(live.reader.unsettled()).toHaveLength(1);

    const silent = await restartedAtRequest('permission');
    const two = setup('permission');
    const writes: string[] = [];
    const quiet = await two.sessions.follow('s1', 'L1', { ...silent.holder.access(), writePipe: async (_s: string, _l: string, data: string) => void writes.push(data) } as never, false);

    two.fire(10_000);
    await vi.waitFor(() => expect(quiet.uncertain).toBe(t('claude.missed.note')));
    expect(card(quiet)).toMatchObject({ notNow: t('claude.missed.note'), decisions: [] });
    expect(two.heard).toContainEqual(['note', 's1', t('claude.missed.note'), null]);
    expect(writes.every((line) => !line.includes('control_response'))).toBe(true);
  });

  it('counts a reattached idle session at a quiet point once its initialize answers idle with nothing pending, though it writes no result', async () => {
    const first = setup('multiturn');
    const live = await first.sessions.follow('s1', 'L1', first.holder.access(), true);

    void first.sessions.control(live, { subtype: 'initialize' });
    await tick();
    await first.send(`m-${recordedUuid('multiturn', 0)}`);
    first.holder.emit({ type: 'command_lifecycle', command_uuid: recordedUuid('multiturn', 0), state: 'completed' });
    expect(first.sessions.quiet('s1')).toBe(true);
    first.fire(1_000);
    await tick();
    first.holder.disconnect();
    first.sessions.close();

    const again = setup('multiturn');
    const reattached = await again.sessions.follow('s1', 'L1', { ...first.holder.access(), writePipe: async (_s: string, _l: string, data: string) => {
      const sent = JSON.parse(data) as Record<string, unknown>;

      first.holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: sent['request_id'], response: { pid: 4242, session_state: 'idle', work_in_flight: { background_tasks: 0, session_crons: 0 } }, pending_permission_requests: [] } });
    } } as never, false);

    await vi.waitFor(() => expect(reattached.uncertain).toBeNull());
    expect(again.sessions.quiet('s1')).toBe(true);
  });

  it('trusts no quiet point after a reattach until its initialize and a later result, after acking a started or a queued command with no output since', async () => {
    for (const ack of ['started', 'queued'] as const) {
      const first = setup('multiturn');
      const live = await first.sessions.follow('s1', 'L1', first.holder.access(), true);

      void first.sessions.control(live, { subtype: 'initialize' });
      await tick();
      first.holder.hold = true;
      const sending = first.send(`m-${recordedUuid('multiturn', 0)}`, 'go');

      await tick();
      first.holder.emit({ type: 'command_lifecycle', command_uuid: recordedUuid('multiturn', 0), state: 'queued' });
      if (ack === 'started') first.holder.emit({ type: 'command_lifecycle', command_uuid: recordedUuid('multiturn', 0), state: 'started' });
      expect(await sending).toEqual({ delivery: 'sent' });
      first.fire(1_000);
      await tick();
      first.holder.disconnect();
      first.sessions.close();

      const again = setup('multiturn');
      const reattached = await again.sessions.follow('s1', 'L1', { ...first.holder.access(), writePipe: async (_s: string, _l: string, data: string) => {
        const sent = JSON.parse(data) as Record<string, unknown>;

        first.holder.emit({ type: 'control_response', response: { subtype: 'success', request_id: sent['request_id'], response: { pid: 4242, session_state: ack === 'started' ? 'running' : 'idle', work_in_flight: { background_tasks: 0, session_crons: 0 } }, pending_permission_requests: [] } });
      } } as never, false);

      await vi.waitFor(() => expect(reattached.reader.pid).toBe(4242));
      await tick();
      // The queued line is kept above the floor, so the command is known unfinished either way.
      expect(reattached.reader.unfinished().map(([uuid]) => uuid)).toEqual([recordedUuid('multiturn', 0)]);
      expect(reattached.reader.busy()).not.toBeNull();
      expect(again.sessions.quiet('s1')).toBe(false);

      // The turn ends: its result is the later evidence, and the session is at a quiet point again.
      if (ack === 'queued') first.holder.emit({ type: 'command_lifecycle', command_uuid: recordedUuid('multiturn', 0), state: 'started' });
      first.holder.emit({ type: 'command_lifecycle', command_uuid: recordedUuid('multiturn', 0), state: 'completed' });
      first.holder.emit({ type: 'result', subtype: 'success', is_error: false });
      expect(reattached.reader.busy()).toBeNull();
      expect(again.sessions.quiet('s1')).toBe(true);
    }
  });
});

describe('the live text of a structured leg', () => {
  const texts = (heard: Array<[string, ...unknown[]]>) => heard.filter((one) => one[0] === 'text').map(([, , messageId, blocks]) => [messageId, (blocks as string[]).join('\n\n')]);

  it('publishes a reply text at once, then at most every 250 ms, the newest text when the time is up', async () => {
    const { holder, sessions, send, heard, advance } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    // The recorded turn's three deltas and its result arrive at once.
    await send(`m-${recordedUuid('multiturn', 0)}`);

    expect(texts(heard)).toEqual([['msg_011ChurTiivpWWFaZXH6aF3z', 'Hello there']]);
    advance(LIVE_TEXT_MS);
    expect(texts(heard)).toEqual([
      ['msg_011ChurTiivpWWFaZXH6aF3z', 'Hello there'],
      ['msg_011ChurTiivpWWFaZXH6aF3z', 'Hello there, friend.'],
    ]);
    expect(heard.find((one) => one[0] === 'text')?.[4]).toBe(recordedUuid('multiturn', 0));
  });

  it('publishes nothing while a reattach replays the kept lines, then each message newest text once', async () => {
    const { holder, sessions, send, heard, advance } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('multiturn', 0)}`);
    advance(LIVE_TEXT_MS);
    // A server restart: a new follower reads the kept lines again.
    holder.disconnect();
    sessions.drop('s1');
    heard.length = 0;
    await sessions.follow('s1', 'L1', holder.access(), false);

    expect(texts(heard)).toEqual([['msg_011ChurTiivpWWFaZXH6aF3z', 'Hello there, friend.']]);
  });

  it('reads no line twice when the tail of the same launch opens again, so a text never doubles', async () => {
    const { holder, sessions, send, heard, advance } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('multiturn', 0)}`);
    advance(LIVE_TEXT_MS);
    // The tail closed without the session being dropped, and opens again from the floor.
    holder.disconnect();
    heard.length = 0;
    await sessions.follow('s1', 'L1', holder.access(), false);
    advance(LIVE_TEXT_MS);

    expect(texts(heard)).toEqual([]);
  });

  it('drops a text that waits when the launch is no longer followed', async () => {
    const { holder, sessions, send, heard, advance } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('multiturn', 0)}`);
    sessions.drop('s1');
    advance(LIVE_TEXT_MS);

    expect(texts(heard)).toEqual([['msg_011ChurTiivpWWFaZXH6aF3z', 'Hello there']]);
  });

  it('tells of the running tool as it changes, only for the launch followed now', async () => {
    const { holder, sessions, send, heard } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);
    const shown: Array<string | null> = [];

    sessions.listen({ ...{ accepted() {}, dropped() {}, requests() {}, note() {}, mcpFailed() {}, text() {}, finished() {}, permissionEnded() {} }, activity: () => shown.push(sessions.activity('s1', 'L1')) });
    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('multiturn', 0)}`);
    await send(`m-${recordedUuid('multiturn', 1)}`);

    expect(shown).toEqual(['Read', 'Read: C:\\work\\repo\\notes.txt', null]);
    expect(sessions.activity('s1', 'L2')).toBeNull();
  });
});

describe('which structured legs a roster read follows, and what dropping one ends', () => {
  const switching = heldRecord(false, 'structured', { to: 'terminal', from: 'L1', next: 'L2', phase: 'ending', tree: [] });

  it('follows each active structured session under its stored launch once, and none starting, ended, in the terminal or switching', async () => {
    const { sessions } = setup('multiturn');
    const skipped = [
      session({ id: 's2', state: 'starting' }),
      session({ id: 's3', state: 'ended' }),
      session({ id: 's4', harnessRecord: heldRecord(false, 'terminal') }),
      session({ id: 's5', launchId: null }),
      session({ id: 's6', harnessRecord: switching }),
    ];

    await sessions.reattach([session(), ...skipped]);
    const live = sessions.live('s1');

    expect(live?.launch).toBe('L1');
    expect(skipped.map((one) => sessions.live(one.id))).toEqual(skipped.map(() => undefined));
    await sessions.reattach([session()]);
    expect(sessions.live('s1')).toBe(live);
  });

  it('follows nothing while the holder is gone or after close, and logs a launch it cannot follow', async () => {
    const gone = setup('multiturn');

    (gone.sessions as unknown as { ports: { holder: unknown } }).ports.holder = async () => ({ gone: true });
    await gone.sessions.reattach([session()]);
    expect(gone.sessions.live('s1')).toBeUndefined();

    const closed = setup('multiturn');

    closed.sessions.close();
    await closed.sessions.reattach([session()]);
    expect(closed.sessions.live('s1')).toBeUndefined();

    const failing = setup('multiturn');
    const access = failing.holder.access();

    (failing.sessions as unknown as { ports: { holder: unknown } }).ports.holder = async () => ({ holder: { ...access, tail: async () => Promise.reject(new Error('No session s1 is held.')) } });
    await failing.sessions.reattach([session()]);
    expect(failing.logs).toContain('session s1: following its structured process failed: No session s1 is held.');
  });

  it("tells a launch's open requests for that launch only", async () => {
    const { holder, sessions, send } = setup('permission');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    await send(`m-${recordedUuid('permission', 0)}`, 'Run this exact shell command');
    await vi.waitFor(() => expect(live.reader.open()).toHaveLength(1));
    expect(sessions.requests('s1', 'L1').open.map((one) => one.requestId)).toEqual([live.reader.open()[0]!.requestId]);
    expect(sessions.requests('s1', 'L2')).toMatchObject({ open: [], uncertain: null });
  });

  it("rejects the dropped launch's waiting control requests, acceptances and waits", async () => {
    const { holder, sessions } = setup('multiturn');
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    holder.hold = true;
    const control = sessions.control(live, { subtype: 'initialize' });
    const accepted = sessions.accepted(live, 'u1', 10_000);
    const until = sessions.until(live, () => false, 10_000, 'never');

    sessions.drop('s1');
    await expect(control).rejects.toThrow('The session is no longer followed.');
    expect(await accepted).toBeNull();
    await expect(until).rejects.toThrow('The session is no longer followed.');
    expect(sessions.live('s1')).toBeUndefined();
  });
});
