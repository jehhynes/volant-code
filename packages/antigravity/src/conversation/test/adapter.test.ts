import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { ConversationPorts, DeliveryOutcome } from '@volant/domain/contract/conversation';
import type { Session } from '@volant/domain/model';
import { AgyConversationAdapter, pointerLine, transcriptPath } from '../adapter.js';
import { emptyHooks } from '../../sessions/events.js';
import type { HookEvent, LaunchHooks } from '../../sessions/events.js';
import { agy, showing, SWITCHED } from '../../terminal/test/agyTerminal.js';
import type { AgyObserver } from '../../sessions/observer.js';
import { normalize, parseVariants } from '../../models.js';
import { agyRecord } from '../../view.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
const CONVERSATION = 'b1380de9-27b1-4f7e-bc66-092cc3c5a42d';
const MODELS = { from: 'listed' as const, at: 0, providers: [], models: normalize(parseVariants(readFileSync(join(FIXTURES, 'agy-models.txt'), 'utf8'))) };
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The recorded transcript's compaction, its step 9 after a /compact. */
const COMPACTED = `Antigravity compacted the context at your request. [s1-${CONVERSATION}:9]`;

const session = (patch: Partial<Session> = {}): Session => ({ id: 's1', harness: 'antigravity', state: 'idle', launchId: 'L1', nativeSessionId: CONVERSATION, launched: 'gemini-4-hydrogen', effort: 'low', workItemId: 1, ...patch }) as Session;

/** The adapter over a home whose `.gemini` holds the recorded transcript, with the sink and the server's ports recorded. */
function adapter(stored = session(), hooks: LaunchHooks = emptyHooks()) {
  const home = mkdtempSync(join(tmpdir(), 'volant-agy-home-'));
  const path = transcriptPath(home, CONVERSATION);

  dirs.push(home);
  mkdirSync(join(path, '..'), { recursive: true });
  copyFileSync(join(FIXTURES, 'transcript_full.jsonl'), path);

  const messages: Array<{ nativeId: string; text: string; clientId: string | null }> = [];
  const replies: Array<{ nativeId: string; text: string; aside: boolean }> = [];
  const notes: string[] = [];
  /** The steps an earlier server stored. */
  const known = new Set<string>();
  /** How many of the record's first steps retention deleted. */
  const pruned = { steps: 0 };
  const switched = vi.fn();
  const viewChanged = vi.fn();
  const ports = {
    sink: () => ({ message: (nativeId: string, text: string, _at: number, clientId: string | null) => messages.push({ nativeId, text, clientId }), reply: (nativeId: string, text: string, _at: number, aside = false) => replies.push({ nativeId, text, aside }), settle: () => {}, note: (text: string, _line?: null, key?: string) => notes.push(key === undefined ? text : `${text} [${key}]`) }),
    store: { sessions: { session: () => stored }, conversations: { hasTranscriptEntry: (_session: string, id: string) => known.has(id), prunedEntries: () => pruned.steps } },
    screen: async () => null,
    input: { write: async () => ({ rev: 1 }) },
    now: () => Date.parse('2026-12-15T02:04:40Z'),
    log: () => {},
    modelSwitched: switched,
    viewChanged,
  } as unknown as ConversationPorts;
  const observer = { hooks: () => hooks, running: () => [] as string[] } as unknown as AgyObserver;
  const observed = vi.fn(async () => {});

  const folder = join(home, '.volant', 'messages');

  return { observer, subject: new AgyConversationAdapter(ports, { observer, home, models: () => MODELS, observed, messages: folder }), path, folder, messages, replies, notes, known, pruned, switched, viewChanged, observed };
}

describe('AgyConversationAdapter', () => {
  it('offers a structured session the shared modes agy acp lists, switches them as agy names them, and restarts to enter or leave Bypass permissions', async () => {
    const live = session({ harnessRecord: agyRecord(undefined, true), permissionMode: 'acceptEdits' });
    const t = adapter(live);
    const pipe = { conversation: CONVERSATION, modes: ['default', 'accept-edits', 'auto', 'plan'], permissionMode: 'accept-edits', setPermissionMode: vi.fn(async () => {}) };
    t.observer.acp = vi.fn(() => pipe) as unknown as AgyObserver['acp'];
    const config = t.subject.permissionsConfig;

    expect(config.modes?.(live)).toEqual(['acceptEdits', 'auto', 'bypassPermissions']);
    expect(config.current?.(live)).toBe('acceptEdits');
    expect(['acceptEdits', 'auto', 'bypassPermissions'].map((mode) => config.restarts?.(live, mode))).toEqual([false, false, true]);
    await config.switch(live, 'auto', () => null);
    expect(pipe.setPermissionMode).toHaveBeenCalledWith('auto');
    await expect(config.switch(live, 'bypassPermissions', () => null)).rejects.toThrow('only by restarting');
    pipe.permissionMode = 'plan';
    expect(config.current?.(live)).toBe('plan');

    const bypass = { ...live, permissionMode: 'bypassPermissions' };
    expect(config.modes?.(bypass)).toEqual(['acceptEdits', 'auto', 'bypassPermissions']);
    expect(config.current?.(bypass)).toBe('bypassPermissions');
    expect(['acceptEdits', 'auto', 'bypassPermissions'].map((mode) => config.restarts?.(bypass, mode))).toEqual([true, true, false]);
    await expect(config.switch(bypass, 'acceptEdits', () => null)).rejects.toThrow('only by restarting');
    expect(pipe.setPermissionMode).toHaveBeenCalledOnce();
  });

  it('sends structured text once, holds behind a question and switches effort in the same launch', async () => {
    const live = session({ harnessRecord: agyRecord(undefined, true) });
    const t = adapter(live);
    const pipe = { variant: 'gemini-4-carbon-low', conversation: CONVERSATION, prompt: vi.fn(), model: vi.fn(), cancel: vi.fn(), questions: vi.fn((): unknown[] => []), cards: () => [] };
    t.observer.acp = vi.fn(() => pipe) as unknown as AgyObserver['acp'];
    const release = vi.fn();
    const guard = { check: () => null, reserve: async () => ({ current: () => true, release }) };
    const send = () => new Promise<DeliveryOutcome>((done) => t.subject.send(live, { id: 'm1' } as ConversationMessage, 'Hello', done, guard));
    expect(await send()).toEqual({ delivery: 'sent' });
    expect(pipe.prompt).toHaveBeenCalledWith('Hello');
    pipe.questions.mockReturnValueOnce([{}]);
    expect(await send()).toMatchObject({ delivery: 'held' });
    expect(pipe.prompt).toHaveBeenCalledTimes(1);
    expect(t.subject.models.switches(live)).toEqual({ model: true, effort: true, speed: false });
    await t.subject.models.switch!(live, { effort: 'medium' }, guard);
    expect(pipe.model).toHaveBeenCalledWith('gemini-4-carbon-medium');
    expect(t.switched).toHaveBeenCalledWith('s1', 'L1', { effort: 'medium' }, 'gemini-4-carbon-medium');
    expect(await t.subject.interrupt(live, guard)).toBeNull();
    expect(pipe.cancel).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(4);
    pipe.conversation = 'other';
    expect(await t.subject.interrupt(live, guard)).toContain('reconnecting');
    expect(await t.subject.interrupt(live, { ...guard, check: () => 'stale' })).toBe('stale');
    expect(await t.subject.interrupt(live, { ...guard, reserve: async () => ({ refused: 'busy' }) })).toBe('busy');
    expect(pipe.cancel).toHaveBeenCalledOnce();
  });

  it('reads messages and replies from the conversation’s transcript once each, keyed by conversation and step', async () => {
    const t = adapter();

    await t.subject.poll([session()]);
    await t.subject.poll([session()]);

    expect(t.observed).toHaveBeenCalledTimes(2);
    expect(t.messages[0]).toEqual({ nativeId: `${CONVERSATION}:0`, text: 'Run git status --short, then reply with the result in one short sentence.', clientId: null });
    expect(t.replies[0]).toEqual({ nativeId: `${CONVERSATION}:3`, text: 'The working tree is clean (`git status --short` returned no output).', aside: false });
    expect(t.messages).toHaveLength(new Set(t.messages.map((one) => one.nativeId)).size);
    expect(t.notes).toEqual([COMPACTED]);
  });

  it("passes a planner response's text to the sink as written, a [title] line included", async () => {
    const t = adapter();
    const step = { step_index: 21, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T02:08:00Z', model: 'gemini-4-hydrogen-low', content: 'Planned.\n\n[title: Count unread mail per folder]' };

    appendFileSync(t.path, `${JSON.stringify(step)}\n`);
    await t.subject.poll([session()]);

    expect(t.replies.at(-1)).toEqual({ nativeId: `${CONVERSATION}:21`, text: 'Planned.\n\n[title: Count unread mail per folder]', aside: false });
  });

  it('reads nothing for a session that never reported its conversation', async () => {
    const t = adapter();

    await t.subject.poll([session({ nativeSessionId: null })]);
    expect(t.messages).toEqual([]);
    expect(t.subject.cannotSend(session({ nativeSessionId: null }))).toContain('never reported');
    expect(t.subject.cannotSend(session())).toBeNull();
  });

  it('reports the model its launch’s hooks name when it differs from what it launched on, once per launch, and switches a terminal session in place', async () => {
    const neon = session({ launched: 'gemini-4-neon', effort: 'medium' });
    const t = adapter(neon, { ...emptyHooks(), model: 'gemini-4-hydrogen-low' });

    await t.subject.poll([neon]);
    await t.subject.poll([neon]);

    expect(t.switched).toHaveBeenCalledTimes(1);
    expect(t.switched).toHaveBeenCalledWith('s1', 'L1', { model: { requested: { id: 'gemini-4-hydrogen' }, id: 'gemini-4-hydrogen' }, effort: 'low' }, 'gemini-4-hydrogen-low');
    expect(t.subject.models.running(session())).toEqual({ model: 'gemini-4-hydrogen', effort: 'low', speed: null });
    // Another launch has reported nothing yet; one under a restart reports nothing.
    expect(t.subject.models.running(session({ launchId: 'L2' }))).toBeNull();
    await t.subject.poll([session({ launchId: 'L2', launched: 'gemini-4-neon', harnessRecord: agyRecord({ from: 'L2', next: 'L3' }) })]);
    expect(t.switched).toHaveBeenCalledTimes(1);
    // A record that differs from what the launch runs, as after a restart whose old process kept running, is reported once again.
    (t.subject as unknown as { ports: { store: { sessions: { session: () => Session } } } }).ports.store.sessions.session = () => session({ launched: 'gemini-4-carbon', effort: 'high' });
    await t.subject.poll([session()]);
    await t.subject.poll([session()]);
    expect(t.switched).toHaveBeenCalledTimes(2);
    await t.subject.poll([session({ launchId: 'L9' })]);
    expect(t.switched).toHaveBeenCalledTimes(2);
    expect(t.subject.models.switches(session())).toEqual({ model: true, effort: true, speed: false });
    expect(t.subject.models.switches(session({ nativeSessionId: null }))).toEqual({ readOnly: expect.stringContaining('conversation') });
    await expect(t.subject.models.switch!(session(), { effort: 'high' }, { check: () => null, reserve: async () => ({ refused: 'The session ended.' }) })).rejects.toThrow('The session ended.');
  });

  it('reports no model for a session that began to restart while its screen was read', async () => {
    const neon = session({ launched: 'gemini-4-neon', effort: 'medium' });
    const t = adapter(neon, { ...emptyHooks(), model: 'gemini-4-hydrogen-low' });
    const { ports } = t.subject as unknown as { ports: { screen: unknown; store: { sessions: { session: () => Session } } } };

    ports.screen = async () => {
      ports.store.sessions.session = () => ({ ...neon, harnessRecord: agyRecord({ from: 'L1', next: 'L2' }) });
      return null;
    };
    await t.subject.poll([neon]);
    expect(t.subject.models.running(neon)).toBeNull();
    expect(t.switched).not.toHaveBeenCalled();
  });

  it('keeps a terminal switch typed in place over the model hooks reported before it, until a hook event after it names one', async () => {
    const neon = session({ launched: 'gemini-4-hydrogen', effort: 'medium' });
    const before = { e: 'Stop', at: 1, cid: CONVERSATION, root: CONVERSATION, model: 'gemini-4-hydrogen-medium' } as HookEvent;
    const hooks: LaunchHooks = { ...emptyHooks(), last: before, model: 'gemini-4-hydrogen-medium' };
    const t = adapter(neon, hooks);
    const terminal = agy();
    const keys = terminal.io();
    const ports = (t.subject as unknown as { ports: { screen: unknown; input: { write: unknown } } }).ports;

    ports.screen = () => keys.snapshot();
    ports.input.write = (_id: string, data: string, rev: number) => keys.write(data, rev);
    await t.subject.poll([neon]);
    await t.subject.models.switch!(neon, { model: { requested: { id: 'gemini-4-neon' }, id: 'gemini-4-neon' }, effort: 'high' }, { check: () => null, reserve: keys.reserve });
    expect(t.switched).toHaveBeenLastCalledWith('s1', 'L1', { model: { requested: { id: 'gemini-4-neon' }, id: 'gemini-4-neon' }, effort: 'high' }, 'gemini-4-neon-high');
    // The server records the switch.
    Object.assign(neon, { launched: 'gemini-4-neon', effort: 'high' });
    await t.subject.poll([neon]);
    expect(t.switched).toHaveBeenCalledTimes(1);
    expect(t.subject.models.running(neon)).toEqual({ model: 'gemini-4-neon', effort: 'high', speed: null });

    // A later hook event names what runs, as after a switch in the Console.
    ports.screen = async () => ({ ...(await keys.snapshot()), data: showing(SWITCHED, 'Gemini Hydrogen · low').join('\r\n') });
    Object.assign(hooks, { last: { ...before, e: 'PreInvocation', at: 2, model: 'gemini-4-hydrogen-low' }, model: 'gemini-4-hydrogen-low' });
    await t.subject.poll([neon]);
    expect(t.subject.models.running(neon)).toEqual({ model: 'gemini-4-hydrogen', effort: 'low', speed: null });
    expect(t.switched).toHaveBeenCalledTimes(2);
  });

  it("keeps a switch typed before a server restart over the launch's earlier model hook while the status line shows the recorded variant", async () => {
    const neon = session({ launched: 'gemini-4-neon', effort: 'high' });
    const hooks: LaunchHooks = { ...emptyHooks(), last: { e: 'Stop', at: 1, cid: CONVERSATION, root: CONVERSATION, model: 'gemini-4-hydrogen-medium' } as HookEvent, model: 'gemini-4-hydrogen-medium' };
    const t = adapter(neon, hooks);
    const ports = (t.subject as unknown as { ports: { screen: unknown } }).ports;
    let status = 'Gemini Neon · high';

    ports.screen = async () => ({ data: showing(SWITCHED, status).join('\r\n'), cols: 120, rows: 40, rev: 1, keyAt: null });
    await t.subject.poll([neon]);
    await t.subject.poll([neon]);
    expect(t.switched).not.toHaveBeenCalled();
    expect(t.subject.models.running(neon)).toBeNull();

    // The same event once the Console shows it running is reported.
    const other = adapter(neon, hooks);

    (other.subject as unknown as { ports: { screen: unknown } }).ports.screen = ports.screen;
    status = 'Gemini Hydrogen · medium';
    await other.subject.poll([neon]);
    expect(other.switched).toHaveBeenCalledWith('s1', 'L1', { model: { requested: { id: 'gemini-4-hydrogen' }, id: 'gemini-4-hydrogen' }, effort: 'medium' }, 'gemini-4-hydrogen-medium');
  });

  it('reports a Console switch again after a typed switch back, on one launch', async () => {
    const one = session({ launched: 'gemini-4-hydrogen', effort: 'medium' });
    const event = { e: 'Stop', at: 1, cid: CONVERSATION, root: CONVERSATION, model: 'gemini-4-neon-high' } as HookEvent;
    const hooks: LaunchHooks = { ...emptyHooks(), last: event, model: 'gemini-4-neon-high' };
    const t = adapter(one, hooks);
    const terminal = agy({ screen: showing(SWITCHED, 'Gemini Neon · high'), runs: 'Gemini Hydrogen · medium' });
    const keys = terminal.io();
    const ports = (t.subject as unknown as { ports: { screen: unknown; input: { write: unknown } } }).ports;
    const neonSwitch = { model: { requested: { id: 'gemini-4-neon' }, id: 'gemini-4-neon' }, effort: 'high' };

    ports.screen = () => keys.snapshot();
    ports.input.write = (_id: string, data: string, rev: number) => keys.write(data, rev);
    // Switched to Neon in the Console.
    await t.subject.poll([one]);
    expect(t.switched).toHaveBeenLastCalledWith('s1', 'L1', neonSwitch, 'gemini-4-neon-high');
    Object.assign(one, { launched: 'gemini-4-neon', effort: 'high' });

    // Back to Hydrogen from Volant Code.
    await t.subject.models.switch!(one, { model: { requested: { id: 'gemini-4-hydrogen' }, id: 'gemini-4-hydrogen' }, effort: 'medium' }, { check: () => null, reserve: keys.reserve });
    Object.assign(one, { launched: 'gemini-4-hydrogen', effort: 'medium' });

    // Neon again in the Console.
    ports.screen = async () => ({ ...(await keys.snapshot()), data: showing(SWITCHED, 'Gemini Neon · high').join('\r\n') });
    Object.assign(hooks, { last: { ...event, at: 2 } });
    await t.subject.poll([one]);
    expect(t.switched).toHaveBeenCalledTimes(3);
    expect(t.switched).toHaveBeenLastCalledWith('s1', 'L1', neonSwitch, 'gemini-4-neon-high');
  });

  it('reads a transcript that agy also cut into several chunks whole, without a note', async () => {
    const t = adapter();
    const reply = (index: number) => ({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T02:08:00Z', content: `Reply ${index}:${' long text'.repeat(6_000)}` });
    const long = [21, 22, 23, 24].map(reply);

    appendFileSync(t.path, long.map((step) => `${JSON.stringify(step)}\n`).join(''));

    // As agy 1.6.4 writes them: cut every 102,400 bytes, in the middle of a line (AG20).
    const whole = readFileSync(t.path);
    const chunks = join(t.path, '..', 'chunks', 'transcript_full');

    mkdirSync(chunks, { recursive: true });
    for (let nth = 0; nth * 102_400 < whole.length; nth++) writeFileSync(join(chunks, `${String(nth).padStart(8, '0')}.jsonl`), whole.subarray(nth * 102_400, (nth + 1) * 102_400));

    await t.subject.poll([session()]);

    expect(t.messages[0]?.nativeId).toBe(`${CONVERSATION}:0`);
    expect(t.replies.slice(-4).map((one) => one.text)).toEqual(long.map((step) => step.content));
    expect(t.notes).toEqual([COMPACTED]);
  });

  it('notes a reply an interrupt cut off and an error step, each under its step’s key', async () => {
    const t = adapter();
    const lines = readFileSync(t.path, 'utf8').split('\n').filter(Boolean);
    const canceled = lines.findIndex((line) => line.includes('"CANCELED"'));
    const last = JSON.parse(lines.at(-1)!) as { step_index: number };

    lines[canceled] = JSON.stringify({ ...JSON.parse(lines[canceled]!), content: 'The keeper climbed' });
    lines.push(JSON.stringify({ step_index: last.step_index + 1, source: 'SYSTEM', type: 'ERROR_MESSAGE', status: 'DONE', created_at: '2026-12-15T02:09:00Z', content: 'Model quota exceeded.' }));
    writeFileSync(t.path, `${lines.join('\n')}\n`);
    await t.subject.poll([session()]);

    const index = (JSON.parse(lines[canceled]!) as { step_index: number }).step_index;

    expect(t.notes.filter((note) => !note.includes('compacted'))).toEqual([`Interrupted: the reply above was cut off. [s1-${CONVERSATION}:${index}-cut]`, `Antigravity reported an error: Model quota exceeded. [s1-${CONVERSATION}:${last.step_index + 1}]`]);
  });

  it('notes a compaction, as requested when /compact came before it, but not one whose next entry an earlier server stored', async () => {
    const t = adapter();
    const recorded = readFileSync(t.path, 'utf8');

    await t.subject.poll([session()]);
    expect(t.notes).toEqual([COMPACTED]);

    // Without the operator's /compact step, nothing says what started it.
    const other = adapter();

    writeFileSync(other.path, recorded.split('\n').filter((line) => !line.includes('\\n/compact\\n')).join('\n'));
    await other.subject.poll([session()]);
    expect(other.notes).toEqual([COMPACTED.replace(' at your request', '')]);

    const old = adapter();

    old.known.add(`${CONVERSATION}:10`);
    await old.subject.poll([session()]);
    expect(old.notes).toEqual([]);
  });

  it('passes over the steps retention deleted when it reads the transcript again, and gives the whole record when asked', async () => {
    const t = adapter();

    await t.subject.poll([session()]);
    const all = [...t.messages, ...t.replies].map((one) => one.nativeId);
    const step = (id: string) => Number(id.split(':').at(-1));
    const cut = step(t.replies[0]!.nativeId) + 1;

    const again = adapter();

    again.pruned.steps = cut;
    await again.subject.poll([session()]);
    expect([...again.messages, ...again.replies].map((one) => one.nativeId)).toEqual(all.filter((id) => step(id) >= cut));

    const record = (await again.subject.record(session()))!;

    expect(record.map((one) => one.nativeId)).toEqual([...all].sort((a, b) => step(a) - step(b)));
    expect(record.filter((one) => one.type === 'reply').map((one) => [one.text, one.aside])).toEqual(t.replies.map((one) => [one.text, one.aside]));
    expect(again.subject.gone(session())).toBe(false);
    rmSync(again.path);
    expect(await again.subject.record(session())).toBeNull();
    expect(again.subject.gone(session())).toBe(true);

    // A file that is there and cannot be read says nothing of what it holds. The folder stands for one only in a whole read: Windows opens a
    // folder as an empty file, which a reader that follows the transcript takes for a replaced one.
    const unread = adapter();

    rmSync(unread.path);
    mkdirSync(unread.path);
    await expect(unread.subject.record(session())).rejects.toThrow('Could not read');
  });

  it('types a message, counts it sent by its USER_INPUT step, and ties that step to the message', async () => {
    const t = adapter();
    const idle = readFileSync(join(FIXTURES, 'screen-idle.txt'), 'utf8').trimEnd().split('\n').join('\r\n');
    const ports = (t.subject as unknown as { ports: ConversationPorts }).ports as unknown as Record<string, unknown>;
    const written: string[] = [];

    ports['screen'] = async () => ({ data: idle, cols: 120, rows: 40, rev: 1, keyAt: null });
    ports['input'] = {
      write: async (_id: string, data: string) => {
        written.push(data);
        if (data === '\r') writeFileSync(t.path, `${JSON.stringify({ step_index: 21, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-15T02:04:41Z', content: '<USER_REQUEST>\nReply with banana\n</USER_REQUEST>' })}\n`, { flag: 'a' });
        return { rev: 2 };
      },
    };

    const outcome = await new Promise<DeliveryOutcome>((resolve) => t.subject.send(session(), { id: 'm9' } as ConversationMessage, 'Reply with banana', resolve, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));

    await t.subject.poll([session()]);
    expect(outcome).toEqual({ delivery: 'sent' });
    expect(written).toEqual(['\u001b[200~Reply with banana\u001b[201~', '\r']);
    expect(t.messages.at(-1)).toEqual({ nativeId: `${CONVERSATION}:21`, text: 'Reply with banana', clientId: 'm9' });
  });

  it('types for a message from another session one line naming the file that holds its whole text, and ties its step to the message', async () => {
    const t = adapter();
    const idle = readFileSync(join(FIXTURES, 'screen-idle.txt'), 'utf8').trimEnd().split('\n').join('\r\n');
    const ports = (t.subject as unknown as { ports: ConversationPorts }).ports as unknown as Record<string, unknown>;
    const written: string[] = [];
    const text = '[from parent Claude session s0]\nReview the diff — then reply.';
    const pointer = pointerLine(`${t.folder.replaceAll('\\', '/')}/m9.md`);

    expect(pointer).toMatch(/^[\x20-\x7e]+$/);
    ports['screen'] = async () => ({ data: idle, cols: 120, rows: 40, rev: 1, keyAt: null });
    ports['input'] = {
      write: async (_id: string, data: string) => {
        written.push(data);
        if (data === '\r') writeFileSync(t.path, `${JSON.stringify({ step_index: 21, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-15T02:04:41Z', content: `<USER_REQUEST>\n${pointer}\n</USER_REQUEST>` })}\n`, { flag: 'a' });
        return { rev: 2 };
      },
    };

    const outcome = await new Promise<DeliveryOutcome>((resolve) => t.subject.send(session(), { id: 'm9', fromSession: 's0' } as ConversationMessage, text, resolve, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), fromSession: true }));

    await t.subject.poll([session()]);
    expect(outcome).toEqual({ delivery: 'sent' });
    expect(readFileSync(join(t.folder, 'm9.md'), 'utf8')).toBe(text);
    expect(written).toEqual([`\u001b[200~${pointer}\u001b[201~`, '\r']);
    expect(t.messages.at(-1)).toEqual({ nativeId: `${CONVERSATION}:21`, text: pointer, clientId: 'm9' });
  });

  it.each([
    ["a paired environment's session", { peer: { environment: 'env-laptop', session: 's-9', label: 'Codex session s-9 on laptop · Port' } }],
    ['Volant Code', { server: true as const }],
  ])('types the file line for a message from %s, and settles one a stopped server left by that line', async (_from, sender) => {
    const t = adapter();
    const idle = readFileSync(join(FIXTURES, 'screen-idle.txt'), 'utf8').trimEnd().split('\n').join('\r\n');
    const ports = (t.subject as unknown as { ports: ConversationPorts }).ports as unknown as Record<string, unknown>;
    const written: string[] = [];
    const text = '[from Codex session s-9 on laptop · Port]\nRun the Linux tests.';
    const pointer = (id: string) => pointerLine(`${t.folder.replaceAll('\\', '/')}/${id}.md`);
    const step = (index: number, id: string, at: string) => `${JSON.stringify({ step_index: index, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at, content: `<USER_REQUEST>\n${pointer(id)}\n</USER_REQUEST>` })}\n`;

    ports['screen'] = async () => ({ data: idle, cols: 120, rows: 40, rev: 1, keyAt: null });
    ports['input'] = {
      write: async (_id: string, data: string) => {
        written.push(data);
        if (data === '\r') writeFileSync(t.path, step(21, 'm9', '2026-12-15T02:04:41Z'), { flag: 'a' });
        return { rev: 2 };
      },
    };

    const outcome = await new Promise<DeliveryOutcome>((resolve) => t.subject.send(session(), { id: 'm9', sender } as ConversationMessage, text, resolve, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), fromSession: true }));

    await t.subject.poll([session()]);
    expect(outcome).toEqual({ delivery: 'sent' });
    expect(readFileSync(join(t.folder, 'm9.md'), 'utf8')).toBe(text);
    expect(written).toEqual([`\u001b[200~${pointer('m9')}\u001b[201~`, '\r']);

    // A stopped server left m10 being typed; its step shows the file line, so it was sent.
    writeFileSync(t.path, step(22, 'm10', '2026-12-15T02:05:40Z'), { flag: 'a' });

    const outcomes: DeliveryOutcome[] = [];

    t.subject.resolve({ id: 'm10', sessionId: 's1', at: Date.parse('2026-12-15T02:05:00Z'), pastedAt: Date.parse('2026-12-15T02:05:30Z'), text, sender } as ConversationMessage, text, (one) => outcomes.push(one), { check: () => null, reserve: async () => ({ refused: 'unused' }) });
    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    t.subject.close();
  });

  it('settles a message a stopped server left from its step, published as that message, else as uncertain without typing it again', () => {
    const t = adapter();
    const outcomes: DeliveryOutcome[] = [];
    const message = (text: string) => ({ id: 'm1', sessionId: 's1', at: Date.parse('2026-12-15T02:05:00Z'), pastedAt: Date.parse('2026-12-15T02:05:30Z'), text }) as ConversationMessage;
    const guard = { check: () => null, reserve: async () => ({ refused: 'unused' }) };

    t.subject.resolve(message('Write a 400-word story about a lighthouse keeper.\nUse three paragraphs.'), 'Write a 400-word story about a lighthouse keeper.\nUse three paragraphs.', (one) => outcomes.push(one), guard);
    t.subject.resolve(message('Never sent'), 'Never sent', (one) => outcomes.push(one), guard);

    expect(outcomes).toEqual([{ delivery: 'sent' }, { delivery: 'uncertain', error: expect.stringContaining('Could not confirm') }]);
    expect(t.messages.filter((one) => one.text.startsWith('Write a 400-word story'))).toEqual([expect.objectContaining({ clientId: 'm1' })]);
    expect(t.subject.commands()).toEqual([]);
    t.subject.close();
  });
  it('reads a question menu as the page’s prompt and a permission prompt as a permission card, which prompt keys do not answer', async () => {
    const waiting = session({ state: 'waiting' });
    const t = adapter(waiting);
    const ports = (t.subject as unknown as { ports: ConversationPorts }).ports as unknown as Record<string, unknown>;
    const snapshot = (name: string) => ({ data: readFileSync(join(FIXTURES, `screen-${name}.txt`), 'utf8').trimEnd().split('\n').join('\r\n'), cols: 120, rows: 40, rev: 1, keyAt: null });
    let shown = snapshot('question');

    ports['screen'] = async () => shown;
    ports['viewChanged'] = vi.fn();

    const question = await t.subject.prompts.read(waiting);

    expect(question?.prompt).toMatchObject({ options: [{ key: '1', label: 'Tea' }, { key: '2', label: 'Coffee' }], next: false });
    expect(t.subject.prompts.isPermission!(waiting, question!.prompt!)).toBe(false);
    expect(t.subject.prompts.same(question!.prompt!, question!.prompt!)).toBe(true);
    expect(t.subject.prompts.keys(question!.rows, '2')).toEqual({ keys: ['2'], confirm: false });

    shown = snapshot('permission');
    expect(t.subject.prompts.isPermission!(waiting, (await t.subject.prompts.read(waiting))!.prompt!)).toBe(true);
    await t.subject.poll([waiting]);
    expect(t.subject.permissions.open(waiting)).toEqual([expect.objectContaining({ summary: 'git status --short' })]);
    expect(t.subject.permissions.blocker(waiting)).not.toBeNull();
    await expect(t.subject.permissions.answer(waiting, 'other', { decision: 'x' }, 'phone', { check: () => null })).rejects.toThrow('This prompt has changed');

    ports['screen'] = async () => null;
    expect(await t.subject.prompts.read(waiting)).toBeNull();
  });

  describe('reading what was added', () => {
    const line = (index: number, content: string, patch: Record<string, unknown> = {}) =>
      `${JSON.stringify({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T02:08:00Z', content, ...patch })}\n`;
    const asked = (index: number, content: string) => line(index, `<USER_REQUEST>\n${content}\n</USER_REQUEST>`, { source: 'USER_EXPLICIT', type: 'USER_INPUT' });
    /** The adapter after a poll, with what the sink then heard forgotten. */
    const polled = async () => {
      const t = adapter();

      await t.subject.poll([session()]);
      for (const heard of [t.messages, t.replies, t.notes]) heard.length = 0;
      return t;
    };

    it('passes on only the steps added since the last read, before readNow returns', async () => {
      const t = await polled();

      appendFileSync(t.path, asked(21, 'And now?') + line(22, 'Now this.'));
      t.subject.readNow(session());

      expect(t.messages).toEqual([{ nativeId: `${CONVERSATION}:21`, text: 'And now?', clientId: null }]);
      expect(t.replies).toEqual([{ nativeId: `${CONVERSATION}:22`, text: 'Now this.', aside: false }]);
      expect(t.notes).toEqual([]);
    });

    it('waits for the end of a line still being written', async () => {
      const t = await polled();
      const whole = line(21, 'Written in two parts.');

      appendFileSync(t.path, whole.slice(0, 40));
      await t.subject.poll([session()]);
      expect([t.replies, t.notes]).toEqual([[], []]);

      appendFileSync(t.path, whole.slice(40));
      await t.subject.poll([session()]);
      expect(t.replies.map((one) => one.text)).toEqual(['Written in two parts.']);
      expect(t.notes).toEqual([]);
    });

    it('starts again when the transcript is replaced by a shorter one', async () => {
      const t = await polled();

      writeFileSync(t.path, asked(0, 'Start over') + line(1, 'Started over.'));
      await t.subject.poll([session()]);

      expect(t.messages.map((one) => one.text)).toEqual(['Start over']);
      expect(t.replies.map((one) => one.text)).toEqual(['Started over.']);
      expect((await t.subject.record(session()))?.map((one) => one.text)).toEqual(['Start over', 'Started over.']);
    });

    it('notes once a compaction, a line it cannot read and a step index of a second writer that come after the first read', async () => {
      const t = await polled();

      appendFileSync(t.path, line(21, '', { source: 'SYSTEM', type: 'CHECKPOINT' }) + line(22, 'After it.') + '{"kind":"new"}\n' + line(22, 'Other', { type: 'GENERIC' }));
      await t.subject.poll([session()]);
      appendFileSync(t.path, line(23, 'Later.'));
      await t.subject.poll([session()]);

      expect(t.notes.filter((note) => note.includes(`${CONVERSATION}:21`))).not.toEqual([]);
      expect(t.notes.filter((note) => note.startsWith('Some steps of this Antigravity transcript could not be read'))).toHaveLength(1);
      expect(t.notes.filter((note) => note.startsWith('Another Antigravity'))).toHaveLength(1);
    });

    it('passes on again the steps a failed store write left out', async () => {
      const t = adapter();
      const ports = (t.subject as unknown as { ports: { sink: () => { reply: (...args: unknown[]) => unknown } } }).ports;
      const sink = ports.sink();
      const reply = sink.reply;

      ports.sink = () => sink;
      await t.subject.poll([session()]);
      sink.reply = () => {
        throw new Error('database is locked');
      };
      appendFileSync(t.path, line(21, 'Kept.'));
      expect(() => t.subject.readNow(session())).toThrow('database is locked');
      sink.reply = reply;
      t.replies.length = 0;
      t.subject.readNow(session());
      expect(t.replies.map((one) => one.text)).toEqual(['Kept.']);
    });

    it('confirms a message by its step written after an earlier read', async () => {
      const t = await polled();

      appendFileSync(t.path, asked(21, 'Reply with banana'));

      const settled = vi.fn();

      t.subject.resolve({ id: 'm9', sessionId: 's1', text: 'Reply with banana', at: Date.parse('2026-12-15T02:07:00Z') } as ConversationMessage, 'Reply with banana', settled, { check: () => null } as never);
      expect(settled).toHaveBeenCalledWith({ delivery: 'sent' });
      expect(t.messages).toEqual([{ nativeId: `${CONVERSATION}:21`, text: 'Reply with banana', clientId: 'm9' }]);
    });
  });

  describe('tool calls', () => {
    it('reads the conversation’s calls from its transcript, each after the entry before it, and none once the transcript is gone', async () => {
      const t = adapter();

      expect((await t.subject.toolCalls(session()))?.map((call) => [call.after, call.label])).toEqual([
        [`${CONVERSATION}:0`, 'run_command: git status --short'],
        [`${CONVERSATION}:10`, 'ask_question'],
        [`${CONVERSATION}:14`, 'invoke_subagent: Reply with the single word: done'],
      ]);
      rmSync(t.path);
      expect(await t.subject.toolCalls(session())).toBeNull();
    });

    it('gives the calls of the steps it follows with those added since, in step order, and passes the added steps on at the next read', async () => {
      const t = adapter();
      const call = (index: number, command: string) => `${JSON.stringify({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T02:08:00Z', content: `Step ${index}.`, tool_calls: [{ name: 'run_command', args: { CommandLine: command } }] })}\n`;
      const added = async () => (await t.subject.toolCalls(session()))?.slice(3).map((one) => [one.after, one.label]);

      await t.subject.poll([session()]);
      t.replies.length = 0;
      appendFileSync(t.path, call(23, 'npm test'));
      expect(await added()).toEqual([[`${CONVERSATION}:23`, 'run_command: npm test']]);
      expect(t.replies).toEqual([]);

      // Written after a later step, as by a second writer.
      appendFileSync(t.path, call(21, 'git status'));
      expect(await added()).toEqual([[`${CONVERSATION}:21`, 'run_command: git status'], [`${CONVERSATION}:23`, 'run_command: npm test']]);

      await t.subject.poll([session()]);
      expect(t.replies.slice(-2).map((one) => one.text)).toEqual(['Step 21.', 'Step 23.']);
    });

    it('gives none of the calls it read before once the transcript is gone, and an error while it cannot be opened', async () => {
      const t = adapter();

      await t.subject.poll([session()]);

      // As while another process holds the file: only a strict read tells.
      const read = vi.spyOn(TranscriptFile.prototype, 'read').mockImplementation(async (_scope, { strict = false } = {}) => {
        if (strict) throw new Error('EBUSY: resource busy or locked');
      });

      await expect(t.subject.toolCalls(session())).rejects.toThrow('EBUSY: resource busy or locked');
      read.mockRestore();

      rmSync(t.path);
      expect(await t.subject.toolCalls(session())).toBeNull();
    });

    it('shows a structured session’s running calls from ACP and a terminal one’s from its hooks, telling the page when they change', async () => {
      const t = adapter();
      const live = session({ harnessRecord: agyRecord(undefined, true), state: 'running' });
      const pipe = { running: vi.fn(() => ['run_command: sleep 15; echo a', 'run_command: sleep 25; echo b']) };
      const terminal = vi.fn(() => ['read_file: README.md']);

      t.observer.acp = vi.fn(() => pipe) as unknown as AgyObserver['acp'];
      t.observer.running = terminal;

      expect(t.subject.activity(live)).toBe('run_command: sleep 25; echo b and 1 more');
      expect(t.subject.activity(session({ state: 'running' }))).toBe('read_file: README.md');
      expect(t.subject.activity(session({ launchId: null }))).toBeNull();

      await t.subject.poll([live]);
      await t.subject.poll([live]);
      expect(t.viewChanged).toHaveBeenCalledOnce();
      pipe.running.mockReturnValue([]);
      await t.subject.poll([live]);
      expect(t.viewChanged).toHaveBeenCalledTimes(2);
    });
  });
});
