import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fieldDefaults } from '@volant/domain/settings/settings';
import type { ClassifyInput, Exec, HarnessValues } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { CLAUDE, claudeLaunch, claudeModelChoices, claudeHarness, claudeReconcile, claudeStopTarget } from '../harness.js';
import { CLAUDE_SETTINGS } from '../settings.js';
import type { ClaudeRunnerPorts } from '../harness.js';
import type { HeldResumePorts } from '../sessions/heldResume.js';
import type { ClaudeStopPorts } from '../sessions/heldStop.js';
import type { ClaudeSignalPorts } from '../sessions/signals.js';
import type { MarkerWatchPorts } from '../hooks/markerWatch.js';
import type { ClaudeReportPorts } from '../sessions/reports.js';
import { heldRecord } from '../sessions/record.js';

/** Claude's own settings, read from a `sessions` object as the server reads them. */
const settings = (sessions: HarnessValues): HarnessValues => ({ ...fieldDefaults(CLAUDE_SETTINGS.fields), ...sessions });
/** Unused: these tests run no session operation. */
const held = {} as HeldResumePorts;
const stops = {} as ClaudeStopPorts;
const signals = { onHolderGone: () => {} } as unknown as ClaudeSignalPorts;
const markers = {} as Omit<MarkerWatchPorts, 'read'>;
const reports = {} as ClaudeReportPorts;
/** Claude's runners, given so the harness builds none: `held` the holder's. */
const runners = (held: object = {}) => ({ held, nodePath: () => 'node' }) as unknown as ClaudeRunnerPorts;
const OUTPUT = readFileSync(join(import.meta.dirname, 'fixtures', 'classifier-output.json'), 'utf8');
const INPUT: ClassifyInput = { systemPrompt: 'Classify the issue.', choices: [{ name: 'dev:develop', description: 'Build a change', focus: null }], rates: false, focusIds: [], context: 'Issue #1 text', model: null, timeoutSeconds: 180, cwd: 'C:/home/.volant' };

describe('model choices', () => {
  it("offers Claude's aliases, then its configured model and each other model settings.json names, once", () => {
    const choices = claudeModelChoices(settings({ model: 'claude-opus-4-1' }), ['sonnet', 'claude-haiku-4-5', '', ' claude-opus-4-1 ']);

    // Claude Code's aliases and their 1M-context variants.
    expect(choices.map((one) => one.id)).toEqual(['opus', 'sonnet', 'haiku', 'opus[1m]', 'sonnet[1m]', 'claude-opus-4-1', 'claude-haiku-4-5']);
    expect(choices[0]).toEqual({ id: 'opus', label: 'opus' });
  });
});

describe('claudeHarness', () => {
  it("names Claude, offers its configured model with the choices, and runs triage with the configured CLI and Claude's settings", async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: OUTPUT, stderr: '', missing: false, timedOut: false }));
    const harness = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec, settingsPath: join(tmpdir(), 'volant-no-such-dir', 'settings.json'), held, stops, signals, markers, reports, runners: runners() });

    expect(CLAUDE.label).toBe('Claude');
    expect(CLAUDE.icon).toMatch(/^M[0-9.]/);
    const models = await harness.models(settings({ model: 'claude-opus-4-1' }), ['claude-haiku-4-5']);
    expect(models.configured).toBe('claude-opus-4-1');
    expect(models.choices.map((one) => one.id)).toEqual(expect.arrayContaining(['claude-opus-4-1', 'claude-haiku-4-5']));
    expect(await harness.classify(INPUT, settings({ path: 'custom-claude' }))).toMatchObject({ playbook: 'dev:develop' });
    expect(exec.mock.calls[0]![0]).toBe('custom-claude');
  });

  it("installs the hooks into Claude's settings file, and reports a settings file it must not change", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'volant-claude-'));
    const settingsPath = join(dir, '.claude', 'settings.json');
    const harness = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath, held, stops, signals, markers, reports, runners: { ...runners(), volantFolder: join(dir, '.volant') } as ClaudeRunnerPorts });

    try {
      expect(await harness.installHooks()).toBeNull();
      expect(readFileSync(settingsPath, 'utf8')).toContain(`${join(dir, '.volant', 'hook.mjs').replaceAll('\\', '/')}`);

      writeFileSync(settingsPath, '{ not json');
      expect(await harness.installHooks()).toMatch(/settings/i);
      expect(readFileSync(settingsPath, 'utf8')).toBe('{ not json');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is available when the configured CLI is found, and not when it is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'volant-claude-'));
    const cli = join(dir, 'claude.exe');
    const harness = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(dir, 'settings.json'), held, stops, signals, markers, reports, runners: runners() });

    try {
      writeFileSync(cli, '');
      chmodSync(cli, 0o755);

      expect(await harness.available(settings({ path: cli }))).toBe(true);
      expect(await harness.available(settings({ path: join(dir, 'missing.exe') }))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a new interactive Claude session', () => {
  it('is refused while Install hooks is off, as the harness reads it at each check', () => {
    let hooks = false;
    const harness = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'volant-no-such-dir', 'settings.json'), held, stops, signals, markers, reports, runners: { ...runners(), hooks: () => hooks } as ClaudeRunnerPorts });

    expect(harness.interactiveRefusal()).toContain('Install hooks turned on in Settings › Advanced');
    hooks = true;
    expect(harness.interactiveRefusal()).toBeNull();
  });

  it("has its turns followed by the server only while Install hooks is on, as the harness reads it at each check", () => {
    let hooks = false;
    const harness = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'volant-no-such-dir', 'settings.json'), held, stops, signals, markers, reports, runners: { ...runners(), hooks: () => hooks } as ClaudeRunnerPorts });

    expect(harness.followsTurns()).toBe(false);
    hooks = true;
    expect(harness.followsTurns()).toBe(true);
  });
});

describe('a new Claude session', () => {
  it('is held in Code Mode with its Claude session ID and launch chosen first, and held without Code Mode when sessions.codeMode is off', () => {
    const ids = (() => { let next = 0; return () => `uuid-${++next}`; })();
    const harness = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'volant-no-such-dir', 'settings.json'), held, stops, signals, markers, reports, runners: runners() });
    const codeMode = (on: boolean) => settings({ codeMode: on });

    expect(harness.prepare(codeMode(true), ids, 'terminal')).toEqual({ nativeSessionId: 'uuid-1', launchId: 'uuid-2', harnessRecord: heldRecord(true) });
    expect(claudeLaunch(codeMode(false), ids)).toEqual({ nativeSessionId: 'uuid-3', launchId: 'uuid-4', harnessRecord: heldRecord(false) });
  });
});

describe("a Claude session's operations", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', harness: 'claude', state: 'ended', nativeSessionId: 'native-1', harnessRecord: heldRecord(true), ...patch }) as Session;

  /** Ports of a holder that holds `s1` live, with the sessions this test stores; what the operations here do not use throws. */
  const ports = (sessions: Session[]): HeldResumePorts & { sent: unknown[] } => {
    const sent: unknown[] = [];
    const unused = () => {
      throw new Error('not used here');
    };

    return {
      sent,
      holder: async () => ({ holder: { list: async () => [{ session: 's1', exitedAt: null }] } }) as never,
      session: (id) => sessions.find((one) => one.id === id) ?? null,
      launch: unused,
      lanes: { resumeInFlight: () => false, resume: (_id, work) => work({ current: () => true }) },
      runner: { leftovers: unused, resumeHeld: unused, newLaunchId: unused, stop: unused },
      hooks: () => true,
      guard: () => {},
      readRoster: unused,
      send: (event) => void sent.push(event),
      run: (work) => work(),
      log: () => {},
    };
  };
  const harness = (held: HeldResumePorts) => claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: '', held, stops, signals, markers, reports, runners: runners(held.runner) });

  it("resumes a held session, whose Console shows its own process, checks its reports, and only checks the reports of a session Volant Code did not hold", async () => {
    const held = ports([stored({ state: 'idle' })]);
    const claude = harness(held);
    const ops = claude.session(stored({ state: 'idle' }));

    expect(Object.keys(ops).sort()).toEqual(['authorizeReport', 'resume', 'terminal']);
    expect(ops.terminal?.()).toEqual({ kind: 'session', id: 's1' });
    // The holder runs it, so the resume spawns nothing and tells the flow nothing.
    expect(await ops.resume?.()).toBeNull();
    expect(held.sent).toEqual([]);
    for (const unheld of [stored({ id: 's2', harnessRecord: null }), stored({ harnessRecord: null, state: 'running' })]) {
      expect(Object.keys(claude.session(unheld))).toEqual(['authorizeReport']);
    }

    // A copy that is not the session's own is refused, held or not.
    const readRoster = vi.fn(async () => {});
    const checking = claudeHarness({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: '', held, stops, signals, markers, reports: { ...reports, readRoster }, runners: runners(held.runner) });
    const unheld = checking.session(stored({ harnessRecord: null, nativeSessionId: 'native-1' }));

    expect(unheld.authorizeReport?.({ CLAUDE_CODE_SESSION_ID: 'native-1' })).toBeNull();
    expect(unheld.authorizeReport?.({ CLAUDE_CODE_SESSION_ID: 'old-copy-1' })).toBe('Session old-copy is not the session Volant Code started, so the report was not recorded.');
  });

  it('holds a held session again when a roster read finds it running, and never one that was not held', async () => {
    const ended = stored({ launchId: 'launch-1' });
    const unheld = stored({ id: 's2', harnessRecord: null, launchId: 'launch-2' });
    const held = ports([ended, unheld]);

    expect(await harness(held).reconcile([ended, unheld])).toEqual([]);
    expect(held.sent).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'launch-1' }]);
  });
});

describe('a restart', () => {
  const stored = (id: string, patch: Partial<Session>): Session => ({ id, harness: 'claude', state: 'starting', shortId: null, released: false, releasing: false, ...patch }) as Session;

  it('settles each start a stopped server left through the Code Mode runner, and holds again an ended one a read found running', async () => {
    const held = { reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'held' }))) };
    const revived: string[] = [];
    const starting = stored('s1', { harnessRecord: heldRecord(true) });

    expect(await claudeReconcile([starting, stored('s3', { state: 'ended', harnessRecord: heldRecord(true) })], held, { revive: (id) => void revived.push(id) })).toEqual([{ sessionId: 's1', failed: 'held' }]);
    expect(held.reconcile).toHaveBeenCalledWith([starting]);
    expect(revived).toEqual(['s3']);
  });

  it('asks the runner nothing when no session is starting', async () => {
    const held = { reconcile: vi.fn(async () => []) };

    expect(await claudeReconcile([stored('s1', { state: 'idle', harnessRecord: heldRecord(true) })], held, { revive: () => {} })).toEqual([]);
    expect(held.reconcile).not.toHaveBeenCalled();
  });
});

describe('stop target', () => {
  const session = (patch: Partial<Session>): Session => ({ id: 's1', harness: 'claude', state: 'running', shortId: 'abc12345', released: false, releasing: false, ...patch }) as Session;

  it('stops a held session by its short ID, a starting one included, since the holder ends it once its start returns', () => {
    expect(claudeStopTarget(session({ harnessRecord: heldRecord(true) }))).toEqual({ sessionId: 's1', harness: 'claude', shortId: 'abc12345' });
    expect(claudeStopTarget(session({ harnessRecord: heldRecord(true), state: 'starting', shortId: null }))).toEqual({ sessionId: 's1', harness: 'claude', shortId: null });
  });

  it('gives no target for an ended session, or for any session Volant Code did not hold', () => {
    expect(claudeStopTarget(session({ state: 'ended', harnessRecord: heldRecord(true) }))).toBeNull();
    expect(claudeStopTarget(session({}))).toBeNull();
    expect(claudeStopTarget(session({ released: true, releasing: true }))).toBeNull();
    expect(claudeStopTarget(session({ state: 'starting', shortId: null }))).toBeNull();
  });
});
