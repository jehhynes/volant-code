import { t as text } from '@volant/shared/language/serverTexts';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationAdapter, PermissionRequests, Reservation } from '@volant/domain/contract/conversation';
import type { HarnessSessionView } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { HarnessModels } from '@volant/shared/models';
import { PERMISSION_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { PermissionAnswer } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../../access/pageScopes.js';
import { PermissionAnswers } from '../permissions.js';
import { settled, setupSend, useTempDir } from './conversationFixtures.js';
import { permissionAnswerVia, scopedBy, sendVia } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { OUTCOME_UNKNOWN } from '../../routes/repeats.js';
import { OPERATION_REUSED } from '../../routes/operations.js';
import type { PageScope } from '../../access/pageScopes.js';
import { busyWith } from '../../test/helpers.js';
import { APPROVED_PROMPT } from '@volant/domain/transitions/approval';

const session = { id: 's1', workItemId: 1, launchId: 'L', state: 'waiting' } as Session;
const scope = { key: 'page-1', sessionId: 's1', workItemId: 1, recheck: () => null, follow: () => scope } as unknown as SessionScope;
const input = (patch: Partial<PermissionAnswer> = {}): PermissionAnswer => ({ scopeGen: 1, opId: 'op-1', sessionId: 's1', launch: 'L', requestId: 'r1', decision: 'd', ...patch });

/** The answers over a synthetic harness that gives its answers by protocol; the test can make the page move away. */
function setup() {
  let moved = false;
  const answer = vi.fn<PermissionRequests['answer']>(async () => {});
  const permissions: PermissionRequests = { open: () => [], blocker: () => null, answer };
  const released = vi.fn();
  const scoped = { ...scope, recheck: () => (moved ? { status: 409 as const, body: { error: 'moved' } } : null) } as unknown as SessionScope;
  const answers = new PermissionAnswers({
    session: (id) => (id === 's1' ? session : null),
    adapter: () => ({ permissions }) as unknown as ConversationAdapter,
    input: { reserve: async (): Promise<Reservation> => ({ current: () => true, release: released }) },
    device: (key) => (key === 'page-1' ? 'Phone' : 'this computer'),
    changed: vi.fn(),
    log: () => {},
  });

  return { answers, answer, released, scope: scoped, move: () => (moved = true) };
}

const ok = { status: 200, body: { answered: true } };
/** Pages that show session s1 of work item 1, as the router's scope check sees them. */
const pageScopes = { isPage: (key: string) => key.startsWith('page-'), scope: (key: string) => ({ kind: 'page', key, folder: null, title: '', scopeGen: 1, workItemId: 1, cwd: null, sessionId: 's1' }) as unknown as PageScope };
const stalled = { status: 409, body: { error: "Volant Code's answer stopped partway. Finish the answer in the Console." } };

describe('PermissionAnswers', () => {
  it("hands the harness the answer with the device that sent it and the words as typed, under the session's lane", async () => {
    const t = setup();

    expect(await t.answers.answer(t.scope, input({ reason: 'Use pnpm.\nIt is faster.' }))).toEqual(ok);
    expect(t.answer).toHaveBeenCalledWith(session, 'r1', { decision: 'd', reason: 'Use pnpm.\nIt is faster.' }, 'Phone', expect.anything());
    expect(t.released).toHaveBeenCalledTimes(1);
    expect(PERMISSION_ANSWER.response.parse(ok.body)).toEqual({ value: ok.body });
  });

  it('answers a repeated opId with the first answer, also after a reconnect or a restart, and never asks the harness twice', async () => {
    const store = migrated.open();
    const ports = { operations: store.operations, actor: (key: string) => (key.startsWith('page-') ? 'phone' : null), now: () => 1 };
    const t = setup();
    const answers = scopedBy({ answer: t.answers.answer.bind(t.answers) }, pageScopes);
    const body = { pageKey: 'page-1', ...input() };
    const [first, again] = [permissionAnswerVia(answers, ports, body), permissionAnswerVia(answers, ports, body)];

    expect(await again).toEqual(await first);
    expect(await first).toEqual(ok);
    // The same sign-in on a page opened again after a lost answer gets that answer.
    expect(await permissionAnswerVia(answers, ports, { ...body, pageKey: 'page-2' })).toEqual(ok);
    // After a restart, from the stored claim.
    expect(await permissionAnswerVia(scopedBy({ answer: t.answers.answer.bind(t.answers) }, pageScopes), ports, body)).toEqual(ok);
    expect(t.answer).toHaveBeenCalledTimes(1);
    // The same opId with another answer is refused, not answered with the first.
    expect(await permissionAnswerVia(answers, ports, { ...body, decision: 'other' })).toEqual({ status: 409, body: { error: OPERATION_REUSED } });
    store.close();
  });

  it('refuses a repeat of an answer a restart left unsettled, since it may have been written', async () => {
    const store = migrated.open();
    const ports = { operations: store.operations, actor: () => 'phone', now: () => 1 };
    const body = { pageKey: 'page-1', ...input() };
    const hanging = scopedBy({ answer: () => new Promise<never>(() => {}) }, pageScopes);
    const restarted = scopedBy({ answer: vi.fn() }, pageScopes);

    void permissionAnswerVia(hanging, ports, body);
    await new Promise((resolve) => setTimeout(resolve));
    expect(await permissionAnswerVia(restarted, ports, body)).toEqual({ status: 409, body: { error: OUTCOME_UNKNOWN } });
    expect(restarted.answer).not.toHaveBeenCalled();
    store.close();
  });

  it("refuses an answer for another launch or an ended session, and passes on the harness's refusal", async () => {
    const t = setup();

    expect(await t.answers.answer(t.scope, input({ opId: 'op-2', launch: 'old' }))).toMatchObject({ status: 409 });
    t.answer.mockRejectedValueOnce(new Error('This prompt is already answered.'));
    expect(await t.answers.answer(t.scope, input({ opId: 'op-3' }))).toEqual({ status: 409, body: { error: 'This prompt is already answered.' } });
  });

  it("gives the harness a check that refuses once the page shows another conversation", async () => {
    const t = setup();

    t.answer.mockImplementationOnce(async (_session, _id, _answer, _from, guard) => {
      expect(guard.check()).toBeNull();
      t.move();
      throw new Error(guard.check() ?? 'unchecked');
    });
    expect(await t.answers.answer(t.scope, input())).toEqual({ status: 409, body: { error: 'The page now shows another conversation.' } });
  });
});

describe('session permission modes', () => {
  useTempDir();

  /** Sends `choice` with a message from the page on work item 2, as Send does, over an adapter that delivers every message. */
  const sendChoice = (t: ReturnType<typeof setupSend>, key: string, opId: string, choice: object, patch: Record<string, unknown> = {}) => sendVia(t.service, t.body(key, { opId, choice, ...patch }));

  it('restarts a terminal session for a permission mode before its message, with the consent passed, and never switches it in place', async () => {
    const restart = vi.fn(async () => ({ error: 'The replacement process refused the mode.' }));
    const t = setupSend(undefined, { permissionModes: () => ['auto', 'bypassPermissions'], restart });
    const session = t.store.sessions.session('s2')!;
    const adapter = t.service.adapter(session)!;
    const liveSwitch = vi.fn(async () => {});
    adapter.permissionsConfig = { switch: liveSwitch };
    t.store.sessions.updateSession(session.id, { permissionMode: 'auto', state: 'idle' });
    const { key, frames } = t.open(2);

    // A refused restart gives the message back with why.
    expect((await sendChoice(t, key, 'a', { permissionMode: 'bypassPermissions' }, { endsBackgroundWork: true })).status).toBe(200);
    await settled(() => expect(JSON.stringify(frames)).toContain('The replacement process refused the mode.'));
    expect(restart).toHaveBeenCalledWith(session.id, 'launch-1', null, 'bypassPermissions', { endsBackgroundWork: true }, expect.any(Function));
    expect(liveSwitch).not.toHaveBeenCalled();
    expect(t.store.sessions.session(session.id)?.permissionMode).toBe('auto');
    // Not while a turn runs, nor for a mode the session does not offer.
    t.store.sessions.updateSession(session.id, { state: 'running' });
    expect((await sendChoice(t, key, 'b', { permissionMode: 'bypassPermissions' })).body).toEqual({ error: text('harness.turnLock.note') });
    t.store.sessions.updateSession(session.id, { state: 'idle' });
    expect((await sendChoice(t, key, 'c', { permissionMode: 'plan' })).body).toEqual({ error: 'This session does not offer that permission mode.' });
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('keeps a native mode change for resume without adopting a custom mode', async () => {
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    let mode = 'acceptEdits';
    adapter.permissionsConfig = { current: (session) => session.id === 's2' ? mode : null, switch: vi.fn() };
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits' });
    await t.service.poll();
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('acceptEdits');
    mode = 'Custom';
    await t.service.poll();
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('acceptEdits');
  });

  it("switches the mode in place before the message it goes with, records it only once acknowledged, and gives the message back when the switch fails", async () => {
    const switched = vi.fn(async () => {});
    const typed: string[] = [];
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'auto', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      harnessView: (): HarnessSessionView => ({ displayId: null, messageResumes: false, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'only', mode: 'structured' }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    adapter.permissionsConfig = { switch: switched };
    adapter.send = (session, message, _text, done) => {
      typed.push(`${message.text} in ${session.permissionMode ?? ''}`);
      done({ delivery: 'sent' });
    };
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits', state: 'idle' });
    t.store.sessions.updateSession('s3', { permissionMode: 'acceptEdits' });
    const { key, frames } = t.open(2);

    expect((await sendChoice(t, key, 'old', { permissionMode: 'bypassPermissions' }, { launch: 'old-launch' })).status).toBe(409);
    expect(switched).not.toHaveBeenCalled();
    expect((await sendChoice(t, key, 'one', { permissionMode: 'bypassPermissions' })).status).toBe(200);
    await settled(() => expect(typed).toEqual(['Fix the build in bypassPermissions']));
    expect(t.store.sessions.session('s3')?.permissionMode).toBe('acceptEdits');

    switched.mockRejectedValueOnce(new Error('Harness refused'));
    expect((await sendChoice(t, key, 'two', { permissionMode: 'auto' })).status).toBe(200);
    await settled(() => expect(frames.some((frame) => frame.type === 'message' && (frame['message'] as { error?: string }).error === 'Harness refused')).toBe(true));
    expect(typed).toHaveLength(1);
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('bypassPermissions');

    const answer = vi.fn();
    adapter.permissions = {
      open: () => [{ id: 'prompt', tool: 'Bash', summary: 'List files', detail: null, asker: { kind: 'main' }, why: null, since: 1, expires: null, decisions: [], more: false, notNow: null }],
      blocker: () => ({ requestId: 'prompt' }),
      answer,
    };
    t.service.sessionsChanged();
    expect((await sendChoice(t, key, 'three', { permissionMode: 'auto' })).body).toEqual({ error: 'Answer the permission prompt first.' });
    expect(switched).toHaveBeenCalledTimes(2);
    expect(answer).not.toHaveBeenCalled();
  });

  it('restarts a structured session only for a mode its harness takes by restarting, and switches the others in place with the message', async () => {
    const restart = vi.fn(async () => null);
    const switched = vi.fn(async () => {});
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'auto', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      restart,
      harnessView: (): HarnessSessionView => ({ displayId: null, messageResumes: false, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'switch', mode: 'structured', switchRefusal: null }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    adapter.permissionsConfig = { switch: switched, restarts: (_session, mode) => mode === 'bypassPermissions' };
    adapter.send = (_session, _message, _text, done) => done({ delivery: 'sent' });
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits', state: 'idle' });
    const { key, frames } = t.open(2);

    t.service.sessionsChanged();
    expect(JSON.stringify(frames)).toContain('"restart":false,"restarts":["bypassPermissions"]');
    expect((await sendChoice(t, key, 'restart', { permissionMode: 'bypassPermissions' })).status).toBe(200);
    await settled(() => expect(restart).toHaveBeenCalledWith('s2', 'launch-1', null, 'bypassPermissions', { endsBackgroundWork: false }, expect.any(Function)));
    expect((await sendChoice(t, key, 'live', { permissionMode: 'auto' })).status).toBe(200);
    await settled(() => expect(t.store.sessions.session('s2')?.permissionMode).toBe('auto'));
    expect(switched).toHaveBeenCalledTimes(1);
  });

  it('refuses the choice and gives the message back when a turn starts while it is applied, and keeps a part applied before a later part failed', async () => {
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      models: () => ({ label: 'Claude', list: { providers: [], models: [{ harness: 'claude', id: 'm-1', label: 'M-1', coding: null, efforts: ['low', 'high'], speeds: [], isDefault: true, from: 'catalog', hidden: false, via: 'sign-in' }] } as unknown as HarnessModels }),
      harnessView: (): HarnessSessionView => ({ displayId: null, messageResumes: false, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'only', mode: 'structured' }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    const typed: string[] = [];
    let effort = 'low';
    const modelSwitch = vi.fn(async (_session: Session, to: { effort?: string | null }) => {
      if (to.effort === 'high' && modelSwitch.mock.calls.length === 1) throw new Error('Claude did not take high effort.');
      effort = to.effort ?? effort;
    });
    adapter.models = { switches: () => ({ model: true, effort: true, speed: false }), running: () => ({ model: 'm-1', effort, speed: null }), switch: modelSwitch };
    adapter.send = (_session, message, _text, done) => {
      typed.push(message.text);
      done({ delivery: 'sent' });
    };
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits', state: 'idle' });
    const { key, frames } = t.open(2);
    const errors = () => frames.flatMap((frame) => (frame.type === 'message' && (frame['message'] as { delivery: string }).delivery === 'not-sent' ? [(frame['message'] as { error: string }).error] : []));

    // A turn starts as the permission switch reads the session: nothing is recorded and the message comes back.
    adapter.permissionsConfig = {
      switch: async (_session, _mode, check) => {
        t.store.sessions.updateSession('s2', { state: 'running' });
        const why = check();
        if (why !== null) throw new Error(why);
      },
    };
    expect((await sendChoice(t, key, 'turn', { permissionMode: 'bypassPermissions' })).status).toBe(200);
    await settled(() => expect(errors()).toEqual([text('harness.turnLock.note')]));
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('acceptEdits');
    t.store.sessions.updateSession('s2', { state: 'idle' });

    // The mode applies, the effort fails: the message comes back and the mode stays; Retry changes the effort alone.
    adapter.permissionsConfig = { switch: async () => {} };
    expect((await sendChoice(t, key, 'both', { permissionMode: 'bypassPermissions', effort: 'high' })).status).toBe(200);
    await settled(() => expect(errors()).toEqual([text('harness.turnLock.note'), 'Claude did not take high effort.']));
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('bypassPermissions');
    expect(typed).toEqual([]);
    // A repeat of the refused operation answers its refusal; Retry sends it again as a new one.
    expect((await sendChoice(t, key, 'both', { permissionMode: 'bypassPermissions', effort: 'high' })).body).toEqual({ error: 'Claude did not take high effort.' });
    expect((await sendChoice(t, key, 'retry', { permissionMode: 'bypassPermissions', effort: 'high' })).status).toBe(200);
    await settled(() => expect(typed).toEqual(['Fix the build']));
    expect(modelSwitch.mock.calls.map(([, to]) => to)).toEqual([{ effort: 'high' }, { effort: 'high' }]);
  });

  it('applies a choice and types its message as one operation: a message sent while the switch is acknowledged waits until it settles', async () => {
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      models: () => ({ label: 'Claude', list: { providers: [], models: [{ harness: 'claude', id: 'm-1', label: 'M-1', coding: null, efforts: ['low', 'high'], speeds: [], isDefault: true, from: 'catalog', hidden: false, via: 'sign-in' }] } as unknown as HarnessModels }),
      harnessView: (): HarnessSessionView => ({ displayId: null, messageResumes: false, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'only', mode: 'structured' }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    const steps: string[] = [];
    let acknowledge = (): void => {};
    let effort = 'low';

    adapter.permissionsConfig = {
      switch: (_session, mode) => new Promise<void>((done) => {
        steps.push(`mode ${mode}`);
        acknowledge = done;
      }),
    };
    adapter.models = { switches: () => ({ model: true, effort: true, speed: false }), running: () => ({ model: 'm-1', effort, speed: null }), switch: async (_session, to) => {
      steps.push(`effort ${to.effort ?? ''}`);
      effort = to.effort ?? effort;
    } };
    adapter.send = (session, message, _text, done) => {
      steps.push(`${message.text} in ${session.permissionMode ?? ''} at ${effort}`);
      done({ delivery: 'sent' });
    };
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits', state: 'idle' });
    const { key } = t.open(2);

    expect((await sendChoice(t, key, 'chosen', { permissionMode: 'bypassPermissions', effort: 'high' })).status).toBe(200);
    await settled(() => expect(steps).toEqual(['mode bypassPermissions']));
    // Another page's message, while the mode switch waits for its acknowledgment: it waits behind the whole operation.
    expect((await sendVia(t.service, t.body(key, { opId: 'other', text: 'Also this' }))).status).toBe(200);
    await new Promise((done) => setTimeout(done, 20));
    expect(steps).toEqual(['mode bypassPermissions']);
    acknowledge();
    await settled(() => expect(steps).toEqual(['mode bypassPermissions', 'effort high', 'Fix the build in bypassPermissions at high', 'Also this in bypassPermissions at high']));
  });

  it("sends a message from another session, here or paired, or from Volant Code, queued behind a choice that restarts the session, on the launch the restart started", async () => {
    let finish = (): void => {};
    const restart = vi.fn(
      (sessionId: string) =>
        new Promise<null>((done) => {
          finish = () => {
            t.store.sessions.updateSession(sessionId, { launchId: 'launch-2', state: 'idle' });
            done(null);
          };
        }),
    );
    const t = setupSend(undefined, { permissionModes: () => ['auto', 'bypassPermissions'], restart });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    const typed: string[] = [];

    adapter.permissionsConfig = { switch: vi.fn(async () => {}) };
    adapter.send = (session, message, _text, done, guard) => {
      const refused = guard?.check?.() ?? null;

      typed.push(`${message.text} at ${session.launchId ?? ''}${refused === null ? '' : ` refused: ${refused}`}`);
      done(refused === null ? { delivery: 'sent' } : { delivery: 'not-sent', error: refused });
    };
    t.store.sessions.updateSession('s2', { permissionMode: 'auto', state: 'idle' });
    const { key } = t.open(2);

    expect((await sendChoice(t, key, 'mode', { permissionMode: 'bypassPermissions' })).status).toBe(200);
    await settled(() => expect(restart).toHaveBeenCalled());
    // Queued while the restart runs, for the launch the session had then.
    expect(t.service.sessionMessage({ peer: { environment: 'env-laptop', session: 's-9', label: 'Codex s-9 on laptop' } }, 's2', '[from Codex session s-9 on laptop · Port]\nRun it.')).toMatchObject({ queued: true });
    expect(t.service.sessionMessage({ server: true }, 's2', '[from Volant Code]\nYour message was sent.')).toMatchObject({ queued: true });
    expect(t.service.sessionMessage('s1', 's2', '[from Claude session s1 · Fix the login bug]\nAlso this.')).toMatchObject({ queued: true });
    finish();
    await settled(() => expect(typed).toHaveLength(4));
    expect(typed).toEqual(['Fix the build at launch-2', '[from Codex session s-9 on laptop · Port]\nRun it. at launch-2', '[from Volant Code]\nYour message was sent. at launch-2', '[from Claude session s1 · Fix the login bug]\nAlso this. at launch-2']);
  });

  it("sends a peer's message its harness held, once a choice the operator sent meanwhile restarted the session, on the new launch", async () => {
    const restart = vi.fn(async (sessionId: string) => {
      t.store.sessions.updateSession(sessionId, { launchId: 'launch-2', state: 'idle' });
      return null;
    });
    const t = setupSend(undefined, { permissionModes: () => ['auto', 'bypassPermissions'], restart });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    const typed: string[] = [];
    let held = false;

    adapter.permissionsConfig = { switch: vi.fn(async () => {}) };
    adapter.send = (session, message, _text, done, guard) => {
      if (message.text.startsWith('[from Codex') && !held) {
        held = true;
        done({ delivery: 'held', hold: { on: 'session', reason: 'its turn runs' } });
        return;
      }

      const refused = guard?.check?.() ?? null;

      typed.push(`${message.text.split('\n')[0]!} at ${session.launchId ?? ''}${refused === null ? '' : ` refused: ${refused}`}`);
      done(refused === null ? { delivery: 'sent' } : { delivery: 'not-sent', error: refused });
    };
    t.store.sessions.updateSession('s2', { permissionMode: 'auto', state: 'idle' });
    const { key } = t.open(2);

    t.service.sessionMessage({ peer: { environment: 'env-laptop', session: 's-9', label: 'Codex s-9 on laptop' } }, 's2', '[from Codex session s-9 on laptop · Port]\nRun it.');
    await settled(() => expect(held).toBe(true));
    expect((await sendChoice(t, key, 'mode', { permissionMode: 'bypassPermissions' })).status).toBe(200);
    await settled(() => expect(typed).toHaveLength(2));
    expect(typed).toEqual(['Fix the build at launch-2', '[from Codex session s-9 on laptop · Port] at launch-2']);
  });

  it("records an ended session's permission mode for the resume its message starts, and offers none where it cannot resume", async () => {
    const resume = vi.fn(async (sessionId: string) => {
      t.store.sessions.updateSession(sessionId, { state: 'idle', launchId: 'launch-2' });
      return null;
    });
    const resumedIn: string[] = [];
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      resume: async (sessionId) => {
        resumedIn.push(t.store.sessions.session(sessionId)!.permissionMode ?? '');
        return resume(sessionId);
      },
      harnessView: (session): HarnessSessionView => ({ displayId: null, messageResumes: session.nativeSessionId !== null, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'only', mode: 'structured' }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    const switched = vi.fn(async () => {});
    adapter.permissionsConfig = { switch: switched };
    adapter.send = (_session, _message, _text, done) => done({ delivery: 'sent' });
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits', state: 'ended', endedAt: 1 });
    const { key, frames } = t.open(2);

    t.service.sessionsChanged();
    expect(JSON.stringify(frames)).toMatch(/"permissionMode":\{"current":"acceptEdits","choices":\["acceptEdits","bypassPermissions"\],"restart":false,"refusal":null\}/);
    expect((await sendChoice(t, key, 'resume', { permissionMode: 'bypassPermissions' })).status).toBe(200);
    await settled(() => expect(resumedIn).toEqual(['bypassPermissions']));
    expect(switched).not.toHaveBeenCalled();
  });
});

describe("the conversation service's permission notes", () => {
  useTempDir();

  it("notes each request's end once in its session's conversation, so an end found again after a restart is not noted twice", () => {
    const { service, store } = setupSend();
    const request = { id: 'L:3', tool: 'Bash', summary: 'npm test', detail: null, asker: { kind: 'main' as const }, why: null, since: 1, expires: null, decisions: [], more: false, notNow: null };

    service.permissionEnded('s2', request, { how: 'answered-elsewhere', where: 'the Console' });
    service.permissionEnded('s2', request, { how: 'answered-elsewhere', where: 'the Console' });

    expect(store.conversations.latestReplies('s2', 10).filter((reply) => reply.kind === 'note').map((reply) => reply.opening)).toEqual(['Answered in the Console: Bash: `npm test`.']);
  });
});

describe('messages held while a permission request is open', () => {
  useTempDir();

  /** A send setup whose terminal adapter has permission requests, the open one named by `blocking`, which the test changes. */
  function holding() {
    const sent = setupSend();
    const state = { blocking: 'L:1' as string | null, blockerCalls: 0, openAt: null as number | null, ready: true };
    /** Gives the service's terminal adapter the requests `state` describes, as each new server's adapter reads them. */
    const block = (service: typeof sent.service): void => {
      const adapter = service.adapter(sent.store.sessions.session('s2')!)!;

      (adapter as { permissions?: PermissionRequests }).permissions = {
        ready: () => state.ready,
        open: () => [],
        blocker: () => {
          state.blockerCalls++;
          // From the given call on, as a prompt that opens while the attempt waits for the lane.
          if (state.openAt !== null && state.blockerCalls >= state.openAt) return { requestId: 'L:2' };
          return state.blocking === null ? null : { requestId: state.blocking };
        },
        answer: async () => {},
      };
    };

    block(sent.service);

    /** The next server after this one stops: its service, started, with the same requests. */
    const restart = async () => {
      sent.questions.stop();
      await sent.service.stop();

      const next = sent.make();

      block(next.service);
      next.service.start();
      return next;
    };

    /** A page of `next` whose stream opens before it selects work item 2, as every page after a reload. */
    const reload = (next: Awaited<ReturnType<typeof restart>>) => {
      const key = sent.scopes.openPage();
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      next.pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
      sent.scopes.select(key, 2);
      next.service.scopesChanged([key]);
      return frames;
    };

    return { ...sent, state, restart, reload };
  }

  /** The messages' views as the page was last sent them, by ID. */
  const shown = (frames: Array<{ type: string; [field: string]: unknown }>): Map<string, { id: string; hold?: unknown; delivery?: string; error?: string; giveBack?: boolean }> => {
    const views = new Map<string, { id: string; hold?: unknown; delivery?: string; error?: string; giveBack?: boolean }>();

    for (const frame of frames) {
      const items = frame.type === 'hello' ? ((frame['items'] ?? []) as Array<{ type?: string; id: string }>) : frame.type === 'message' ? [{ ...(frame['message'] as { id: string }), giveBack: frame['giveBack'] }] : [];

      for (const item of items) if (item.id.startsWith('m-')) views.set(item.id, item as never);
    }

    return views;
  };
  const left = { sessionId: 's2', workItemId: 2, at: 1, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: null, launch: 'launch-1' };

  it('holds each message unwritten, the first on the request and the next behind it, shows it to a page that opens later, and sends them in order after the end', async () => {
    const { service, held, open, body, store, activity, state } = holding();
    const { key, frames } = open(2);

    await sendVia(service, body(key));
    await sendVia(service, body(key, { opId: 'op-2', text: 'And the tests' }));
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-2', hold: { on: 'queue' } } }));
    expect(frames.filter((frame) => frame.type === 'message').map((frame) => (frame as unknown as { message: { id: string; hold?: unknown } }).message)).toContainEqual(expect.objectContaining({ id: 'm-1', hold: { on: 'permission', requestId: 'L:1' } }));
    // The hold takes neither the lane nor the restart's wait.
    expect(held.reservations).toEqual([]);
    expect(busyWith(activity)).toEqual([]);

    const later = open(2);

    expect(later.frames[0]).toMatchObject({ type: 'hello', items: [{ id: 'm-1', hold: { on: 'permission', requestId: 'L:1' } }, { id: 'm-2', hold: { on: 'queue' } }] });

    state.blocking = null;
    service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u001b[200~Fix the build\n\nAnd the tests\u001b[201~', '\r']);
    expect(frames.filter((frame) => frame.type === 'message').at(-1)).not.toHaveProperty('message.hold');
  });

  it('keeps messages held across a server restart, shows their holds to a page that selects the session after its stream opened, and sends them once after the end', async () => {
    const { service, held, open, body, store, restart, reload, state, logs } = holding();
    const { key } = open(2);

    await sendVia(service, body(key));
    await sendVia(service, body(key, { opId: 'op-2', text: 'And the tests' }));
    await settled(() => expect(store.conversations.message('m-2')?.queued).toEqual({ command: false }));
    expect(store.conversations.message('m-1')?.queued).toEqual({ command: false });

    const next = await restart();
    const frames = reload(next);

    expect(logs).toContain('session s2: messages m-1, m-2 left waiting by a stopped server go back in its queue');
    await settled(() => expect(shown(frames).get('m-2')).toMatchObject({ hold: { on: 'queue' } }));
    expect(shown(frames).get('m-1')).toMatchObject({ hold: { on: 'permission', requestId: 'L:1' } });
    expect(held.writes).toEqual([]);

    state.blocking = null;
    next.service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u001b[200~Fix the build\n\nAnd the tests\u001b[201~', '\r']);
    expect(store.conversations.message('m-1')).not.toHaveProperty('queued');
    next.service.stop();
  });

  it('stores a message its harness handed back as waiting again, with no paste time, so the next server puts it back in the queue', async () => {
    const { service, open, body, store, state, restart, reload, held } = holding();
    const { key, frames } = open(2);
    const adapter = service.adapter(store.sessions.session('s2')!)!;
    const blocker = adapter.permissions!.blocker;

    // The queue lets it go; the check under the reservation finds a new request, after the harness stored a paste time, as Antigravity does
    // before a paste its revision check refuses.
    state.blocking = null;
    state.openAt = 2;
    adapter.permissions!.blocker = (session) => {
      const found = blocker(session);

      if (found !== null) store.conversations.updateMessage('m-1', { pastedAt: 5 });
      return found;
    };
    await sendVia(service, body(key));
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', hold: { on: 'permission', requestId: 'L:2' } } }));
    expect(store.conversations.message('m-1')).toMatchObject({ queued: { command: false }, pastedAt: null });

    const next = await restart();

    await settled(() => expect(shown(reload(next)).get('m-1')).toMatchObject({ hold: { on: 'permission', requestId: 'L:2' } }));
    state.openAt = null;
    next.service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
    next.service.stop();
  });

  it('never puts an approved prompt back in the queue: it is settled not sent, so its work item offers Approve again', async () => {
    const { store, held, restart, state, activity } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: '/ship', opId: `${APPROVED_PROMPT}1`, queued: { command: true } });
    state.blocking = null;

    const next = await restart();

    expect(store.conversations.message('m-1')).toBeNull();
    await activity.settled();
    expect(held.writes).toEqual([]);
    next.service.stop();
  });

  it('puts the operator\'s restored messages before another session\'s, and sends a restored one once the transcript confirmed an earlier left-open message, with no page', async () => {
    const { store, held, restart, state } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'half typed', opId: 'op-1', pastedAt: 1 });
    store.conversations.addMessage({ ...left, id: 'm-2', text: 'From Volant Code', opId: 'op-2', sender: { server: true }, queued: { command: false } });
    store.conversations.addMessage({ ...left, id: 'm-3', text: 'And the tests', opId: 'op-3', queued: { command: false } });
    state.blocking = null;

    const next = await restart();

    next.service.delivery('s2', ['m-1'], { kind: 'accepted' });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes.filter((write) => write !== '\r')).toEqual(['\u001b[200~And the tests\u001b[201~', '\u001b[200~From Volant Code\u001b[201~']);
    next.service.stop();
  });

  it('gives back a restored message whose harness still does not know the session\'s requests a minute after the start, never sending it, and sends the next', async () => {
    const { store, held, restart, reload, state, logs } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'Fix the build', opId: 'op-1', queued: { command: false } });
    state.blocking = null;
    state.ready = false;

    const next = await restart();
    const frames = reload(next);

    held.clock += 60_001;
    next.service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());
    expect(shown(frames).get('m-1')).toMatchObject({ delivery: 'not-sent', error: 'Could not reconnect to the session after the server restarted. Send the message again.', giveBack: true });
    expect(held.writes).toEqual([]);
    expect(logs.some((line) => line.includes('m-1 not-sent'))).toBe(true);
    next.service.stop();
  });

  it('sends the operator\'s restored message before another session\'s stored before it', async () => {
    const { store, held, restart, state } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'From Volant Code', opId: 'op-1', sender: { server: true }, queued: { command: false } });
    store.conversations.addMessage({ ...left, id: 'm-2', text: 'And the tests', opId: 'op-2', queued: { command: false } });
    state.blocking = null;

    const next = await restart();

    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(held.writes.filter((write) => write !== '\r')).toEqual(['\u001b[200~And the tests\u001b[201~', '\u001b[200~From Volant Code\u001b[201~']);
    next.service.stop();
  });

  it('settles a left-open message a pause refused once the server resumes, then sends the restored one behind it', async () => {
    const { store, held, restart, reload, state, activity } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'half typed', opId: 'op-1', pastedAt: 1 });
    store.conversations.addMessage({ ...left, id: 'm-2', text: 'And the tests', opId: 'op-2', queued: { command: false } });
    held.box = 'half typed';
    state.blocking = null;

    const next = await restart();
    const paused = activity.pause();

    reload(next);
    await activity.settled();
    expect(held.writes).toEqual([]);
    paused.resume();
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u0015', '\u001b[200~And the tests\u001b[201~', '\r']);
    next.service.stop();
  });

  it('waits to send a restored message until its harness knows the session\'s requests again', async () => {
    const { store, held, restart, reload, state } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'Fix the build', opId: 'op-1', queued: { command: false } });
    state.blocking = null;
    state.ready = false;

    const next = await restart();
    const frames = reload(next);

    await settled(() => expect(shown(frames).get('m-1')).toMatchObject({ hold: { on: 'session', reason: 'Volant Code is reconnecting to the session' } }));
    expect(held.writes).toEqual([]);
    state.ready = true;
    next.service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    next.service.stop();
  });

  it('gives back a restored message with a choice once a window shows its session, never sends the usage-limit continue, and sends the next after them', async () => {
    const { store, held, restart, reload, state, activity } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'On Opus', opId: 'op-1', queued: { command: false, choice: true } });
    store.conversations.addMessage({ ...left, id: 'm-2', text: 'continue', opId: 'limit-1', queued: { command: false, guard: true } });
    store.conversations.addMessage({ ...left, id: 'm-3', text: 'And the tests', opId: 'op-3', queued: { command: false } });
    state.blocking = null;

    const next = await restart();

    // The limit's text goes to no composer; the choice waits for a window, and the next message behind it.
    expect(store.conversations.message('m-2')).toBeNull();
    // A send that started would be a running operation, which this waits for.
    await activity.settled();
    expect(store.conversations.message('m-1')?.delivery).toBe('open');
    expect(held.writes).toEqual([]);

    const frames = reload(next);

    await settled(() => expect(store.conversations.message('m-3')?.delivery).toBe('sent'));
    expect(store.conversations.message('m-1')).toBeNull();
    expect(shown(frames).get('m-1')).toMatchObject({ delivery: 'not-sent', error: 'The server restarted before sending the message, and the changed model or mode may already apply. Send the message again.', giveBack: true });
    expect(shown(frames).get('m-2')).toBeUndefined();
    expect(held.writes).toEqual(['\u001b[200~And the tests\u001b[201~', '\r']);
    next.service.stop();
  });

  it('settles a message a stopped server may have typed before it sends a restored one, both once a page selects the session', async () => {
    const { store, held, restart, reload, state, activity } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'half typed', opId: 'op-1', pastedAt: 1 });
    store.conversations.addMessage({ ...left, id: 'm-2', text: 'And the tests', opId: 'op-2', queued: { command: false } });
    store.conversations.addMessage({ ...left, id: 'm-3', text: 'continue', opId: 'limit-1' });
    held.box = 'half typed';
    state.blocking = null;

    const next = await restart();

    // A send that started would be a running operation, which this waits for.
    await activity.settled();
    expect(held.writes).toEqual([]);

    const frames = reload(next);

    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u0015', '\u001b[200~And the tests\u001b[201~', '\r']);
    expect(shown(frames).get('m-1')).toMatchObject({ delivery: 'not-sent', giveBack: true });
    // Volant Code's own continue is settled, never given back.
    expect(store.conversations.message('m-3')).toBeNull();
    expect(shown(frames).get('m-3')).not.toHaveProperty('giveBack', true);
    next.service.stop();
  });

  it('keeps a restored message its session can no longer take until a window shows the session, also across another restart, then gives it back', async () => {
    const { store, held, restart, reload, state, activity } = holding();

    store.conversations.addMessage({ ...left, id: 'm-1', text: 'Fix the build', opId: 'op-1', launch: 'launch-0', queued: { command: false } });
    state.blocking = null;

    const next = await restart();

    await activity.settled();
    // Refused, its row stays for a window, with no queue entry left.
    expect(store.conversations.message('m-1')?.delivery).toBe('open');
    expect(store.conversations.message('m-1')).not.toHaveProperty('queued');

    const frames = reload(next);

    expect(shown(frames).get('m-1')).toMatchObject({ delivery: 'not-sent', error: 'The session restarted while you typed. Send the message again.', giveBack: true });
    expect(store.conversations.message('m-1')).toBeNull();
    expect(held.writes).toEqual([]);

    // Refused while no window showed the session, then another restart before one did: the next window still gets its text.
    store.conversations.addMessage({ ...left, id: 'm-2', text: 'And the tests', opId: 'op-2', launch: 'launch-0', queued: { command: false } });
    next.questions.stop();
    await next.service.stop();

    const third = await restart();

    await activity.settled();
    expect(store.conversations.message('m-2')?.delivery).toBe('open');
    third.questions.stop();
    await third.service.stop();

    const fourth = await restart();
    const last = reload(fourth);

    await settled(() => expect(shown(last).get('m-2')).toMatchObject({ delivery: 'not-sent', giveBack: true }));
    expect(store.conversations.message('m-2')).toBeNull();
    expect(held.writes).toEqual([]);
    fourth.service.stop();
  });

  it('keeps messages queued across a pause in the order they were sent, and sends them once it ends', async () => {
    const { service, held, open, body, store, activity, state } = holding();
    const { key, frames } = open(2);

    state.blocking = null;
    held.menu = true;
    await sendVia(service, body(key));
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', hold: { on: 'session' } } }));

    const paused = activity.pause();

    await sendVia(service, body(key, { opId: 'op-2', text: 'And the tests' }));
    held.menu = false;
    service.sessionsChanged();
    // A send that started would be a running operation, which this waits for.
    await activity.settled();
    expect(held.writes).toEqual([]);
    paused.resume();
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u001b[200~Fix the build\n\nAnd the tests\u001b[201~', '\r']);
  });

  it('writes nothing for a queued message once the service stops, leaving it open for the next server', async () => {
    const { service, held, open, body, store, activity, questions } = holding();
    const { key } = open(2);
    const paused = activity.pause();

    await sendVia(service, body(key));
    questions.stop();
    await service.stop();
    paused.resume();
    // A send that started would be a running operation, which this waits for.
    await activity.settled();
    expect(held.writes).toEqual([]);
    expect(store.conversations.message('m-1')?.delivery).toBe('open');
  });

  it('holds messages, and tries again, while the requests cannot be read', async () => {
    const { service, held, open, body, store, state } = holding();
    const { key, frames } = open(2);
    const adapter = service.adapter(store.sessions.session('s2')!)!;
    let broken = true;
    const blocker = adapter.permissions!.blocker;

    adapter.permissions!.blocker = (session) => {
      if (broken) throw new Error('log unreadable');
      return blocker(session);
    };
    await sendVia(service, body(key));
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', hold: { on: 'session', reason: 'its permission requests cannot be read' } } }));
    expect(held.writes).toEqual([]);
    broken = false;
    state.blocking = null;
    service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
  });

  it('hands a message back to the queue when a request opens while its attempt waits for the lane, and sends it once after', async () => {
    const { service, held, open, body, store, state } = holding();
    const { key, frames } = open(2);

    // The queue lets it go; the check under the reservation finds the new request.
    state.blocking = null;
    state.openAt = 2;
    await sendVia(service, body(key));
    await settled(() => expect(frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', delivery: 'open', hold: { on: 'permission', requestId: 'L:2' } } }));
    expect(held.writes).toEqual([]);

    state.openAt = null;
    service.sessionsChanged();
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
  });
});
