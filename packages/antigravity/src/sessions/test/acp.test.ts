import { describe, it, expect, vi } from 'vitest';
import type { HolderAccess, TailOptions } from '@volant/holder';
import { AgyObserver } from '../observer.js';
import { AgyAcp } from '../acp.js';

// Scrubbed agy 1.5.32 exchanges (AG33, AG34).
const permission = {
  id: '1',
  method: 'session/request_permission',
  params: {
    sessionId: 'conv',
    toolCall: { name: 'run_command', toolCallId: 'call_1', rawInput: { CommandLine: 'git status --short' } },
    options: [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
    ],
  },
};
const question = {
  id: '2',
  method: 'elicitation/create',
  params: {
    sessionId: 'conv',
    toolCallId: 'call_2',
    mode: 'form',
    message: 'The agent has a question.',
    requestedSchema: {
      type: 'object',
      properties: {
        q1: {
          type: 'string',
          title: 'Which color?',
          oneOf: [
            { const: '1', title: 'Red' },
            { const: '2', title: 'Blue' },
          ],
        },
        q1_other: { type: 'string', title: 'Other' },
      },
    },
  },
};
const opened = {
  sessionId: 'conv',
  modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
  models: { currentModelId: 'gemini-4-neon-high' },
  configOptions: [{ id: 'mode', currentValue: 'default' }],
};

function peer() {
  let options: TailOptions;
  const writes: Array<{ id: string; method: string; params: Record<string, unknown>; result?: unknown }> = [];
  let seq = 0;
  const ack = vi.fn(async () => {});
  const line = (data: object) => options.onLine(++seq, JSON.stringify({ jsonrpc: '2.0', ...data }));
  const holder = {
    tail: async (o: TailOptions) => {
      options = o;
      o.onReplayed?.();
      return { close: vi.fn() };
    },
    writePipe: async (_s: string, _l: string, data: string) => {
      writes.push(JSON.parse(data));
    },
    ack,
  } as unknown as HolderAccess;
  const pipe = new AgyAcp(holder, 's', 'launch', 'conv', () => 123);
  async function reply(method: string, result: object) {
    await vi.waitFor(() => expect(writes.at(-1)?.method).toBe(method));
    line({ id: writes.at(-1)!.id, result });
  }
  return { holder, writes, line, pipe, reply, ack };
}

describe('Antigravity ACP', () => {
  it('keeps a resume connected while its session is still absent from the active roster and restores options before sending', async () => {
    const t = peer();
    const observer = new AgyObserver({ volantFolder: '', screen: async () => null, now: () => 123 });
    const pipe = await observer.attach(t.holder, 's', 'launch', 'conv');
    observer.keep([]);
    const started = pipe.start('/work', 'accept-edits', 'gemini-4-carbon-low');
    await t.reply('initialize', { protocolVersion: 1 });
    await t.reply('session/resume', opened);
    await t.reply('session/set_config_option', { configOptions: [{ id: 'mode', currentValue: 'accept-edits' }] });
    await t.reply('session/set_model', {});
    expect(t.writes[2]?.params).toEqual({ sessionId: 'conv', configId: 'mode', value: 'accept-edits' });
    expect(t.writes[3]?.params).toEqual({ sessionId: 'conv', modelId: 'gemini-4-carbon-low' });
    t.line({
      method: 'session/update',
      params: {
        sessionId: 'conv',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            { id: 'model', currentValue: 'gemini-4-carbon' },
            { id: 'thought_level', currentValue: 'low' },
          ],
        },
      },
    });
    await started;
    expect(pipe.variant).toBe('gemini-4-carbon-low');
    await pipe.model('gemini-4-carbon-low');
    expect(t.writes).toHaveLength(4);
    await pipe.prompt('Hello');
    expect(pipe.marker()?.observed?.state).toBe('running');
    const id = t.writes.at(-1)!.id;
    await pipe.cancel();
    expect(t.writes.at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 'conv' } });
    t.line({ id, result: { stopReason: 'cancelled' } });
    expect(pipe.marker()?.observed?.state).toBe('idle');
    observer.close();
  });
  it('tells its listener of each request as it opens and ends, also while the session goes on waiting', async () => {
    const t = peer();
    const observer = new AgyObserver({ volantFolder: '', screen: async () => null, now: () => 123 });
    const seen: string[][] = [];
    const pipe = await observer.attach(t.holder, 's', 'launch', 'conv');

    observer.requestsChanged = () => seen.push([...pipe.cards(), ...pipe.questions()].map((one) => one.id));
    t.line(question);
    const waiting = pipe.marker()?.observed;

    t.line({ ...question, id: '3', params: { ...question.params, toolCallId: 'call_3' } });
    expect(pipe.marker()?.observed).toEqual(waiting);
    t.line({ method: 'session/update', params: { sessionId: 'conv', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'completed' } } });
    expect(seen).toEqual([['launch:1'], ['launch:1', 'launch:2'], ['launch:2']]);
    observer.close();
  });
  it.each([
    ['session/new', ''],
    ['session/resume', 'conv'],
  ])('refuses Auto where %s does not offer it, saying what to choose, before any mode change', async (method, conversation) => {
    const t = peer();
    const pipe = new AgyAcp(t.holder, 's', 'launch', conversation, () => 0);
    await pipe.follow();
    const start = pipe.start('/work', 'auto', 'gemini-4-carbon-low');
    await t.reply('initialize', { protocolVersion: 1 });
    await t.reply(method, opened);
    await expect(start).rejects.toThrow(/does not offer "Auto" on this computer\. "Auto" needs Antigravity's terminal sandbox.*Select "Accept edits" or "Bypass permissions"\./);
    expect(t.writes.map((one) => one.method)).toEqual(['initialize', method]);
  });
  it('selects Auto where agy offers it', async () => {
    const t = peer();
    const pipe = new AgyAcp(t.holder, 's', 'launch', '', () => 0);
    await pipe.follow();
    const start = pipe.start('/work', 'auto', 'gemini-4-neon-high');
    await t.reply('initialize', { protocolVersion: 1 });
    await t.reply('session/new', { ...opened, modes: { currentModeId: 'default', availableModes: [...opened.modes.availableModes, { id: 'auto' }] } });
    await t.reply('session/set_config_option', { configOptions: [{ id: 'mode', currentValue: 'auto' }] });
    await start;
    expect(t.writes.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: 'auto' } });
    expect(pipe.permissionMode).toBe('auto');
  });
  it('keeps the last confirmed permission mode on refusal and leaves a pending request open', async () => {
    const t = peer();
    await t.pipe.follow();
    const started = t.pipe.start('/work', 'default', 'gemini-4-neon-high');
    await t.reply('initialize', { protocolVersion: 1 });
    await t.reply('session/resume', opened);
    await started;

    const changed = t.pipe.setPermissionMode('plan');
    await t.reply('session/set_config_option', { configOptions: [{ id: 'mode', currentValue: 'plan' }] });
    await changed;
    const refused = t.pipe.setPermissionMode('accept-edits');
    t.line({ id: t.writes.at(-1)!.id, error: { message: 'Mode refused' } });
    await expect(refused).rejects.toThrow('Mode refused');
    expect(t.pipe.permissionMode).toBe('plan');

    t.line(permission);
    const writes = t.writes.length;
    await expect(t.pipe.setPermissionMode('default')).rejects.toThrow('Answer the permission prompt first');
    expect(t.pipe.cards()).toHaveLength(1);
    expect(t.writes).toHaveLength(writes);
  });

  it('rejects a failed model change without waiting for a config notification', async () => {
    const t = peer();
    await t.pipe.follow();
    const switched = t.pipe.model('unknown');
    t.line({ id: t.writes[0]!.id, error: { message: 'No such model' } });
    await expect(switched).rejects.toThrow('No such model');
  });
  it('answers only offered options once, retaining an older permission while a question is answered', async () => {
    const t = peer();
    await t.pipe.follow();
    t.line(permission);
    t.line(question);
    const card = t.pipe.cards()[0]!;
    expect(card.summary).toBe('git status --short');
    expect(t.pipe.marker()?.observed?.state).toBe('waiting');
    const q = t.pipe.questions()[0]!;
    expect(q.questions[0]?.options).toEqual(['Red', 'Blue']);
    await t.pipe.answer(q.id, { q1: 'Blue' });
    expect(t.writes[0]).toMatchObject({ id: '2', result: { action: 'accept', content: { q1: '2' } } });
    expect(t.ack).not.toHaveBeenCalled();
    await expect(t.pipe.answer(card.id, 'always')).rejects.toThrow();
    const answer = t.pipe.answer(card.id, 'deny');
    await expect(t.pipe.answer(card.id, 'allow')).rejects.toThrow();
    await answer;
    expect(t.writes[1]).toMatchObject({ id: '1', result: { outcome: { outcome: 'selected', optionId: 'deny' } } });
    expect(t.ack).toHaveBeenCalledWith('s', 'launch', 2);
    expect(t.pipe.cards()).toEqual([]);
  });
  it('requires confirmation when changing permissions and rejects a different conversation', async () => {
    const t = peer();
    await t.pipe.follow();
    const start = t.pipe.start('/work', 'plan', 'gemini-4-neon-high');
    await t.reply('initialize', {});
    await t.reply('session/resume', opened);
    await t.reply('session/set_config_option', opened);
    await expect(start).rejects.toThrow('did not confirm permission');
    const again = t.pipe.start('/work', 'default', 'gemini-4-neon-high');
    await t.reply('initialize', {});
    await t.reply('session/resume', { ...opened, sessionId: 'other' });
    await expect(again).rejects.toThrow('requested conversation');
  });

  it('runs a call from its tool_call until it completes or fails, adds nothing for replayed history or Volant Code’s commands, and empties at the turn’s end', async () => {
    const t = peer();
    // Shapes `agy` 1.6.1 sent for one turn: `tool_call` in_progress, `tool_call_update` pending while it asks, in_progress, then completed.
    const call = (id: string, status: string, args: object, name = 'run_command', sessionUpdate = 'tool_call_update') =>
      t.line({ method: 'session/update', params: { sessionId: 'conv', update: { sessionUpdate, toolCallId: id, name, args, status, kind: 'execute', title: 'title', rawInput: args } } });
    const report = { CommandLine: 'node "C:/Users/me/.volant/server.js" report stage --headline "1/2 testing"' };

    await t.pipe.follow();
    call('old', 'completed', { CommandLine: 'git log' }, 'run_command', 'tool_call');
    expect(t.pipe.running()).toEqual([]);

    await t.pipe.prompt('Run them');
    call('call_1', 'in_progress', { CommandLine: 'sleep 15; echo a' }, 'run_command', 'tool_call');
    call('call_1', 'pending', { CommandLine: 'sleep 15; echo a' });
    call('call_2', 'in_progress', { Path: 'C:\\work\\README.md' }, 'read_file', 'tool_call');
    call('call_3', 'in_progress', report, 'run_command', 'tool_call');
    t.line({ method: 'session/update', params: { sessionId: 'other', update: { sessionUpdate: 'tool_call', toolCallId: 'sub', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'ls' } } } });
    call('call_1', 'in_progress', { CommandLine: 'sleep 15; echo a' });
    expect(t.pipe.running()).toEqual(['run_command: sleep 15; echo a', 'read_file: C:\\work\\README.md']);

    call('call_1', 'completed', { CommandLine: 'sleep 15; echo a' });
    call('call_9', 'failed', {});
    expect(t.pipe.running()).toEqual(['read_file: C:\\work\\README.md']);

    t.line({ id: t.writes.at(-1)!.id, result: { stopReason: 'cancelled' } });
    expect(t.pipe.running()).toEqual([]);
  });

  it('withdraws finished requests and surfaces turn errors', async () => {
    const t = peer();
    await t.pipe.follow();
    expect(t.pipe.marker()).toBeNull();
    t.line({ ...permission, params: { ...permission.params, sessionId: 'other' } });
    expect(t.pipe.cards()).toEqual([]);
    expect(t.writes.pop()).toMatchObject({ error: { code: -32602 } });
    await t.pipe.prompt('Hello');
    t.line(question);
    expect(t.pipe.marker()?.observed?.state).toBe('waiting');
    await expect(t.pipe.answer('launch:2', {})).rejects.toThrow('Which color');
    await t.pipe.answer('launch:2', { q1: 'Green' });
    expect(t.writes[1]?.result).toMatchObject({ content: { q1_other: 'Green' } });
    t.line({ ...permission, params: { ...permission.params, options: [{ kind: 'other' }] } });
    expect(t.pipe.cards()[0]?.notNow).toContain('Unknown');
    t.line({ method: 'session/update', params: { sessionId: 'conv', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'failed' } } });
    expect(t.pipe.cards()).toEqual([]);
    t.line({ id: t.writes[0]!.id, error: { message: 'Unavailable' } });
    expect(t.pipe.marker()?.observed).toEqual({ state: 'failed', detail: 'Unavailable' });
    t.pipe.close();
    await expect(t.pipe.prompt('Hello')).rejects.toThrow('disconnected');
  });
});
