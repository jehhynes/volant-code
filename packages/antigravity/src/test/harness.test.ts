import { setServerLanguage, t } from '@volant/shared/language/serverTexts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationPorts } from '@volant/domain/contract/conversation';
import type { ExecResult, HarnessEvent, HarnessPorts } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { HolderLookup } from '@volant/holder';
import { agyStopTarget, antigravity, ANTIGRAVITY, pruneLaunches } from '../harness.js';
import { agySettings } from '../settings.js';
import { agyRecord } from '../view.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const held = (patch: Partial<Session> = {}): Session =>
  ({ id: 's1', harness: 'antigravity', harnessRecord: agyRecord(), state: 'running', stateDetail: null, shortId: 'abcd1234', launchId: 'L1', nativeSessionId: 'conv-1', ...patch }) as Session;

describe('Antigravity’s declaration and view', () => {
  it('offers structured and terminal sessions, does not triage, and serves Google’s models by its own sign-in', () => {
    expect(ANTIGRAVITY).toMatchObject({ label: 'Antigravity', modes: { run: 'switch' }, ownProvider: 'google', noTriage: expect.any(Function) });
    expect(ANTIGRAVITY).not.toHaveProperty('environment');
    expect(ANTIGRAVITY.ownsModel('gemini-4-neon')).toBe(true);
    expect(ANTIGRAVITY.ownsModel('claude-opus-5-5')).toBe(false);
  });

  it('writes its settings and its triage refusal in the language the server sets after the harness was made', () => {
    const made = antigravity();

    setServerLanguage('en-XA');

    try {
      expect(made.settings.fields.every((field) => field.label.startsWith('['))).toBe(true);
      expect(made.noTriage!()).toMatch(/^\[/);
    } finally {
      setServerLanguage('en');
    }
  });

  it('defaults to structured sessions and keeps earlier sessions terminal', () => {
    expect(ANTIGRAVITY.settings.fields.find((one) => one.key === 'mode')?.default).toBe('structured');
    expect(ANTIGRAVITY.view(held()).modes).toMatchObject({ mode: 'terminal' });
    const view = ANTIGRAVITY.view(held({ harnessRecord: agyRecord(undefined, true) }));
    expect(view.modes).toMatchObject({ mode: 'structured' });
    expect(view.console).toBeUndefined();
  });

  it('explains report permissions off Windows', () => {
    const help = (platform: string) => agySettings(platform).fields.find((field) => field.key === 'enabled')?.help;

    expect(help('win32')).toBe('Offer Antigravity CLI for new work when it is installed.');
    expect(help('linux')).toBe(`Offer Antigravity CLI for new work when it is installed. ${t('settings.antigravity.enabled.reports.help')}`);
    expect(help('darwin')).toContain(t('settings.antigravity.enabled.reports.help'));
  });

  it('shows a held session with its Console, its waits answered there, and one it did not hold with nothing', () => {
    expect(ANTIGRAVITY.view(held())).toMatchObject({ displayId: 'abcd1234', console: expect.any(Object), messageResumes: true, waitsOn: null, pending: [], held: true, noMessages: null });
    expect(ANTIGRAVITY.view(held({ state: 'waiting', stateDetail: 'permission-prompt' }))).toMatchObject({
      waitsOn: 'permission',
      pending: [{ shape: 'terminal-prompt', title: 'Antigravity asks for permission' }],
    });
    expect(ANTIGRAVITY.view(held({ state: 'waiting', stateDetail: 'question-menu' }))).toMatchObject({ waitsOn: 'question' });
    expect(ANTIGRAVITY.view(held({ harnessRecord: null }))).toMatchObject({ held: false, noConsole: expect.any(String), messageResumes: false });
  });

  it('stops a held session in any state but ended', () => {
    expect(agyStopTarget(held({ state: 'starting' }))).toEqual({ sessionId: 's1', harness: 'antigravity', shortId: 'abcd1234' });
    expect(agyStopTarget(held({ state: 'ended' }))).toBeNull();
    expect(agyStopTarget(held({ harnessRecord: null }))).toBeNull();
  });

  it('prunes the files of launches no active session runs under once they are a day old', () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    const old = Date.now() / 1000 - 2 * 24 * 3600;

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));

    for (const name of ['L1.agy.jsonl', 'L2.agy.jsonl', 'L2.agy-settings.json', 'L3.agy.jsonl', 'other.json']) {
      writeFileSync(join(folder, 'activity', name), '');
      if (name !== 'L3.agy.jsonl') utimesSync(join(folder, 'activity', name), old, old);
    }

    pruneLaunches(folder, new Set(['L1']), Date.now());
    expect(['L1.agy.jsonl', 'L2.agy.jsonl', 'L2.agy-settings.json', 'L3.agy.jsonl', 'other.json'].map((name) => existsSync(join(folder, 'activity', name)))).toEqual([true, false, false, true, true]);
  });
});

describe('Antigravity as a harness', () => {
  function create(stored: Session[], options: { usage?: string; typedAt?: number | null; onScreen?: () => void; now?: () => number } = {}) {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));
    const sent: HarnessEvent[] = [];
    const readRoster = vi.fn(async () => {});

    dirs.push(folder);
    mkdirSync(join(folder, 'activity'));

    const exec = vi.fn(async (_file: string, args: readonly string[]): Promise<ExecResult> => ({
      code: 0,
      stdout: args.includes('usage') ? (options.usage ?? '') : 'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n',
      stderr: '',
      missing: false,
      timedOut: false,
    }));
    const ports = {
      osHome: folder,
      env: {},
      volantFolder: folder,
      exec,
      values: () => ({}),
      launch: () => ({ file: 'agy', args: [], program: 'agy' }),
      nodePath: () => 'node',
      artifactsDir: () => join(folder, 'artifacts', 'w1'),
      running: () => true,
      idleMs: 1000,
      sessions: {
        session: (id: string) => stored.find((one) => one.id === id) ?? null,
        started: () => stored,
        active: () => stored,
        byNativeId: () => null,
        nativeIds: () => new Set(),
        latest: () => true,
        revivable: () => true,
        update: () => {},
      },
      workItemKey: () => null,
      resumeLaunch: () => null,
      contract: () => '',
      rules: () => '',
      holder: async (): Promise<HolderLookup> => ({ gone: true }),
      onHolderGone: () => {},
      terminals: { screen: async () => (options.onScreen?.(), options.typedAt === undefined ? null : { data: '', cols: 120, rows: 40, keyAt: options.typedAt }), typedAt: () => undefined, read: async () => {} },
      lanes: { resume: async () => null, terminal: async () => null, ending: () => false, resuming: () => false, resumeInFlight: () => false },
      guard: () => {},
      readRoster,
      send: (event: HarnessEvent) => sent.push(event),
      run: (_reason: string, work: () => Promise<unknown>) => work(),
      track: () => {},
      repeated: { warn: () => {}, recovered: () => {} },
      now: options.now ?? (() => 0),
      log: () => {},
    } as unknown as HarnessPorts<HolderLookup>;

    return { runtime: antigravity().create(ports), sent, readRoster, folder, exec };
  }

  it('sends each session’s observed state once between roster reads, and reads the roster once a starting session’s conversation shows', async () => {
    const running = held({ state: 'idle' });
    const starting = held({ id: 's2', state: 'starting', launchId: 'L2', nativeSessionId: null });
    const t = create([running, starting]);

    writeFileSync(join(t.folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: 'conv-1', root: 'conv-1' })}\n`);
    writeFileSync(join(t.folder, 'activity', 'L2.agy.jsonl'), `${JSON.stringify({ e: 'SessionStart', at: 1, cid: 'conv-2', root: 'conv-2' })}\n`);

    const adapter = t.runtime.conversation({ store: { sessions: { session: () => null } } } as unknown as ConversationPorts);

    await adapter.poll([running, starting]);
    await adapter.poll([running, starting]);

    expect(t.sent).toEqual([{ type: 'state-observed', sessionId: 's1', state: 'running', detail: null, launchId: 'L1' }]);
    expect(t.readRoster).toHaveBeenCalledTimes(2);
  });

  it('sends no state a poll read once the roster observed the session while its screen was read', async () => {
    const stored = [held({ state: 'idle', stateAt: 1 })];
    // The roster takes the session's turn in while the poll reads its screen.
    const t = create(stored, { onScreen: () => void (stored[0] = { ...stored[0]!, state: 'running', stateAt: 2 }) });

    writeFileSync(join(t.folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: 'conv-1', root: 'conv-1' })}\n`);

    const adapter = t.runtime.conversation({ store: { sessions: { session: () => null } } } as unknown as ConversationPorts);
    const polled = stored[0]!;

    await adapter.poll([polled]);
    expect(t.sent).toEqual([]);
  });

  it("sends the next turn's state after a poll it skipped for a roster read, though an earlier poll sent the same state", async () => {
    const stored = [held({ state: 'idle', stateAt: 1 })];
    let clock = 0;
    let during = (): void => undefined;
    const t = create(stored, { onScreen: () => during(), now: () => clock });

    writeFileSync(join(t.folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'PreInvocation', at: 1, cid: 'conv-1', root: 'conv-1' })}\n`);
    const adapter = t.runtime.conversation({ store: { sessions: { session: () => null } } } as unknown as ConversationPorts);
    const running = { type: 'state-observed', sessionId: 's1', state: 'running', detail: null, launchId: 'L1' };

    await adapter.poll([stored[0]!]);
    expect(t.sent).toEqual([running]);
    // The flow applied it; the roster then finds the turn ended while the next poll reads the screen.
    stored[0] = { ...stored[0]!, state: 'running', stateAt: 2 };
    during = () => void (stored[0] = { ...stored[0]!, state: 'idle', stateAt: 3 });
    clock = 2_000;
    await adapter.poll([stored[0]!]);
    expect(t.sent).toEqual([running]);
    // The next turn's hooks show it running again.
    during = () => undefined;
    clock = 4_000;
    await adapter.poll([stored[0]!]);
    expect(t.sent).toEqual([running, running]);
  });

  it('prepares a launch and a held record, lists its models, refuses a start whose variant the list lacks, and ends a held session the holder lost', async () => {
    const t = create([held()]);

    expect(t.runtime.prepare({}, () => 'L9', 'terminal')).toEqual({ launchId: 'L9', harnessRecord: agyRecord() });
    expect((await t.runtime.models({})).models.map((one) => one.id)).toEqual(['gemini-4-hydrogen']);
    expect(
      await t.runtime.start({
        sessionId: 's1',
        workItemId: 1,
        kind: 'task',
        harness: 'antigravity',
        cwd: 'C:/w',
        prompt: 'p',
        contract: 'c',
        name: 'n',
        permissionMode: 'acceptEdits',
        model: 'gemini-4-hydrogen',
        effort: 'high',
        speed: null,
        mode: 'terminal',
        launchId: 'L1',
      }),
    ).toEqual({ error: expect.stringContaining('does not list gemini-4-hydrogen-high') });
    expect(await t.runtime.observe([held()])).toMatchObject({ lost: ['s1'] });
    expect(t.runtime.oneShot).toBeUndefined();
    expect(await t.runtime.exportConversation(held({ nativeSessionId: null }))).toEqual([]);
    expect(Object.keys(t.runtime.session(held())).sort()).toEqual(['resume', 'terminal']);
    expect(t.runtime.session(held({ harnessRecord: null }))).toEqual({});
    // A refused start writes no launch files.
    expect(existsSync(join(t.folder, 'activity', 'L1.agy-instructions.md'))).toBe(false);
  });

  it('finds the limit a failed turn ended at once, none for a turn that ended well, leaves a restarting session to its restart, and gives a limit wait’s last typing', async () => {
    const usage = readFileSync(join(import.meta.dirname, 'fixtures', 'agy-usage.json'), 'utf8').replace('"window":"5h","remaining_fraction":1,', '"window":"5h","remaining_fraction":0,');
    const ended = held({ state: 'failed', stateDetail: 'The model is unavailable.', launched: 'gemini-4-hydrogen' });
    const restarting = held({ id: 's3', launchId: 'L3', harnessRecord: agyRecord({ from: 'L3', next: 'L4' }) });
    const fine = held({ id: 's4', state: 'running', launchId: 'L5', launched: 'gemini-4-hydrogen' });
    const t = create([ended, restarting, fine], { usage, typedAt: 5 });

    await t.runtime.models({});
    writeFileSync(join(t.folder, 'activity', 'L1.agy.jsonl'), `${JSON.stringify({ e: 'Stop', at: 0, cid: 'conv-1', root: 'conv-1', reason: 'ERROR', error: 'The model is unavailable.' })}\n`);
    writeFileSync(join(t.folder, 'activity', 'L5.agy.jsonl'), `${JSON.stringify({ e: 'Stop', at: 0, cid: 'conv-5', root: 'conv-5', idle: true })}\n`);
    writeFileSync(join(t.folder, 'activity', 'L3.agy.jsonl'), `${JSON.stringify({ e: 'PreInvocation', at: 2, cid: 'conv-3', root: 'conv-3' })}\n`);

    const adapter = t.runtime.conversation({ store: { sessions: { session: () => null } } } as unknown as ConversationPorts);

    await adapter.poll([ended, restarting, fine]);
    await adapter.poll([ended, restarting, fine]);
    await vi.waitFor(() =>
      expect(t.sent).toContainEqual({ type: 'limit-found', sessionId: 's1', limit: expect.objectContaining({ kind: 'usage', window: '5h', resetsAt: Date.parse('2026-12-16T04:20:40Z') }), launchId: 'L1' }),
    );
    expect(t.sent.filter((event) => event.type === 'limit-found')).toHaveLength(1);
    expect(t.sent.filter((event) => 'sessionId' in event && event.sessionId === 's3')).toEqual([]);

    const waiting = held({ state: 'idle', rateLimit: { kind: 'usage', window: '5h', resetsAt: 1, exact: true, cli: false, message: null, since: 0, at: 0, launchId: 'L1', attempts: 0, nextAt: 1 } });

    expect(await t.runtime.observe([waiting])).toMatchObject({ lost: ['s1'], typedAt: { s1: 5 } });
    expect(await t.runtime.observe([held()])).toMatchObject({ typedAt: {} });
    expect(await t.runtime.contextWindow('gemini-4-neon')).toBe(1_048_576);
    expect(await t.runtime.contextWindow('claude-opus-5-5')).toBeNull();
    expect(t.runtime.switchMode).toEqual(expect.any(Function));
  });
});
