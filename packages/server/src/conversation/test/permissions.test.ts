import { describe, expect, it, vi } from 'vitest';
import type { ConversationAdapter, PermissionRequests, Reservation } from '@volant/domain/contract/conversation';
import type { HarnessSessionView } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { PERMISSION_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { PermissionAnswer, SwitchPermissions } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../../access/pageScopes.js';
import { PermissionAnswers } from '../permissions.js';
import { settled, setupSend, useTempDir } from './conversationFixtures.js';
import { permissionAnswerVia, scopedBy, sendVia } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { OUTCOME_UNKNOWN } from '../../routes/repeats.js';
import { OPERATION_REUSED } from '../../routes/operations.js';
import type { PageScope } from '../../access/pageScopes.js';
import { busyWith } from '../../test/helpers.js';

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
const stalled = { status: 409, body: { error: "Volant Code's answer stopped partway; finish it in the Console." } };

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
    t.answer.mockRejectedValueOnce(new Error('Already answered'));
    expect(await t.answers.answer(t.scope, input({ opId: 'op-3' }))).toEqual({ status: 409, body: { error: 'Already answered' } });
  });

  it("gives the harness a check that refuses once the page shows another conversation", async () => {
    const t = setup();

    t.answer.mockImplementationOnce(async (_session, _id, _answer, _from, guard) => {
      expect(guard.check()).toBeNull();
      t.move();
      throw new Error(guard.check() ?? 'unchecked');
    });
    expect(await t.answers.answer(t.scope, input())).toEqual({ status: 409, body: { error: 'The page shows another conversation now.' } });
  });
});

describe('session permission modes', () => {
  useTempDir();

  it('requires explicit consent before restarting a terminal session for a permission change', async () => {
    const restart = vi.fn(async () => ({ error: 'The replacement process refused the mode.' }));
    const t = setupSend(undefined, { permissionModes: () => ['auto', 'bypassPermissions'], restartPermissions: restart });
    const session = t.store.sessions.session('s2')!;
    const adapter = t.service.adapter(session)!;
    const liveSwitch = vi.fn(async () => {});
    adapter.permissionsConfig = { switch: liveSwitch };
    t.store.sessions.updateSession(session.id, { permissionMode: 'auto' });
    const page = { ...scope, key: t.open(2).key, sessionId: session.id, workItemId: session.workItemId };
    const request = { scopeGen: 1, opId: 'permission-restart', sessionId: session.id, launch: session.launchId ?? null, mode: 'bypassPermissions' };

    expect(await t.service.switchPermissions(page, request)).toMatch(/requires a restart/);
    expect(restart).not.toHaveBeenCalled();
    expect(await t.service.switchPermissions(page, { ...request, restart: true, interruptsTurn: true })).toBe('The replacement process refused the mode.');
    expect(restart).toHaveBeenCalledWith(session.id, 'bypassPermissions', expect.objectContaining({ interruptsTurn: true }), expect.any(Function));
    expect(liveSwitch).not.toHaveBeenCalled();
    expect(t.store.sessions.session(session.id)?.permissionMode).toBe('auto');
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

  it('records only acknowledged switches for the selected launch and refuses with an open permission', async () => {
    const switched = vi.fn(async () => {});
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'auto', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      harnessView: (): HarnessSessionView => ({ displayId: null, messageResumes: false, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'only', mode: 'structured' }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    adapter.permissionsConfig = { switch: switched };
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits' });
    t.store.sessions.updateSession('s3', { permissionMode: 'acceptEdits' });
    const { key } = t.open(2);
    const page = { ...scope, key, sessionId: 's2', workItemId: 2 };
    const request: SwitchPermissions = { scopeGen: 1, opId: 'permission-mode', sessionId: 's2', launch: 'launch-1', mode: 'bypassPermissions' };

    expect(await t.service.switchPermissions(page, { ...request, launch: 'old-launch' })).toMatch(/restarted|relaunched/);
    expect(switched).not.toHaveBeenCalled();
    expect(await t.service.switchPermissions(page, request)).toBeNull();
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('bypassPermissions');
    expect(t.store.sessions.session('s3')?.permissionMode).toBe('acceptEdits');

    switched.mockRejectedValueOnce(new Error('Harness refused'));
    expect(await t.service.switchPermissions(page, { ...request, mode: 'auto' })).toBe('Harness refused');
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('bypassPermissions');

    const answer = vi.fn();
    adapter.permissions = {
      open: () => [{ id: 'prompt', tool: 'Bash', summary: 'List files', detail: null, asker: { kind: 'main' }, why: null, since: 1, expires: null, decisions: [], more: false, notNow: null }],
      blocker: () => ({ requestId: 'prompt' }),
      answer,
    };
    expect(await t.service.switchPermissions(page, { ...request, mode: 'auto' })).toBe('Answer the permission prompt first.');
    expect(switched).toHaveBeenCalledTimes(2);
    expect(answer).not.toHaveBeenCalled();
  });

  it('restarts a structured session only for a mode its harness takes by restarting, and switches the others in place', async () => {
    const restart = vi.fn(async () => null);
    const switched = vi.fn(async () => {});
    const t = setupSend(undefined, {
      permissionModes: () => ['acceptEdits', 'auto', 'bypassPermissions'],
      recordPermissionMode: (id, permissionMode) => t.store.sessions.updateSession(id, { permissionMode }),
      restartPermissions: restart,
      harnessView: (): HarnessSessionView => ({ displayId: null, messageResumes: false, held: true, noConsole: null, noMessages: null, limitContinues: null, modes: { run: 'switch', mode: 'structured', switchRefusal: null }, pending: [], waitsOn: null }),
    });
    const adapter = t.service.adapter(t.store.sessions.session('s2')!)!;
    adapter.permissionsConfig = { switch: switched, restarts: (_session, mode) => mode === 'bypassPermissions' };
    t.store.sessions.updateSession('s2', { permissionMode: 'acceptEdits' });
    const { key, frames } = t.open(2);
    const page = { ...scope, key, sessionId: 's2', workItemId: 2 };
    const request: SwitchPermissions = { scopeGen: 1, opId: 'permission-mode', sessionId: 's2', launch: 'launch-1', mode: 'bypassPermissions' };

    t.service.sessionsChanged();
    expect(JSON.stringify(frames)).toContain('"restart":false,"restarts":["bypassPermissions"]');
    expect(await t.service.switchPermissions(page, request)).toMatch(/requires a restart/);
    expect(await t.service.switchPermissions(page, { ...request, opId: 'restart', restart: true })).toBeNull();
    expect(restart).toHaveBeenCalledWith('s2', 'bypassPermissions', expect.anything(), expect.any(Function));
    expect(await t.service.switchPermissions(page, { ...request, opId: 'live', mode: 'auto' })).toBeNull();
    expect(switched).toHaveBeenCalledTimes(1);
    expect(t.store.sessions.session('s2')?.permissionMode).toBe('auto');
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
    const adapter = sent.service.adapter(sent.store.sessions.session('s2')!)!;
    const state = { blocking: 'L:1' as string | null, blockerCalls: 0, openAt: null as number | null };

    (adapter as { permissions?: PermissionRequests }).permissions = {
      open: () => [],
      blocker: () => {
        state.blockerCalls++;
        // From the given call on, as a prompt that opens while the attempt waits for the lane.
        if (state.openAt !== null && state.blockerCalls >= state.openAt) return { requestId: 'L:2' };
        return state.blocking === null ? null : { requestId: state.blocking };
      },
      answer: async () => {},
    };

    return { ...sent, state };
  }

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
