import { describe, expect, it, vi } from 'vitest';
import type { ConversationAdapter, PermissionRequests, Reservation } from '@volant/domain/contract/conversation';
import type { AnswerScreen, StepsOutcome } from '@volant/domain/contract/permission';
import type { Session } from '@volant/domain/model';
import { NotWritten } from '@volant/domain/providers/sessionWrites';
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

const session = { id: 's1', workItemId: 1, launchId: 'L', state: 'waiting' } as Session;
const scope = { key: 'page-1', sessionId: 's1', workItemId: 1, recheck: () => null, follow: () => scope } as unknown as SessionScope;
const input = (patch: Partial<PermissionAnswer> = {}): PermissionAnswer => ({ scopeGen: 1, opId: 'op-1', sessionId: 's1', launch: 'L', requestId: 'r1', decision: 'd', ...patch });

/**
 * The answers over a synthetic provider. A keyed answer's steps each type one letter into a fake screen, which a write takes only at the screen's
 * current revision, and take once the screen shows it. The test can make a step not take, a key be typed in the terminal after a write, the
 * screen change or go unreadable after a write, the page move away after a write, or a step's check throw.
 */
function setup(kind: 'written' | 'keys', options: { stall?: number; typedAfter?: number; changedAfter?: number; unreadableAfter?: number; movedAfter?: number; throwsAt?: number; promptId?: string } = {}) {
  const written: string[] = [];
  let rows = 'dialog';
  let rev = 0;
  let keyAt: number | null = null;
  let unreadable = false;
  let moved = false;
  let now = 10_000;
  const outcomes: StepsOutcome[] = [];
  const answer = vi.fn<PermissionRequests['answer']>(async () => {
    if (kind === 'written') return { out: 'written' };

    return {
      out: 'keys',
      promptId: 'P',
      steps: ['a', 'b', 'c'].map((data, index) => ({
        data,
        took: (shown: readonly string[]) => {
          if (index === options.throwsAt) throw new Error('unreadable dialog');
          return index === options.stall ? false : shown.join('').endsWith(data);
        },
      })),
      wrote: (outcome) => outcomes.push(outcome),
    };
  });
  const screen = vi.fn(async (): Promise<AnswerScreen | null> => (unreadable ? null : { rows: [rows], rev, keyAt, promptId: options.promptId ?? 'P' }));
  const permissions: PermissionRequests = { open: () => [], blocker: () => null, answer, screen };
  const released = vi.fn();
  const scoped = { ...scope, recheck: () => (moved ? { status: 409 as const, body: { error: 'moved' } } : null) } as unknown as SessionScope;
  const answers = new PermissionAnswers({
    session: (id) => (id === 's1' ? session : null),
    adapter: () => ({ permissions }) as unknown as ConversationAdapter,
    input: {
      reserve: async (): Promise<Reservation> => ({ current: () => true, release: released }),
      write: async (_session, data, ifRev) => {
        // Another dialog replaced this one after the last step was seen to take.
        if (options.changedAfter === written.length) rev += 10;
        if (ifRev !== rev) throw new NotWritten('refused');
        written.push(data);
        rows += data;
        rev++;
        if (options.typedAfter === written.length) keyAt = now;
        if (options.unreadableAfter === written.length) unreadable = true;
        if (options.movedAfter === written.length) moved = true;
        return { rev };
      },
    },
    device: (key) => (key === 'page-1' ? 'Phone' : 'this computer'),
    changed: vi.fn(),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      await new Promise((resolve) => setTimeout(resolve));
    },
    log: () => {},
  });

  return { answers, answer, written, outcomes, released, screen, scope: scoped };
}

const ok = { status: 200, body: { answered: true } };
/** Pages that show session s1 of work item 1, as the router's scope check sees them. */
const pageScopes = { isPage: (key: string) => key.startsWith('page-'), scope: (key: string) => ({ kind: 'page', key, folder: null, title: '', scopeGen: 1, workItemId: 1, cwd: null, sessionId: 's1' }) as unknown as PageScope };
const stalled = { status: 409, body: { error: "Volant Code's answer stopped partway; finish it in the Console." } };

describe('PermissionAnswers', () => {
  it("hands a protocol provider the answer with the device that sent it, its line breaks as spaces, under the session's lane, once per opId", async () => {
    const t = setup('written');

    expect(await t.answers.answer(t.scope, input({ reason: 'Use pnpm.\nIt is faster.' }))).toEqual(ok);
    expect(t.answer).toHaveBeenCalledWith(session, 'r1', { decision: 'd', reason: 'Use pnpm. It is faster.' }, 'Phone', expect.anything());
    expect(t.released).toHaveBeenCalledTimes(1);
    expect(PERMISSION_ANSWER.response.parse(ok.body)).toEqual({ value: ok.body });
  });

  it('answers a repeated opId with the first answer, also after a reconnect or a restart, and never asks the provider twice', async () => {
    const store = migrated.open();
    const ports = { operations: store.operations, actor: (key: string) => (key.startsWith('page-') ? 'phone' : null), now: () => 1 };
    const t = setup('keys');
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

  it("refuses an answer for another launch or an ended session, and passes on the provider's refusal", async () => {
    const t = setup('written');

    expect(await t.answers.answer(t.scope, input({ opId: 'op-2', launch: 'old' }))).toMatchObject({ status: 409 });
    t.answer.mockRejectedValueOnce(new Error('Already answered'));
    expect(await t.answers.answer(t.scope, input({ opId: 'op-3' }))).toEqual({ status: 409, body: { error: 'Already answered' } });
  });

  it('presses every step of a keyed answer, each on the screen where the one before was seen to take, and reports it confirmed', async () => {
    const t = setup('keys');

    expect(await t.answers.answer(t.scope, input())).toEqual(ok);
    expect(t.written).toEqual(['a', 'b', 'c']);
    expect(t.outcomes).toEqual(['confirmed']);
  });

  it.each([
    ['a step does not take', { stall: 1 }, ['a', 'b']],
    ['a key is typed in the terminal', { typedAfter: 1 }, ['a']],
    ['the screen changes before the next key', { changedAfter: 2 }, ['a', 'b']],
    ['the screen cannot be read', { unreadableAfter: 1 }, ['a']],
    ['the page moves to another work item', { movedAfter: 2 }, ['a', 'b']],
    ["a step's check fails", { throwsAt: 0 }, ['a']],
  ])('stops for good once %s, reports it partial and never presses again', async (_case, options, keys) => {
    const t = setup('keys', options);

    expect(await t.answers.answer(t.scope, input())).toEqual(stalled);
    expect(t.written).toEqual(keys);
    expect(t.outcomes).toEqual(['partial']);
  });

  it('writes nothing to a screen showing another prompt, and reports none', async () => {
    const t = setup('keys', { promptId: 'Q' });

    expect(await t.answers.answer(t.scope, input())).toEqual({ status: 409, body: { error: 'The terminal shows something else now. Answer there, or try again here.' } });
    expect(t.written).toEqual([]);
    expect(t.outcomes).toEqual(['none']);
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
      answer: async () => ({ out: 'written' }),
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
