import { describe, expect, it, vi } from 'vitest';
import type { ConversationAdapter, PermissionRequests, Reservation } from '@volant/domain/contract/conversation';
import type { AnswerScreen, StepsOutcome } from '@volant/domain/contract/permission';
import type { Session } from '@volant/domain/model';
import { NotWritten } from '@volant/domain/providers/sessionWrites';
import { PERMISSION_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { PermissionAnswer } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../../access/pageScopes.js';
import { PermissionAnswers } from '../permissions.js';
import { setupSend, useTempDir } from './conversationFixtures.js';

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
const stalled = { status: 409, body: { error: "Volant Code's answer stopped partway; finish it in the Console." } };

describe('PermissionAnswers', () => {
  it("hands a protocol provider the answer with the device that sent it, its line breaks as spaces, under the session's lane, once per opId", async () => {
    const t = setup('written');

    expect(await t.answers.answer(t.scope, input({ reason: 'Use pnpm.\nIt is faster.' }))).toEqual(ok);
    expect(t.answer).toHaveBeenCalledWith(session, 'r1', { decision: 'd', reason: 'Use pnpm. It is faster.' }, 'Phone', expect.anything());
    expect(t.released).toHaveBeenCalledTimes(1);
    expect(PERMISSION_ANSWER.response.parse(ok.body)).toEqual({ value: ok.body });
  });

  it('answers a retried click with the first answer while that one still runs, and never asks the provider twice', async () => {
    const t = setup('keys');
    const [first, again] = [t.answers.answer(t.scope, input()), t.answers.answered('page-1', 'op-1')];

    expect(again).toBeDefined();
    expect(await again).toEqual(await first);
    expect(t.answer).toHaveBeenCalledTimes(1);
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
