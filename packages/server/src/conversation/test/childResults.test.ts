import { afterEach, describe, expect, it } from 'vitest';
import { NO_REPLY, RESULT_REPLY_BYTES, RESULT_SETTLE_MS } from '@volant/domain/conversation/childResults';
import { QUESTION_CARD } from '@volant/domain/list/group';
import type { Store } from '../../db/store.js';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../test/owners.js';
import { ChildResults } from '../childResults.js';
import type { ChildResultsDeps } from '../childResults.js';

const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const FINISHED = '[from child Codex session c1] finished:';
const FAILED = '[from child Codex session c1] failed:';

/** Codex child c1 of Claude parent s1 in work item 1, both idle since time 10, with the results service at time `clock.now`. */
function resulting() {
  const store = migrated.open();

  stores.push(store);
  storeOwners(store, [1], { s1: 1 });
  store.sessions.updateSession('s1', { state: 'idle', stateAt: 10 });
  store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 'c1', kind: 'child', parentId: 's1', harness: 'codex', state: 'idle', stateAt: 10, currentAt: undefined as never, currents: undefined as never });

  const clock = { now: 100 };
  const files = new Map<string, string>();
  const later: Array<() => void> = [];
  const sent: Array<[string, string, string]> = [];
  const notes: Array<[string, string]> = [];
  const settles: number[] = [];
  /** Why the parent takes no message now; null while it does. */
  const busy: { refused: string | null } = { refused: null };
  const deps: ChildResultsDeps = {
    results: store.results,
    sessions: store.sessions,
    work: store.work,
    conversations: store.conversations,
    harnessLabel: (harness) => (harness === 'codex' ? 'Codex' : 'Claude'),
    restarting: () => null,
    message: (from, to, text) => (busy.refused !== null ? { refused: busy.refused } : (sent.push([from, to, text]), { queued: false, id: `m-${sent.length}` })),
    note: (sessionId, text) => void notes.push([sessionId, text]),
    folder: 'C:/home/.volant/results',
    writeFile: (path, text) => void files.set(path, text),
    now: () => clock.now,
    later: (_ms, check) => void later.push(check),
    settle: (workItemId) => void settles.push(workItemId),
    log: () => {},
  };
  const results = new ChildResults(deps);
  let ord = 0;
  const reply = (opening: string, kind: 'reply' | 'aside' = 'reply') => store.conversations.addReply({ id: `r${++ord}`, sessionId: 'c1', workItemId: 1, at: clock.now, kind, answers: null, opening, source: 'transcript', withdrawn: false, transcriptUuid: `r${ord}` });
  const message = (id: string, delivery: 'open' | 'sent', pastedAt: number | null) =>
    store.conversations.addMessage({ id, sessionId: 'c1', workItemId: 1, at: clock.now, origin: 'typed', text: `[from parent Claude session s1]\n${id}`, transcriptUuid: null, provisional: false, withdrawn: false, delivery, error: null, opId: id, pastedAt, fromSession: 's1' });
  const turn = (state: 'running' | 'idle' | 'failed', at = clock.now) => store.sessions.updateSession('c1', { state, stateAt: at });
  /** The turn's end stood long enough: the check `later` scheduled runs. */
  const settled = () => {
    clock.now += RESULT_SETTLE_MS;
    for (const check of later.splice(0)) check();
  };
  /** A turn of the child from now that ends with `text`, its result then frozen. */
  const answers = (text: string) => {
    turn('running');
    reply(text);
    clock.now += 10;
    turn('idle');
    results.check();
    settled();
  };

  return { store, results, deps, clock, files, reply, message, turn, settled, answers, sent, notes, busy, settles };
}

describe('ChildResults', () => {
  it("pushes the start's result to the parent once the child is idle, with its last reply and the artifacts it announced meanwhile", () => {
    const { store, results, clock, reply, turn, sent, settled } = resulting();

    results.opened('c1', 's1', null);
    turn('running');
    reply('Reading the diff.', 'aside');
    results.announced('c1', 'D:/acme/.wip/review.md');
    results.announced('c1', 'D:/acme/.wip/review.md');
    reply('Two findings.');
    results.check();
    expect(sent).toEqual([]);

    clock.now = 200;
    turn('idle');
    results.check();
    // Not before the turn's end stood long enough for the conversation to read its last reply.
    expect(sent).toEqual([]);
    settled();
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\nTwo findings.\n\nArtifacts:\n- D:/acme/.wip/review.md`]]);
    expect(store.results.allOpen()).toEqual([]);
    expect(store.results.undelivered()).toEqual([]);
    // Delivered once.
    results.check();
    expect(sent).toHaveLength(1);
  });

  it("joins a parent's later message into the open result, and gives a message after the push its own result", () => {
    const { store, results, clock, reply, message, turn, settled, sent } = resulting();

    turn('running');
    message('m1', 'sent', 100);
    results.opened('c1', 's1', 'm1');
    clock.now = 110;
    message('m2', 'open', null);
    results.opened('c1', 's1', 'm2');
    reply('First answer.');
    clock.now = 120;
    turn('idle');
    results.check();
    // m2 is not written yet.
    expect(sent).toEqual([]);

    // m2 is typed after that turn ended, so only the turn after it ends the result.
    clock.now = 130;
    store.conversations.updateMessage('m2', { delivery: 'sent', pastedAt: 130 });
    results.check();
    expect(sent).toEqual([]);
    turn('running');
    reply('Second answer.');
    clock.now = 140;
    turn('idle');
    results.check();
    settled();
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\nSecond answer.`]]);

    clock.now += 10;
    message('m3', 'sent', clock.now);
    results.opened('c1', 's1', 'm3');
    clock.now += 10;
    turn('idle');
    results.check();
    settled();
    // No reply after m3.
    expect(sent[1]).toEqual(['c1', 's1', `${FAILED} ${NO_REPLY}`]);
  });

  it('fails a turn that ended with no reply, also after an update on its way, and passes on why a turn failed', () => {
    const { results, clock, reply, turn, settled, sent } = resulting();
    const ends = (state: 'idle' | 'failed', update: string) => {
      results.opened('c1', 's1', null);
      turn('running');
      reply(update, 'aside');
      clock.now += 10;
      turn(state);
      results.check();
      settled();
      clock.now += 10;
    };

    ends('idle', 'I will review the plan.');
    ends('failed', 'Reading the diff.');
    expect(sent.map(([, , text]) => text)).toEqual([`${FAILED} ${NO_REPLY}`, expect.stringMatching(/^\[from child Codex session c1\] failed: The turn failed/)]);
  });

  it('finishes a turn whose reply only announces a file, with the file', () => {
    const { results, clock, reply, turn, settled, sent } = resulting();

    results.opened('c1', 's1', null);
    turn('running');
    results.announced('c1', 'D:/acme/.wip/review.md');
    reply('');
    clock.now += 10;
    turn('idle');
    results.check();
    settled();
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\n(no reply)\n\nArtifacts:\n- D:/acme/.wip/review.md`]]);
  });

  it('cuts a long reply, writing the whole of it to a file it names, and pushes a failure for a message that never reached the child', () => {
    const { store, results, files, message, sent, answers } = resulting();
    const long = 'x'.repeat(RESULT_REPLY_BYTES + 10);

    results.opened('c1', 's1', null);
    answers(long);
    const path = [...files.keys()][0]!.replaceAll('\\', '/');
    expect(path).toMatch(/^C:\/home\/\.volant\/results\/c1-\d+\.md$/);
    expect([...files.values()]).toEqual([long]);
    expect(sent[0]![2]).toBe(`${FINISHED}\n${'x'.repeat(RESULT_REPLY_BYTES)}\n\n[The reply is cut here; the whole reply is in ${path}.]`);

    message('m3', 'open', null);
    results.opened('c1', 's1', 'm3');
    results.lost(store.conversations.message('m3')!, 'The session ended.');
    expect(sent[1]).toEqual(['c1', 's1', '[from child Codex session c1] failed: The message did not reach the session: The session ended.']);
  });

  it('pushes a stop by the operator and a failed turn, and nothing for a stop by the parent', () => {
    const { store, results, clock, settled, sent } = resulting();

    results.opened('c1', 's1', null);
    store.sessions.updateSession('c1', { state: 'running', stateAt: clock.now });
    results.stoppedByParent('c1');
    store.sessions.updateSession('c1', { state: 'ended', outcome: 'stopped', stateAt: clock.now });
    results.check();
    expect(sent).toEqual([]);

    results.opened('c1', 's1', null);
    results.check();
    expect(sent).toEqual([['c1', 's1', '[from child Codex session c1] stopped by the operator']]);

    clock.now += 10;
    store.sessions.updateSession('c1', { state: 'running', outcome: null, stateAt: clock.now });
    results.opened('c1', 's1', null);
    clock.now += 10;
    store.sessions.updateSession('c1', { state: 'failed', stateDetail: 'rate_limit', stateAt: clock.now });
    results.check();
    settled();
    expect(sent[1]).toEqual(['c1', 's1', '[from child Codex session c1] failed: The turn failed: rate_limit.']);
  });

  it('keeps a result a busy parent refused, and its later results behind it, for a later run, as after a restart', () => {
    const { store, results, deps, busy, answers, sent } = resulting();

    busy.refused = 'The session cannot take a message now.';
    results.opened('c1', 's1', null);
    answers('First.');
    results.opened('c1', 's1', null);
    answers('Second.');
    expect(sent).toEqual([]);
    expect(store.results.undelivered()).toHaveLength(2);

    // A new server delivers them in the order they froze.
    busy.refused = null;
    new ChildResults(deps).check();
    expect(sent).toEqual([
      ['c1', 's1', `${FINISHED}\nFirst.`],
      ['c1', 's1', `${FINISHED}\nSecond.`],
    ]);
  });

  it('notes in the conversation of a parent that is gone that the result did not reach it, and sends nothing', () => {
    const { store, results, answers, sent, notes } = resulting();

    results.opened('c1', 's1', null);
    store.sessions.updateSession('s1', { state: 'ended', outcome: 'stopped' });
    answers('Done.');
    // A newer session replaced it.
    store.sessions.updateSession('s1', { outcome: null });
    store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 's2', startedAt: 2_000, currentAt: undefined as never, currents: undefined as never });
    results.opened('c1', 's1', null);
    answers('Again.');

    expect(sent).toEqual([]);
    expect(notes).toEqual([
      ['s1', 'The Codex session c1 finished; its result did not reach the Claude session.'],
      ['s1', 'The Codex session c1 finished; its result did not reach the Claude session.'],
    ]);
    expect(store.results.undelivered()).toEqual([]);
  });

  it('cuts a reply by its UTF-8 bytes, never inside a character', () => {
    const { results, sent, answers } = resulting();
    // Three bytes each, so the limit falls inside the last character it keeps whole.
    const long = '漢'.repeat(RESULT_REPLY_BYTES / 3 + 1);

    results.opened('c1', 's1', null);
    answers(long);
    expect(sent[0]![2]).toContain(`${FINISHED}\n${'漢'.repeat(Math.floor(RESULT_REPLY_BYTES / 3))}\n\n[The reply is cut here`);
  });

  it('fails a result whose message a restart left untyped, and opens none for a message already gone', () => {
    const { store, deps, results, clock, message, sent } = resulting();

    message('m1', 'open', null);
    results.opened('c1', 's1', 'm1');
    clock.now += 1_000;
    new ChildResults(deps).check();
    expect(sent).toEqual([['c1', 's1', '[from child Codex session c1] failed: The server restarted before it typed the message, so Volant Code did not send it.']]);

    results.opened('c1', 's1', 'gone');
    expect(store.results.allOpen()).toEqual([]);
  });

  it("gives no result to a parent whose turn failed, noting it instead, and notes a result's message that never reached the parent, letting the work item settle", () => {
    const { store, results, answers, sent, notes, settles } = resulting();

    store.sessions.updateSession('s1', { state: 'failed', stateDetail: 'boom' });
    results.opened('c1', 's1', null);
    answers('Done.');
    expect(sent).toEqual([]);
    expect(notes).toEqual([['s1', 'The Codex session c1 finished; its result did not reach the Claude session.']]);

    store.sessions.updateSession('s1', { state: 'idle', stateDetail: null });
    results.opened('c1', 's1', null);
    answers('Again.');
    expect(sent).toHaveLength(1);
    expect(store.results.pending('s1')).toBe(false);
    results.lost({ id: 'm-1', sessionId: 's1', fromSession: 'c1' } as never, 'Session ended.');
    expect(notes.at(-1)).toEqual(['s1', 'The Codex session c1 finished; its result did not reach the Claude session. Session ended.']);
    expect(settles).toEqual([1]);
  });

  it('delivers results in the order they froze when a delivery runs the check again, as the conversation does', () => {
    const { results, deps, busy, answers, sent } = resulting();
    const message = deps.message;

    busy.refused = 'Busy.';
    results.opened('c1', 's1', null);
    answers('First.');
    results.opened('c1', 's1', null);
    answers('Second.');
    busy.refused = null;
    // The conversation stores the message, and its change runs the check, before the message joins the input queue.
    deps.message = (from, to, text) => {
      results.check();
      return message(from, to, text);
    };
    results.check();
    expect(sent.map((one) => one[2])).toEqual([`${FINISHED}\nFirst.`, `${FINISHED}\nSecond.`]);
  });

  it("pushes the stop of a later turn by the operator after the parent stopped the child while it was idle", () => {
    const { store, results, clock, sent } = resulting();

    results.stoppedByParent('c1');
    store.sessions.updateSession('c1', { state: 'ended', outcome: 'stopped', stateAt: clock.now });
    results.check();

    clock.now += 10;
    store.sessions.updateSession('c1', { state: 'running', outcome: null, stateAt: clock.now });
    results.opened('c1', 's1', null);
    clock.now += 10;
    store.sessions.updateSession('c1', { state: 'ended', outcome: 'stopped', stateAt: clock.now });
    results.check();
    expect(sent).toEqual([['c1', 's1', '[from child Codex session c1] stopped by the operator']]);
  });

  it("pushes the operator's stop of a later turn after a parent's stop whose result ended on a lost message", () => {
    const { store, results, clock, message, sent } = resulting();

    message('m1', 'sent', clock.now);
    results.opened('c1', 's1', 'm1');
    results.stoppedByParent('c1');
    results.lost(store.conversations.message('m1')!, 'The session ended.');

    clock.now += 10;
    store.sessions.updateSession('c1', { state: 'running', outcome: null, stateAt: clock.now });
    results.opened('c1', 's1', null);
    clock.now += 10;
    store.sessions.updateSession('c1', { state: 'ended', outcome: 'stopped', stateAt: clock.now });
    results.check();
    expect(sent.map((one) => one[2])).toEqual(['[from child Codex session c1] failed: The message did not reach the session: The session ended.', '[from child Codex session c1] stopped by the operator']);
  });

  it("pushes a stopped result when the parent's stop did not end the child, which then finished", () => {
    const { results, sent, answers } = resulting();

    results.opened('c1', 's1', null);
    results.stoppedByParent('c1');
    answers('Finished anyway.');
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\nFinished anyway.`]]);
  });

  it('ends the result with a reply that asks in lettered questions, since a child asks its parent, even on a question card stored before', () => {
    const { store, results, clock, reply, turn, settled, sent } = resulting();
    const asks = 'Which port? {#port}\n   - A) 8765 (recommended) — the default.\n   - B) 9000 — free on CI.';

    results.opened('c1', 's1', null);
    turn('running');
    reply(asks);
    clock.now = 200;
    store.sessions.updateSession('c1', { state: 'idle', stateAt: clock.now, stateDetail: QUESTION_CARD });
    results.check();
    settled();
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\n${asks}`]]);
  });

  it("keeps the reply and artifacts of the span's turn though the operator starts another turn before the result freezes", () => {
    const { store, results, clock, reply, turn, settled, sent } = resulting();

    results.opened('c1', 's1', null);
    turn('running');
    reply('The review.');
    clock.now = 200;
    turn('idle');
    results.check();

    // Within the settle time the operator asks something else, which the child answers.
    clock.now += 500;
    store.conversations.addMessage({ id: 'op1', sessionId: 'c1', workItemId: 1, at: clock.now, origin: 'typed', text: 'And the docs?', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: 'op1', pastedAt: clock.now });
    turn('running');
    results.announced('c1', 'D:/acme/.wip/docs.md');
    reply('The docs are fine.');
    results.check();
    settled();
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\nThe review.`]]);
  });

  it('redacts a credential from the reply, the long-reply file and a failure', () => {
    const { store, results, files, message, sent, answers } = resulting();
    const token = `vsc_${'a'.repeat(43)}`;

    results.opened('c1', 's1', null);
    answers(`Output: ${token}`);
    expect(sent[0]![2]).not.toContain(token);
    results.opened('c1', 's1', null);
    answers(`${'x'.repeat(RESULT_REPLY_BYTES)} ${token}`);
    expect([...files.values()].join('')).not.toContain(token);
    message('m9', 'open', null);
    results.opened('c1', 's1', 'm9');
    results.lost(store.conversations.message('m9')!, `It said ${token}`);
    expect(sent.map((one) => one[2]).join('')).not.toContain(token);
  });

  it("settles the parent's work item once its stop ended the child and closed the result", () => {
    const { store, results, clock, settles, sent } = resulting();

    results.opened('c1', 's1', null);
    store.sessions.updateSession('c1', { state: 'running', stateAt: clock.now });
    results.stoppedByParent('c1');
    store.sessions.updateSession('c1', { state: 'ended', outcome: 'stopped', stateAt: clock.now });
    results.check();
    expect([sent, settles]).toEqual([[], [1]]);
  });

  it("takes an artifact the turn's reply announces after the turn ended, and keeps a follow-up whose transcript time is rounded down out", () => {
    const { store, results, clock, reply, turn, settled, sent } = resulting();

    results.opened('c1', 's1', null);
    turn('running');
    clock.now = 200_200;
    turn('idle');
    results.check();
    // The final reply and its artifact are read late.
    reply('The review.');
    results.announced('c1', 'D:/acme/.wip/review.md');
    // The operator's follow-up, typed after the end, which its transcript dates to the whole second before it.
    clock.now = 200_700;
    store.conversations.addMessage({ id: 'op1', sessionId: 'c1', workItemId: 1, at: 200_000, origin: 'typed', text: 'And the docs?', transcriptUuid: 'op1', provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: 'op1', pastedAt: 200_700 });
    turn('running');
    results.announced('c1', 'D:/acme/.wip/docs.md');
    reply('The docs are fine.');
    results.check();
    settled();
    expect(sent).toEqual([['c1', 's1', `${FINISHED}\nThe review.\n\nArtifacts:\n- D:/acme/.wip/review.md`]]);
  });
});

