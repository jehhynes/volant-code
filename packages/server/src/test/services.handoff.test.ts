import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StartAction } from '@volant/domain/contract/harness';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import { describe, expect, it } from 'vitest';
import { PageScopes } from '../access/pageScopes.js';
import { Handoffs } from '../handoff/handoff.js';
import { handoffRoutes } from '../handoff/handoffRoutes.js';
import { declared } from '../routes/test/declared.js';
import { useServicesHome, home, T0, config, setup, fakeRunner } from './servicesFixtures.js';

useServicesHome();

const CLAUDE_FIXTURES = join(import.meta.dirname, '../../../claude/src/test/fixtures/transcripts');
const CODEX_FIXTURES = join(import.meta.dirname, '../../../codex/src/test/fixtures');

/** A harness's list of shown models, by ID and label. */
const listOf = (harness: string, models: [string, string][]) => ({
  providers: [],
  models: models.map(([id, label]) => ({ harness, id, label, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed' as const, hidden: false, via: 'sign-in' as const, shown: true, rule: 'newest' as const })),
});

/**
 * A Claude work item whose session has started and gone idle, with its transcript where Claude Code keeps it and Codex's model cache in Codex's
 * home, and the handoff routes over the real flow on a page that shows the work item; Codex's starts are kept.
 */
async function handoffWorld() {
  const starts: StartAction[] = [];
  const claudeRunner = fakeRunner();
  const h = setup(config(), () => T0, {
    codeMode: claudeRunner,
    codexAppServer: fakeRunner({
      start: async (action) => {
        starts.push(action);
        return { shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` };
      },
    }),
  });
  const folder = join(home, 'widgets');

  mkdirSync(folder);
  h.services.flow.send({ type: 'adhoc', prompt: 'Add a retry to the upload.', repoRoot: folder, start: true });
  await h.activity.settled();

  const first = h.store.sessions.sessionsFor(1)[0]!;

  h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'idle', detail: null });

  // Claude Code's transcript of the session, in its projects folder under the operator's home; Codex's model cache in its own.
  const projects = join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));

  mkdirSync(projects, { recursive: true });
  copyFileSync(join(CLAUDE_FIXTURES, 'handoff.jsonl'), join(projects, `${first.nativeSessionId}.jsonl`));
  mkdirSync(join(home, '.codex'), { recursive: true });
  copyFileSync(join(CODEX_FIXTURES, 'models-cache.json'), join(home, '.codex', 'models_cache.json'));

  const harnesses = h.services.harnesses;
  const routes = handoffRoutes({
    handoffs: new Handoffs({
      sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId),
      harnesses,
      // Both CLIs as installed, as the harness list finds them on the operator's computer.
      installed: async () => [
        { id: 'claude', kind: harnesses.get('claude')!, configured: '', choices: [], list: listOf('claude', [['claude-opus-5-5', 'Opus 5.5']]), defaults: { harness: 'claude' } },
        {
          id: 'codex',
          kind: harnesses.get('codex')!,
          configured: 'gpt-6-luna',
          choices: [],
          list: listOf('codex', [['gpt-6.1-sol', 'GPT-6.1 Sol'], ['gpt-6-luna', 'GPT-6 Luna'], ['gpt-unknown', 'Unknown']]),
          defaults: { harness: 'codex', model: { id: 'gpt-6-luna' } },
        },
      ],
      // Started as the server starts it, the handoff's model ID pinned.
      start: (workItemId, prompt, harness, model, made, carried, { mode, ...levels }) => h.services.flow.startItemSession(workItemId, prompt, harness, { id: model }, made, carried, mode, levels),
      permissionMode: (_workItemId, harness) => (harness === 'codex' ? 'auto' : null),
      artifactsDir: () => null,
      conversationRevision: (sessionId) => h.store.conversations.conversationRevision(sessionId),
      now: () => T0,
    }),
    operations: h.store.operations,
    actor: () => 'sign-in',
    show: (key, workItemId) => void scopes.select(key, workItemId),
    shown: () => null,
    workItemChanged: () => {},
    now: () => T0,
  });
  const scopes = new PageScopes({ store: { workItem: (id) => h.store.work.workItem(id), ticket: (id) => h.store.work.ticket(id), sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => h.store.work.worktreesFor(ticketId), worktreePick: (workItemId) => h.store.pageState.worktreeView(workItemId).pick }, newKey: () => 'pk' });

  scopes.update(h.services.snapshot());

  const page = scopes.openPage();

  scopes.select(page, 1);

  const answer = async (route: { path: string }, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> => {
    const handler = routes.find((one) => one.route.path === route.path)!;
    // A handoff names the revision of the preview the page showed; one asked for here reads the preview first.
    const shown = route.path === HANDOFF.path && !('revision' in body) ? ((await answer(HANDOFF_PREVIEW, {})).body as { revision?: string }).revision : undefined;

    return handler.answer({ pageKey: page, scopeGen: scopes.scope(page)!.scopeGen, ...body, ...(shown === undefined ? {} : { revision: shown }) }, { key: page, remote: false, scopes }).then((reply) => declared(handler.route, reply));
  };

  return { h, first, folder, starts, claudeRunner, answer };
}

describe('a handoff to another harness', () => {
  it("sizes the conversation against each model of the other installed harness, the configured one first, and chooses the first that fits", async () => {
    const { h, answer } = await handoffWorld();
    const preview = await answer(HANDOFF_PREVIEW, {});

    expect(preview).toMatchObject({ status: 200, body: { messages: 5, chosen: 'codex gpt-6-luna' } });
    expect((preview.body as HandoffPreview).targets.map(({ id, fits, text }) => [id, fits, text.replace(/About [\d,]+ tokens/, 'About N tokens')])).toEqual([
      ['codex gpt-6-luna', true, "About N tokens of messages; fits Codex's 258,400."],
      ['codex gpt-6.1-sol', true, "About N tokens of messages; fits Codex's 475,000."],
      ['codex gpt-unknown', false, 'About N tokens of messages; Volant Code does not know how much Unknown takes.'],
    ]);
    await h.activity.settled();
  });

  it('writes the conversation to the artifact folder, ends the idle session as Stop does, then starts Codex with a first message that reads the file, and records it', async () => {
    const { h, first, folder, starts, claudeRunner, answer } = await handoffWorld();
    const revision = ((await answer(HANDOFF_PREVIEW, {})).body as HandoffPreview).revision;
    const reply = await answer(HANDOFF, { opId: 'c1', harness: 'codex', model: 'gpt-6-luna', note: 'Finish the tests.', effort: 'high', revision });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });

    const [old, started] = h.store.sessions.sessionsFor(1);

    expect(claudeRunner.stops).toEqual([first.id]);
    expect(old).toMatchObject({ id: first.id, state: 'ended', outcome: 'stopped' });
    expect(started).toMatchObject({ harness: 'codex', kind: 'task' });
    expect((reply.body as { sessionId: string }).sessionId).toBe(started!.id);

    // The file is in the session's handoff folder, with no artifact folder set, and the new session's first message names it.
    const artifacts = join(folder, '.wip', 'handoffs', 'w1');
    const [file] = readdirSync(artifacts).filter((name) => !name.startsWith('.'));
    const path = join(artifacts, file!);
    const text = readFileSync(path, 'utf8');

    // With no permission mode named, the one Settings gives Codex.
    expect(starts).toEqual([expect.objectContaining({ sessionId: started!.id, model: 'gpt-6-luna', effort: 'high', cwd: folder, permissionMode: 'auto' })]);
    expect(starts[0]!.prompt).toContain(`First read ${path}:`);
    expect(starts[0]!.prompt.endsWith('\n\nFinish the tests.')).toBe(true);
    expect(text).toContain('## Claude session, started 2026-10-03 12:00 UTC\n\n### User\n\nAdd a retry to the upload.\n\n### Assistant\n\nI will look at the upload code first.');
    expect(text).toContain('### Tool calls\n\n- Read: D:\\git\\widgets\\upload.ts\n- Bash: npm test -- upload (failed: Exit code 1 FAIL upload.test.ts 2 tests failed)');
    expect(text).not.toContain('export async function upload');

    const events = h.store.ticketHistory(1)!.events.filter((event) => event.type !== 'wake').map((event) => `${event.type}: ${event.fact?.type ?? '-'}`);

    expect(events.slice(-4)).toEqual(['item-session: item-session-stopping', 'stop-succeeded: stopped', 'item-session: continued', 'session-started: session-started']);
    expect(h.store.ticketHistory(1)!.events.find((event) => event.fact?.type === 'continued')?.fact).toEqual({ type: 'continued', harness: 'Codex', model: 'gpt-6-luna', messages: 5, tokens: Math.ceil(text.length / 4) });

    // A repeat of the same continue answers the first session and starts none.
    expect(await answer(HANDOFF, { opId: 'c1', harness: 'codex', model: 'gpt-6-luna', note: 'Finish the tests.', effort: 'high', revision })).toEqual(reply);
    expect(starts).toHaveLength(1);
    await h.activity.settled();
  });

  it('starts the new session in the permission mode the handoff names, and refuses one the harness does not list before it stops anything', async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    // The preview says which mode a handoff that names none starts in, by harness.
    expect((await answer(HANDOFF_PREVIEW, {})).body).toMatchObject({ permissionModes: { codex: 'auto' } });
    expect(await answer(HANDOFF, { opId: 'p0', harness: 'codex', model: 'gpt-6-luna', permissionMode: 'dontAsk' })).toEqual({ status: 409, body: { error: 'This harness does not offer permission mode dontAsk.' } });
    expect(claudeRunner.stops).toEqual([]);
    expect(h.store.sessions.sessionsFor(1).map((one) => [one.id, one.state])).toEqual([[first.id, 'idle']]);

    // Claude's Accept edits carries to Codex under the same ID.
    expect(await answer(HANDOFF, { opId: 'p1', harness: 'codex', model: 'gpt-6-luna', permissionMode: 'acceptEdits' })).toMatchObject({ status: 200 });
    expect(starts).toEqual([expect.objectContaining({ model: 'gpt-6-luna', permissionMode: 'acceptEdits' })]);
    await h.activity.settled();
  });

  it('continues a work item that awaits approval, whose new session holds the approval until it reports or its turn ends', async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'running', detail: null });
    h.services.flow.send({ type: 'report', sessionId: first.id, report: { kind: 'approval', prompt: '/publish', summary: 'Post the fix', report: null } });
    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'idle', detail: null });
    expect(h.store.work.workItem(1)!.status).toBe('awaiting-approval');

    const reply = await answer(HANDOFF, { opId: 'a1', harness: 'codex', model: 'gpt-6-luna', note: null });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(claudeRunner.stops).toEqual([first.id]);

    const started = h.store.sessions.sessionsFor(1).at(-1)!;

    expect(starts).toEqual([expect.objectContaining({ sessionId: started.id })]);
    expect(started.reports).toContain('approval');
    expect(h.store.work.workItem(1)!.status).toBe('running');
    expect(h.store.work.approval(1)).toMatchObject({ state: 'pending', prompt: '/publish', summary: 'Post the fix', approved: false });

    // The new session's turn ends without a report, so the work item awaits the same approval again.
    h.services.flow.send({ type: 'state-observed', sessionId: started.id, state: 'running', detail: null });
    h.services.flow.send({ type: 'state-observed', sessionId: started.id, state: 'idle', detail: null });
    expect(h.store.work.workItem(1)!.status).toBe('awaiting-approval');
    expect(h.store.work.approval(1)).toMatchObject({ prompt: '/publish', summary: 'Post the fix' });
    await h.activity.settled();
  });

  it('continues a work item whose session was stopped, starting the new session without stopping an ended one', async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    expect(h.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.sessionsFor(1)[0]).toMatchObject({ state: 'ended', outcome: 'stopped' });
    expect(claudeRunner.stops).toEqual([first.id]);

    const reply = await answer(HANDOFF, { opId: 's1', harness: 'codex', model: 'gpt-6-luna', note: null });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(claudeRunner.stops).toEqual([first.id]);
    expect(starts).toHaveLength(1);
    expect(h.store.work.workItem(1)!.status).toBe('running');
    await h.activity.settled();
  });

  it("returns a work item to the approval it awaited when the new session's start fails", async () => {
    const { h, first, answer } = await handoffWorld();

    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'running', detail: null });
    h.services.flow.send({ type: 'report', sessionId: first.id, report: { kind: 'approval', prompt: '/publish', summary: 'Post the fix', report: null } });
    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'idle', detail: null });
    expect(await answer(HANDOFF, { opId: 'a2', harness: 'codex', model: 'gpt-6-luna', note: null })).toMatchObject({ status: 200 });

    const started = h.store.sessions.sessionsFor(1).at(-1)!;

    h.services.flow.send({ type: 'session-start-failed', sessionId: started.id, message: 'codex exited with code 1' });
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'awaiting-approval', error: 'codex exited with code 1' });
    expect(h.store.work.approval(1)).toMatchObject({ prompt: '/publish', summary: 'Post the fix' });
    await h.activity.settled();
  });

  it("continues a work item whose session failed, ending it first", async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'failed', detail: 'API Error: 500' });

    const reply = await answer(HANDOFF, { opId: 'f1', harness: 'codex', model: 'gpt-6-luna', note: null });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(claudeRunner.stops).toEqual([first.id]);
    expect(starts).toHaveLength(1);
    expect(h.store.work.workItem(1)!.status).toBe('running');
    await h.activity.settled();
  });

  it('counts the note in the part the new session reads first', async () => {
    const { h, answer } = await handoffWorld();
    const read = async (body: Record<string, unknown>) => ((await answer(HANDOFF_PREVIEW, body)).body as HandoffPreview).targets[0]!.readTokens!;
    const without = await read({});

    // 400 characters are about 100 tokens.
    expect(await read({ note: 'x'.repeat(400) })).toBe(without + 100);
    expect(await read({ note: '   ' })).toBe(without);
    await h.activity.settled();
  });

  it("refuses a model whose size it does not know, one not offered and the session's own harness, stopping and writing nothing", async () => {
    const { h, first, folder, claudeRunner, answer } = await handoffWorld();

    expect(await answer(HANDOFF, { opId: 'u', harness: 'codex', model: 'gpt-unknown' })).toEqual({ status: 409, body: { error: expect.stringContaining('Volant Code does not know how much Unknown takes.') } });
    expect(await answer(HANDOFF, { opId: 'o', harness: 'codex', model: 'gpt-other' })).toEqual({ status: 409, body: { error: 'Choose a model and harness this work item may continue on.' } });
    expect(await answer(HANDOFF, { opId: 'c', harness: 'claude', model: 'opus' })).toEqual({ status: 409, body: { error: 'Choose a model and harness this work item may continue on.' } });
    expect(claudeRunner.stops).toEqual([]);
    expect(h.store.sessions.sessionsFor(1).map((one) => [one.id, one.state])).toEqual([[first.id, 'idle']]);
    expect(existsSync(join(folder, '.wip'))).toBe(false);
    await h.activity.settled();
  });
});
