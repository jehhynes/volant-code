import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fieldDefaults } from '@volant/domain/settings/settings';
import type { ClassifyInput, Exec, HarnessValues } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { CODEX_SETTINGS } from '../settings.js';
import { CODEX, CODEX_MODELS_MS, codexLaunch, codexModelChoices, codexHarness, codexStopTarget, withConfigured } from '../harness.js';
import type { CodexInstructionPorts, CodexReadPorts, CodexRunnerPorts } from '../harness.js';
import type { ThreadResumePorts } from '../app-server/threadResume.js';
import type { CodexStopPorts } from '../app-server/threadStop.js';
import { threadOf, threadRecord } from '../sessions/record.js';
import { isThread } from '../view.js';

/** Codex's own settings, read from a `sessions` object as the server reads them. */
const settings = (model: string, codexPath = 'codex'): HarnessValues => ({ ...fieldDefaults(CODEX_SETTINGS.fields), path: codexPath, model });
/** Unused: these tests run no session operation. */
const threads = {} as ThreadResumePorts;
const stops = {} as Omit<CodexStopPorts, 'consoles'>;
const consoles = { ensure: vi.fn(), end: vi.fn(), close: vi.fn(), unended: vi.fn(() => []) };
const reads = {} as CodexReadPorts;
const instructions = {} as CodexInstructionPorts;
/** Codex's runners, given so the harness builds none; unused unless a test passes its own. */
const runners = (given: object = {}) => ({ thread: {}, codexPath: () => 'codex', nodePath: () => 'node', volantFolder: tmpdir(), ...given }) as unknown as CodexRunnerPorts;
const INPUT: ClassifyInput = { systemPrompt: 'Classify.', choices: [{ name: 'dev:build', description: 'Build', focus: null }], rates: false, focusIds: [], context: '[ticket] Fix a typo.', model: null, timeoutSeconds: 12, cwd: tmpdir() };

afterEach(() => {
  vi.useRealTimers();
});

describe('model choices', () => {
  it("lists Codex's models through every page of model/list, without hidden ones, labelled by their display names", async () => {
    const asked: unknown[] = [];
    const pages: Record<string, unknown> = {
      first: { data: [{ id: 'a', model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', hidden: false }, { id: 'h', model: 'gpt-old', displayName: 'Old', hidden: true }], nextCursor: 'two' },
      two: { data: [{ id: 'gpt-mini', model: '', displayName: '' }], nextCursor: null },
    };
    const appServer = { request: async (method: string, params: Record<string, unknown> = {}) => (asked.push([method, params]), pages[(params['cursor'] as string | undefined) ?? 'first'] as never) };

    expect(await codexModelChoices(appServer)).toEqual([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }, { id: 'gpt-mini', label: 'gpt-mini' }]);
    expect(asked).toEqual([['model/list', {}], ['model/list', { cursor: 'two' }]]);
  });

  it('throws when model/list fails, which leaves the configured Codex model alone', async () => {
    await expect(codexModelChoices({ request: async () => Promise.reject(new Error('unknown method')) })).rejects.toThrow('unknown method');
    expect(withConfigured([], 'gpt-6.2-sol')).toEqual([{ id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' }]);
    expect(withConfigured([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }], ' gpt-6.2-sol ')).toEqual([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }]);
    expect(withConfigured([], '')).toEqual([]);
  });
});

describe('codexHarness', () => {
  const list = { data: [{ model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' }] };

  it('asks for the model list once, and again after a failure', async () => {
    const request = vi.fn<(method: string) => Promise<unknown>>().mockRejectedValueOnce(new Error('not ready')).mockResolvedValue(list);
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: request as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    expect(CODEX.label).toBe('Codex');
    expect(CODEX.icon).toMatch(/^M[0-9.]/);
    expect(await harness.models(settings('gpt-custom'), [])).toEqual({ configured: 'gpt-custom', choices: [{ id: 'gpt-custom', label: 'gpt-custom' }] });
    expect(await harness.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(await harness.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('offers the configured model alone when the list is slow, and the list once it arrives', async () => {
    vi.useFakeTimers();
    let answer: (value: unknown) => void = () => {};
    const request = vi.fn(() => new Promise((done) => (answer = done)));
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: request as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    const slow = harness.models(settings('gpt-custom'), []);
    await vi.advanceTimersByTimeAsync(CODEX_MODELS_MS);
    expect(await slow).toEqual({ configured: 'gpt-custom', choices: [{ id: 'gpt-custom', label: 'gpt-custom' }] });

    answer(list);
    expect(await harness.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("runs triage with the configured CLI, its environment and Codex's config.toml, and is not available without the CLI", async () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'volant-codex-'));

    try {
      writeFileSync(join(codexHome, 'config.toml'), '');
      const exec = vi.fn<Exec>(async (_file, args) => {
        writeFileSync(args[args.indexOf('--output-last-message') + 1]!, '{"playbook":"dev:build"}');
        return { code: 0, stdout: readFileSync(join(import.meta.dirname, 'fixtures/classifier-output.jsonl'), 'utf8'), stderr: '', missing: false, timedOut: false };
      });
      const harness = codexHarness({ conversation: {} as never, exec, appServer: { request: vi.fn() as never, close: () => {} }, codexHome, env: { CODEX_HOME: codexHome }, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

      expect(await harness.classify(INPUT, settings('', 'custom-codex'))).toMatchObject({ playbook: 'dev:build' });
      expect(exec.mock.calls[0]![0]).toBe('custom-codex');
      expect(exec.mock.calls[0]![2].env).toEqual({ CODEX_HOME: codexHome });
      expect(await harness.available(settings('', join(codexHome, 'missing.exe')))).toBe(false);
    } finally {
      rmSync(codexHome, { recursive: true, force: true });
    }
  });
});

describe('a restart', () => {
  const stored = (id: string, patch: Partial<Session>): Session => ({ id, harness: 'codex', state: 'starting', shortId: null, ...patch }) as Session;

  it('settles each start a stopped server left through the thread runner, fails one an earlier server made with codex exec, and asks the runner nothing when no thread is starting', async () => {
    const thread = { reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'thread' }))) };
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners({ thread }), titles: { title: () => null } });
    const app = stored('s1', { harnessRecord: threadRecord(null) });

    expect(await harness.reconcile([app, stored('s3', { state: 'ended', harnessRecord: threadRecord(null) })])).toEqual([{ sessionId: 's1', failed: 'thread' }]);
    expect(thread.reconcile).toHaveBeenCalledWith([app]);
    expect(await harness.reconcile([stored('s3', { state: 'idle', harnessRecord: threadRecord(null) })])).toEqual([]);
    expect(thread.reconcile).toHaveBeenCalledTimes(1);
    expect(await harness.reconcile([stored('s4', { harnessRecord: null, nativeSessionId: 'exec-thread' })])).toEqual([{ sessionId: 's4', failed: 'The server stopped while the session was starting.' }]);
    expect(thread.reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("reading Codex sessions", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', harness: 'codex', state: 'running', nativeSessionId: 'thread-1', ...patch }) as Session;

  it("reads app-server threads through the thread runner and no session an earlier server ran with codex exec, which is then not listed", async () => {
    const thread = { observe: vi.fn(async (asked: Session[]) => ({ sessions: asked.map((one) => ({ sessionId: one.id, state: 'idle' as const, detail: null })) })) };
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads: { repeated: { warn: () => {}, recovered: () => {} } }, consoles, instructions, runners: runners({ thread }), titles: { title: () => null } });
    const app = stored({ harnessRecord: threadRecord(null) });
    const old = stored({ id: 'old', harnessRecord: null });

    expect(await harness.observe([app, old])).toEqual({ sessions: [{ sessionId: 's1', state: 'idle', detail: null }], identities: [], lost: [], idle: [], idleSince: {}, unobserved: [] });
    expect(thread.observe).toHaveBeenCalledWith([app]);
  });

  it('names the thread runner in the warning of a failed read, leaving its threads unobserved', async () => {
    const thread = { observe: vi.fn(async () => ({ error: 'The threads cannot be listed.' })) };
    const warnings: string[] = [];
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads: { repeated: { warn: (_key, line) => warnings.push(line), recovered: () => {} } }, consoles, instructions, runners: runners({ thread }), titles: { title: () => null } });

    expect(await harness.observe([stored({ harnessRecord: threadRecord(null) })])).toMatchObject({ sessions: [], unobserved: ['s1'] });
    expect(warnings).toEqual(['sessions: could not list running Codex app-server sessions: The threads cannot be listed; trying again']);
  });
});

describe('a new Codex session', () => {
  it("runs as an app-server thread under a launch chosen before its start", () => {
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    expect(harness.prepare(settings(''), () => 'uuid-1', 'structured')).toEqual({ launchId: 'uuid-1', harnessRecord: threadRecord(null) });
    expect(codexLaunch(() => 'uuid-2')).toEqual({ launchId: 'uuid-2', harnessRecord: threadRecord(null) });
  });

  it('starts, and has its turns followed from the app-server, without Volant Code hooks', () => {
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    expect(harness.interactiveRefusal()).toBeNull();
    expect(harness.followsTurns()).toBe(true);
  });
});

describe('a Codex thread record', () => {
  it("reads the instructions a thread was given, and a record of another version or form, or another harness's, as no thread", () => {
    const delivered = { hash: 'hash-1', compactionId: 'compaction-1' };

    expect(threadOf({ harness: 'codex', harnessRecord: threadRecord(delivered) })).toEqual({ instructions: delivered });
    expect(threadOf({ harness: 'codex', harnessRecord: threadRecord(null) })).toEqual({ instructions: null });
    expect(isThread({ harness: 'acme', harnessRecord: threadRecord(null) })).toBe(false);
    for (const harnessRecord of [null, { version: 2, data: { instructions: null } }, { version: 1, data: {} }, { version: 1, data: { instructions: { hash: 7, compactionId: null } } }, { version: 1, data: { codeMode: true } }]) {
      expect(threadOf({ harness: 'codex', harnessRecord })).toBeNull();
      expect(isThread({ harness: 'codex', harnessRecord })).toBe(false);
    }
  });
});

describe("a Codex session's operations", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', harness: 'codex', state: 'ended', nativeSessionId: 'thread-1', ...patch }) as Session;

  it('offers an app-server thread a resume, and a codex exec run nothing', () => {
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });
    const ops = harness.session(stored({ harnessRecord: threadRecord(null) }));

    expect(ops.resume).toBeTypeOf('function');
    expect(harness.session(stored({}))).toEqual({});
  });

  it("opens and closes an app-server session's Console terminal, a client of the thread, without the session", async () => {
    const terminals = { ensure: vi.fn(async () => {}), end: vi.fn(async () => {}), close: vi.fn(async () => {}), unended: vi.fn(() => []) };
    const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles: terminals, instructions, runners: runners(), titles: { title: () => null } });
    const terminal = harness.session(stored({ state: 'idle', harnessRecord: threadRecord(null) })).terminal?.();

    if (terminal?.kind !== 'client') throw new Error(`A thread's Console terminal is a client, not ${JSON.stringify(terminal)}.`);
    expect(terminal.id).toBe('s1/console');
    await terminal.open();
    expect(terminals.ensure.mock.calls).toEqual([['s1']]);
    expect(terminals.close).not.toHaveBeenCalled();
    await terminal.close();
    expect(terminals.close.mock.calls).toEqual([['s1']]);
    expect(harness.session(stored({ state: 'idle' })).terminal).toBeUndefined();
  });
});

describe("a Codex session's session-start hook", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', harness: 'codex', state: 'running', nativeSessionId: 'thread-1', ...patch }) as Session;
  const texts = { contract: (session: Session) => `contract of ${session.id}`, rules: (session: Session) => `rules of ${session.id}` };
  const harness = codexHarness({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions: texts, runners: runners(), titles: { title: () => null } });

  it('gives an app-server thread its contract and the conversation rules after a compaction or a resume', () => {
    const thread = stored({ harnessRecord: threadRecord(null) });

    expect(harness.restore?.(thread, 'compact')).toEqual({ session: thread, text: 'contract of s1\n\nrules of s1' });
    expect(harness.restore?.(thread, 'resume')).toEqual({ session: thread, text: 'contract of s1\n\nrules of s1' });
  });

  it('gives a session an earlier server ran with codex exec nothing', () => {
    const run = stored({ harnessRecord: null });

    expect(harness.restore?.(run, 'compact')).toBeNull();
    expect(harness.restore?.(run, 'resume')).toBeNull();
  });
});

describe('stop target', () => {
  const session = (patch: Partial<Session>): Session => ({ id: 's1', harness: 'codex', state: 'running', shortId: 'thread-1', harnessRecord: threadRecord(null), released: false, releasing: false, ...patch }) as Session;

  it('stops an app-server thread, one still starting before Codex gave its thread ID included, and one Volant Code is releasing', () => {
    expect(codexStopTarget(session({}))).toEqual({ sessionId: 's1', harness: 'codex', shortId: 'thread-1' });
    expect(codexStopTarget(session({ state: 'starting', shortId: null }))).toEqual({ sessionId: 's1', harness: 'codex', shortId: null });
    expect(codexStopTarget(session({ released: true, releasing: true }))).toEqual({ sessionId: 's1', harness: 'codex', shortId: 'thread-1' });
  });

  it('gives no target for an ended or released session, or a session an earlier server ran with codex exec', () => {
    expect(codexStopTarget(session({ state: 'ended' }))).toBeNull();
    expect(codexStopTarget(session({ released: true }))).toBeNull();
    expect(codexStopTarget(session({ harnessRecord: null }))).toBeNull();
    expect(codexStopTarget(session({ harnessRecord: null, state: 'starting', shortId: null }))).toBeNull();
  });
});
