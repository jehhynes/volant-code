import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CarriedEntry } from '@volant/domain/conversation/handoff';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { registry } from '@volant/shared/registry';
import type { HarnessModel, HarnessModels } from '@volant/shared/models';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import type { Config } from '../../settings/config.js';
import { installedHarnesses } from '../../new-session/harnessList.js';
import { CHANGED, Handoffs, UNSHOWN } from '../handoff.js';
import { TURN_LOCK } from '@volant/domain/harnesses/models';
import { backgroundDetail } from '@volant/domain/list/group';

const T0 = Date.UTC(2026, 11, 11, 10, 0);
const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const session = (id: string, harness: string, nativeSessionId: string | null, startedAt = T0): Session =>
  ({ id, workItemId: 4, kind: 'task', harness, nativeSessionId, shortId: null, cwd: 'D:/git/widgets', state: 'idle', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] }) as Session;

/** A harness whose exporter reads `read` by native ID and whose every model takes `window`. */
const harness = (label: string, read: Record<string, CarriedEntry[] | { error: string }>, window: number | null): HarnessKind =>
  ({ label, exportConversation: async (one: Session) => read[one.nativeSessionId ?? ''] ?? [], contextWindow: async () => window }) as unknown as HarnessKind;

/** A harness's list of one shown model, `id`. */
const listOf = (id: string) => ({ providers: [], models: [{ harness: id, id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed' as const, hidden: false, via: 'sign-in' as const, shown: true, rule: 'newest' as const }] });

/** Handoffs over `sessions` of Acme and Beta, Beta's one model taking `window`; `extra` replaces deps. */
function handoffs(sessions: Session[], read: Record<string, CarriedEntry[] | { error: string }>, window: number | null = 1_000, extra: Partial<ConstructorParameters<typeof Handoffs>[0]> = {}) {
  const kinds = new Map([
    ['acme', harness('Acme', read, 1_000)],
    ['beta', harness('Beta', read, window)],
  ]);

  return new Handoffs({
    sessionsFor: () => sessions,
    harnesses: { get: (id) => kinds.get(id) },
    installed: async () => [...kinds].map(([id, kind]) => ({ id, kind, configured: '', choices: [], list: listOf(`${id}-1`), defaults: { harness: id } })),
    start: async () => ({ refused: 'not started in this test' }),
    permissionMode: () => null,
    artifactsDir: () => null,
    conversationRevision: () => '0',
    now: () => T0,
    ...extra,
  });
}

/** The revision a handoff's preview shows, which a handoff names. */
const shown = async (subject: Handoffs): Promise<string | undefined> => {
  const preview = await subject.preview(4);

  return 'revision' in preview ? preview.revision : undefined;
};

describe('Handoffs', () => {
  it('carries an earlier session it cannot read with why, and refuses when the latest that started cannot be read', async () => {
    const sessions = [session('s1', 'beta', 'b1'), session('s2', 'acme', 'a1'), session('s3', 'acme', null)];
    const said = [{ role: 'user' as const, text: 'Hi' }];

    expect(await handoffs(sessions, { b1: { error: 'gone' }, a1: said }).preview(4)).toMatchObject({ messages: 1, targets: [{ id: 'beta beta-1' }] });
    expect(await handoffs(sessions, { b1: said, a1: { error: 'Claude Code has no transcript.' } }).preview(4)).toEqual({ refused: 'The messages of the Acme session could not be read: Claude Code has no transcript.' });
    expect(await handoffs([session('s3', 'acme', null)], {}).preview(4)).toEqual({ refused: 'The work item has no session to continue from.' });
  });

  it('chooses no target that does not fit, and refuses to continue on it', async () => {
    const big = [{ role: 'assistant' as const, text: 'x'.repeat(4_000) }];
    const tight = handoffs([session('s1', 'acme', 'a1')], { a1: big }, 1_000);

    expect(await tight.preview(4)).toMatchObject({ tokens: expect.any(Number), targets: [{ id: 'beta beta-1', fits: false }], chosen: 'beta beta-1' });
    expect(await shown(tight).then((revision) => tight.continue(4, 'beta', 'beta-1', null, () => {}, {}, revision))).toEqual({ refused: expect.stringMatching(/^About [\d,]+ tokens of messages; Beta's 1,000 takes at most 700, keeping 30%/) });
  });

  it("continues a conversation longer than the target's window, reading first what the window takes, and tells the new session to read through that part", async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'volant-handoff-'));
    const prompts: string[] = [];
    // 40 messages of about 4,000 tokens each, against Beta's window of 60,000, which takes 42,000 with the margin.
    const long = Array.from({ length: 40 }, (_, i): CarriedEntry => ({ role: i % 2 === 0 ? 'user' : 'assistant', text: `Message ${i}. ${'x'.repeat(16_000)}` }));
    const start = async (_workItemId: number, prompt: string) => (prompts.push(prompt), { sessionId: 'n1' });

    cleanup.push(cwd);

    const narrow = handoffs([{ ...session('s1', 'acme', 'a1'), cwd }], { a1: long }, 60_000, { start });
    const preview = await narrow.preview(4);

    expect(preview).toMatchObject({ targets: [{ fits: true, text: expect.stringMatching(/^About [\d,]+ tokens of messages; the new session reads about 4\d,\d00 first, the user's messages ahead/) }], chosen: 'beta beta-1' });
    expect((preview as { tokens: number }).tokens).toBeGreaterThan(160_000);
    expect(await shown(narrow).then((revision) => narrow.continue(4, 'beta', 'beta-1', null, () => {}, {}, revision))).toEqual({ sessionId: 'n1' });

    const [, path, through] = /First read (.+?\.md) through line (\d+):/.exec(prompts[0]!)!;
    const lines = readFileSync(path!, 'utf8').split('\n');

    expect(lines.slice(Number(through), Number(through) + 2)).toEqual(['', '## Left out above']);
    expect(Math.ceil(lines.slice(0, Number(through)).join('\n').length / 4)).toBeLessThanOrEqual(42_000);
  });

  it('writes each handoff in the same minute to its own file, in a folder that ignores itself in git, and refuses when a session started or a copy was made while it read them', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'volant-handoff-'));
    const prompts: string[] = [];
    const sessions = [{ ...session('s1', 'acme', 'a1'), cwd }];
    const said = { a1: [{ role: 'user' as const, text: 'Hi' }] };
    const start = async (_workItemId: number, prompt: string) => (prompts.push(prompt), { sessionId: `n${prompts.length}` });

    cleanup.push(cwd);

    const twice = handoffs(sessions, said, 1_000, { start });

    expect(await shown(twice).then((revision) => twice.continue(4, 'beta', 'beta-1', null, () => {}, {}, revision))).toEqual({ sessionId: 'n1' });
    expect(await shown(twice).then((revision) => twice.continue(4, 'beta', 'beta-1', null, () => {}, {}, revision))).toEqual({ sessionId: 'n2' });

    // With no artifact folder set, a folder of the session's own, whose .gitignore ignores it.
    const folder = join(cwd, '.wip', 'handoffs', 'w4');

    expect(readdirSync(folder).sort()).toEqual(['.gitignore', 'handoff-2026-12-11-1000-2.md', 'handoff-2026-12-11-1000.md']);
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toBe('*\n');
    // With one set, the work item's artifact folder.
    const kept = handoffs(sessions, said, 1_000, { start, artifactsDir: (at, id) => join(at, 'notes', `w${id}`) });

    expect(await shown(kept).then((revision) => kept.continue(4, 'beta', 'beta-1', null, () => {}, {}, revision))).toEqual({ sessionId: 'n3' });
    expect(readdirSync(join(cwd, 'notes', 'w4')).filter((name) => name.startsWith('handoff-'))).toHaveLength(1);
    expect(prompts.map((prompt) => /First read (.+?\.md):/.exec(prompt)![1])).toEqual([join(folder, 'handoff-2026-12-11-1000.md'), join(folder, 'handoff-2026-12-11-1000-2.md'), join(cwd, 'notes', 'w4', 'handoff-2026-12-11-1000.md')]);
    expect(readFileSync(join(folder, 'handoff-2026-12-11-1000.md'), 'utf8')).toContain('Hi');

    // Another page starts a session while the transcript is read: nothing is stopped or started.
    const growing = [...sessions];
    const changing = new Handoffs({
      sessionsFor: () => [...growing],
      harnesses: { get: () => ({ label: 'Acme', exportConversation: async () => (growing.push({ ...session('s2', 'acme', 'a2'), cwd }), said.a1), contextWindow: async () => 1_000 }) as unknown as HarnessKind },
      installed: async () => [{ id: 'beta', kind: { label: 'Beta', contextWindow: async () => 1_000 } as unknown as HarnessKind, configured: '', choices: [], list: listOf('beta-1'), defaults: { harness: 'beta' } }],
      start,
      permissionMode: () => null,
      artifactsDir: () => null,
      conversationRevision: () => '0',
      now: () => T0,
    });

    expect(await shown(changing).then((revision) => changing.continue(4, 'beta', 'beta-1', null, () => {}, {}, revision))).toEqual({ refused: CHANGED });
    expect(prompts).toHaveLength(3);
  });

  it('refuses a handoff whose work item changed since its preview, or with a turn running, and names the sessions it stops', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'volant-handoff-'));
    const sessions = [{ ...session('s1', 'acme', 'a1'), cwd }];
    const revisions: Record<string, number> = { s1: 0 };
    const started: string[] = [];
    const subject = handoffs(sessions, { a1: [{ role: 'user', text: 'Hi' }] }, 1_000, {
      conversationRevision: (id) => String(revisions[id] ?? 0),
      start: async (_id, _prompt, harness) => (started.push(harness), { sessionId: 'n1' }),
    });
    const preview = (await subject.preview(4)) as HandoffPreview;

    cleanup.push(cwd);
    expect(preview.stops).toEqual([{ sessionId: 's1', name: expect.any(String), background: null }]);

    // A message stored since the preview: the page shows the handoff again.
    revisions['s1'] = 1;
    expect(await subject.continue(4, 'beta', 'beta-1', null, () => {}, {}, preview.revision)).toEqual({ refused: CHANGED });

    const fresh = (await subject.preview(4)) as HandoffPreview;

    // A turn that started, or a session whose turn runs, is not stopped by a handoff.
    sessions[0] = { ...sessions[0]!, state: 'running' };
    expect(await subject.continue(4, 'beta', 'beta-1', null, () => {}, {}, (await subject.preview(4) as HandoffPreview).revision)).toEqual({ refused: TURN_LOCK });
    expect(await subject.continue(4, 'beta', 'beta-1', null, () => {}, {}, fresh.revision)).toEqual({ refused: CHANGED });
    // A handoff sent before its preview answered names no revision, and stops nothing.
    expect(await subject.continue(4, 'beta', 'beta-1', null, () => {})).toEqual({ refused: UNSHOWN });
    // One whose background work alone runs may stop, as disclosed.
    sessions[0] = { ...sessions[0]!, state: 'running', stateDetail: backgroundDetail({ agents: 0, shells: 1, other: 0 }) };

    const background = (await subject.preview(4)) as HandoffPreview;

    expect(background.stops).toEqual([{ sessionId: 's1', name: expect.any(String), background: { agents: 0, shells: 1, other: 0 } }]);
    expect(await subject.continue(4, 'beta', 'beta-1', null, () => {}, {}, background.revision)).toEqual({ sessionId: 'n1' });
    expect(started).toEqual(['beta']);
  });

  // Lists as each harness's module reads them: Claude's has an alias per family it aliases, Antigravity's logical IDs take efforts.
  it('offers and continues on the models the chip lists, by the same IDs, from Antigravity and Codex to Claude and from Claude to Codex', async () => {
    const model = (harness: string, id: string, fields: Partial<HarnessModel> = {}): HarnessModel => ({ harness, id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', ...fields });
    const lists: Record<string, HarnessModels> = {
      claude: {
        from: 'catalog',
        at: T0,
        providers: [],
        models: [
          model('claude', 'opus', { alias: true, family: 'opus' }),
          model('claude', 'claude-opus-5-5', { family: 'opus', efforts: ['low', 'high'] }),
          model('claude', 'claude-opus-5-1', { family: 'opus' }),
          model('claude', 'sonnet', { alias: true, family: 'sonnet' }),
          model('claude', 'claude-sonnet-5-5', { family: 'sonnet' }),
          model('claude', 'claude-mythos-1', { family: 'mythos' }),
        ],
      },
      codex: { from: 'listed', at: T0, providers: [], models: [model('codex', 'gpt-6.2-sol', { family: 'gpt-sol' }), model('codex', 'gpt-6.1-sol', { family: 'gpt-sol' })] },
      antigravity: { from: 'listed', at: T0, providers: [], models: [model('antigravity', 'gemini-4-hydrogen', { family: 'gemini-hydrogen', efforts: ['low', 'medium'] })] },
    };
    const said = { n: [{ role: 'user' as const, text: 'Hi' }] };
    const kinds = registry<HarnessKind>();

    for (const id of Object.keys(lists)) {
      kinds.add(id, { label: id, settings: { launch: { model: 'model' } }, ownsModel: () => false, exportConversation: async () => said.n, contextWindow: async () => 200_000 } as unknown as HarnessKind);
    }

    const config = { settings: { triage: { model: '' }, models: { default: { harness: 'claude' } }, harnesses: { claude: { model: { follow: 'opus' } } } }, playbooks: new Map() } as unknown as Config;
    const installed = () => installedHarnesses(kinds, () => config, () => true, (id) => lists[id] ?? null);
    const started: string[] = [];
    const cwd = mkdtempSync(join(tmpdir(), 'volant-handoff-'));

    cleanup.push(cwd);

    const from = (harness: string) =>
      new Handoffs({ sessionsFor: () => [{ ...session('s1', harness, 'n'), cwd }], harnesses: kinds, installed, start: async (_id, _prompt, to, model) => (started.push(`${to} ${model}`), { sessionId: 'n1' }), permissionMode: () => null, artifactsDir: () => null, conversationRevision: () => '0', now: () => T0 });
    const offered = async (harness: string) => ((await from(harness).preview(4)) as HandoffPreview).targets.map((one) => one.id);
    // The chip's rows: each harness's shown models, never an alias.
    const claude = ['claude claude-opus-5-5', 'claude claude-sonnet-5-5', 'claude claude-mythos-1'];

    expect(await offered('antigravity')).toEqual([...claude, 'codex gpt-6.2-sol']);
    expect(await offered('codex')).toEqual([...claude, 'antigravity gemini-4-hydrogen']);
    expect(await offered('claude')).toEqual(['codex gpt-6.2-sol', 'antigravity gemini-4-hydrogen']);
    expect(await shown(from('antigravity')).then((revision) => from('antigravity').continue(4, 'claude', 'claude-opus-5-5', null, () => {}, {}, revision))).toEqual({ sessionId: 'n1' });
    expect(await shown(from('codex')).then((revision) => from('codex').continue(4, 'claude', 'claude-sonnet-5-5', null, () => {}, {}, revision))).toEqual({ sessionId: 'n1' });
    expect(await shown(from('claude')).then((revision) => from('claude').continue(4, 'codex', 'gpt-6.2-sol', null, () => {}, {}, revision))).toEqual({ sessionId: 'n1' });
    expect(started).toEqual(['claude claude-opus-5-5', 'claude claude-sonnet-5-5', 'codex gpt-6.2-sol']);
  });
});
