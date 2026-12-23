import { describe, expect, it } from 'vitest';
import { chapterCalls, turnChapters } from '../chapters.js';
import type { ChapterCount, ChapterEntry, StageReport } from '../chapters.js';
import type { RecordCall } from '../../contract/conversation.js';

// Each item's native ID is its own ID with `n-` before it, so a call's `after` names its entry as a harness would.
const message = (id: string, at: number): ChapterEntry => ({ id, type: 'message', at, native: [`n-${id}`], withdrawn: false });
const reply = (id: string, at: number, kind: 'reply' | 'aside' | 'note' = 'reply', opening = `${id} text`): ChapterEntry => ({ id, type: 'reply', at, native: [`n-${id}`], withdrawn: false, kind, opening });
const update = (id: string, at: number): ChapterEntry => reply(id, at, 'aside');
const stage = (id: string, at: number, headline = `${id} headline`): StageReport => ({ id, at, headline });
const QUESTION = '1. **Port.** Which port should it use? {#port}\n   - A) 3000\n   - B) 8080';
/** `count` calls after `after`'s entry, timed from `at` on. */
const calls = (after: string, count: number, at: number): RecordCall[] => Array.from({ length: count }, (_, index) => ({ after: `n-${after}`, at: at + index, label: `${after} ${index}` }));
const report = (after: string, at: number): RecordCall => ({ after: `n-${after}`, at, label: '', stage: true });

/** Each turn's chapters as `marker kind:id count`. */
function outline(turns: ReturnType<typeof turnChapters>): string[][] {
  return turns.map((turn) => turn.chapters.map((one) => `${one.marker.kind === 'start' ? 'start' : one.marker.kind === 'update' ? `update:${one.marker.replyId}` : `stage:${one.marker.stateId}`} ${one.count}`));
}

/** The turns with each finished turn counted from `read`, as the server stores them once it ends. */
function counted(items: readonly ChapterEntry[], stages: readonly StageReport[], read: readonly RecordCall[], inTurn = false): ReturnType<typeof turnChapters> {
  const counts = new Map<string, ChapterCount[]>();

  for (const turn of turnChapters(items, stages, new Map(), inTurn)) {
    if (turn.finished) counts.set(turn.id, [...chapterCalls(turn, read)].map(([id, own]) => ({ id, count: own.length, lastAt: own.at(-1)!.at })));
  }

  return turnChapters(items, stages, counts, inTurn);
}

describe('turnChapters', () => {
  it('gives a turn with no updates one Start chapter of its calls, and its totals from its message to its final reply', () => {
    const turns = counted([message('m1', 100), reply('r1', 160)], [], calls('m1', 3, 110));

    expect(turns).toEqual([
      {
        id: 'm1',
        messageId: 'm1',
        itemIds: ['m1', 'r1'],
        native: new Map([
          ['n-m1', 'm1'],
          ['n-r1', 'r1'],
        ]),
        chapters: [{ id: 'chapter:m1:start', marker: { kind: 'start' }, count: 3, from: 100, to: 160 }],
        totals: { updates: 0, calls: 3, from: 100, to: 160 },
        finished: true,
        live: 0,
        finalReplyId: 'r1',
      },
    ]);
  });

  it('heads the calls after each update with it, keeps the calls before the first in Start, and shows an update with no call as a row', () => {
    const items = [message('m1', 100), update('u1', 120), update('u2', 140), update('u3', 150), reply('r1', 200)];
    const turns = counted(items, [], [...calls('m1', 2, 101), ...calls('u1', 4, 121), ...calls('u3', 1, 151)]);

    expect(outline(turns)).toEqual([['start 2', 'update:u1 4', 'update:u2 0', 'update:u3 1']]);
    expect(turns[0]!.chapters.map((one) => one.id)).toEqual(['chapter:m1:start', 'chapter:u1', 'chapter:u2', 'chapter:u3']);
    expect(turns[0]!.chapters[2]).toMatchObject({ from: 140, to: 140 });
    expect(turns[0]!.totals).toEqual({ updates: 3, calls: 7, from: 100, to: 200 });
  });

  it("heads the calls after a stage report's own call with it, up to the next update, and keeps the calls of a later entry there", () => {
    // The report came after u1 was written; the calls after mid, a full reply, stay in its chapter.
    const items = [message('m1', 100), update('u1', 120), reply('mid', 160), update('u2', 180), reply('r1', 300)];
    const read = [...calls('u1', 2, 121), report('u1', 130), ...calls('u1', 3, 141), ...calls('mid', 1, 161), ...calls('u2', 1, 181)];
    const turns = counted(items, [stage('st1', 135, '2/3 writing tests')], read);

    expect(outline(turns)).toEqual([['update:u1 2', 'stage:st1 4', 'update:u2 1']]);
    expect(turns[0]!.chapters[1]).toMatchObject({ id: 'chapter:st1', marker: { kind: 'stage', stateId: 'st1', headline: '2/3 writing tests' }, from: 135, to: 180 });
    expect(turns[0]!.totals).toMatchObject({ updates: 3, calls: 7 });
  });

  it('shows a stage report whose call heads no calls as a row, also one stored after its turn ended, and gives a report call with no report left no chapter', () => {
    const items = [message('m1', 100), update('u1', 120), reply('r1', 200), message('m2', 300)];
    // A closing report after the final text, stored after the reply; its calls count in the chapter before the final reply.
    const read = [...calls('u1', 2, 121), report('u1', 140), report('r1', 205), ...calls('r1', 1, 206), report('r1', 207)];
    const turns = counted(items, [stage('before-final', 140), stage('late', 213)], read, true);

    expect(outline(turns)).toEqual([['update:u1 2', 'stage:before-final 0', 'stage:late 1'], []]);
    expect(turns[0]!.finalReplyId).toBe('r1');
    expect(turns[0]!.totals.updates).toBe(3);
  });

  it('counts a call once when two messages sent together share a native ID, in the later one\'s turn', () => {
    // Claude gives messages sent as one prompt one transcript entry.
    const first: ChapterEntry = { ...message('m1', 100), native: ['shared'] };
    const second: ChapterEntry = { ...message('m2', 101), native: ['shared'] };
    const turns = counted([first, second, reply('r1', 200)], [], [{ after: 'shared', at: 150, label: 'Bash: a' }]);

    expect(outline(turns)).toEqual([[], ['start 1']]);
    expect(turns.map((turn) => turn.totals.calls)).toEqual([0, 1]);
  });

  it('takes as final reply a text that went on only to report calls, marked progress, with those calls in the last chapter before it', () => {
    const items = [message('m1', 100), update('u1', 120), update('closing', 200)];
    const turns = counted(items, [], [...calls('u1', 2, 121), ...calls('closing', 1, 201)]);

    expect(turns[0]!.finalReplyId).toBe('closing');
    expect(outline(turns)).toEqual([['update:u1 3']]);
    expect(turns[0]!.totals).toMatchObject({ updates: 1, to: 200 });
  });

  it('starts a new display turn at a message that joins a running turn, and continues one a task notification started', () => {
    // m2 arrived while the turn ran; the task notification's turn has no message, so its update and calls stay in m2's turn.
    const items = [message('m1', 100), update('u1', 110), message('m2', 120), update('u2', 130), reply('r2', 140), update('notified', 150), reply('r3', 160)];
    const turns = counted(items, [], [...calls('u1', 2, 111), ...calls('m2', 1, 121), ...calls('u2', 1, 131), ...calls('notified', 3, 151)]);

    expect(turns.map((turn) => [turn.id, turn.finished, turn.finalReplyId])).toEqual([
      ['m1', true, 'u1'],
      ['m2', true, 'r3'],
    ]);
    // m1's turn ended in an update, its last visible reply, which is its final reply: its calls count in its Start chapter.
    expect(outline(turns)).toEqual([['start 2'], ['start 1', 'update:u2 1', 'update:notified 3']]);
    expect(turns[1]!.itemIds).toEqual(['m2', 'u2', 'r2', 'notified', 'r3']);
  });

  it('gives a turn whose last visible reply asks a question no final reply, and keeps questions, notes and full replies mid-turn out of the chapters', () => {
    const items = [message('m1', 100), update('u1', 110), reply('mid', 120), reply('note', 125, 'note'), reply('asks', 130, 'aside', QUESTION)];
    const turns = counted(items, [], [...calls('u1', 1, 111), ...calls('mid', 2, 121), ...calls('note', 1, 126)]);

    expect(turns[0]!.finalReplyId).toBeNull();
    // The calls after the full reply and the note stay in the chapter before them; the question is no update.
    expect(outline(turns)).toEqual([['update:u1 4']]);
    expect(turns[0]!.totals).toMatchObject({ updates: 1, calls: 4, to: 126 });
  });

  it("reads a child's question lines as plain text, so its asking update folds and its asking last reply is its final reply", () => {
    const items = [message('m1', 100), reply('q1', 110, 'aside', QUESTION), reply('q2', 130, 'aside', QUESTION)];
    const [turn] = turnChapters(items, [], new Map(), false, true);

    expect(turn!.finalReplyId).toBe('q2');
    expect(outline([turn!])).toEqual([['update:q1 0']]);
  });

  it("times each chapter from its marker to the next chapter's, the last to the turn's end, whatever its calls' times", () => {
    // Calls timed at their start: the two parallel calls of Start share one time.
    const items = [message('m1', 100), update('u1', 130), reply('r1', 200)];
    const read = [...calls('m1', 1, 101), ...calls('m1', 1, 101), ...calls('u1', 1, 131), report('u1', 160), ...calls('u1', 1, 161)];
    const turns = counted(items, [stage('st1', 160)], read);

    expect(turns[0]!.chapters.map(({ id, from, to }) => `${id} ${from}-${to}`)).toEqual(['chapter:m1:start 100-130', 'chapter:u1 130-160', 'chapter:st1 160-200']);
    expect(turns[0]!.totals).toMatchObject({ from: 100, to: 200 });

    // A stage report after the final reply ends the chapter before it at the turn's end.
    const late = counted([message('m1', 100), update('u1', 130), reply('r1', 200)], [stage('st1', 350)], [...calls('u1', 2, 131), report('r1', 350)]);

    expect(late[0]!.chapters.map(({ id, from, to }) => `${id} ${from}-${to}`)).toEqual(['chapter:u1 130-200', 'chapter:st1 350-350']);
  });

  it("gives an interrupted turn no final reply and its duration to its last call, and a running turn's markers no counts", () => {
    const interrupted = counted([message('m1', 100), update('u1', 110)], [], [...calls('m1', 1, 101), ...calls('u1', 3, 111)]);

    expect(interrupted[0]).toMatchObject({ finished: true, finalReplyId: 'u1', totals: { to: 110 } });

    const failed = counted([message('m1', 100)], [], calls('m1', 2, 149));

    expect(failed[0]).toMatchObject({ finished: true, finalReplyId: null, totals: { updates: 0, calls: 2, from: 100, to: 150 } });

    const running = counted([message('m1', 100), update('u1', 110)], [stage('st1', 120)], [...calls('m1', 1, 101), ...calls('u1', 2, 111)], true);

    expect(running[0]).toMatchObject({ finished: false, finalReplyId: null, totals: { updates: 2, calls: 0, from: 100, to: 110 } });
    expect(outline(running)).toEqual([['update:u1 0', 'stage:st1 0']]);
  });

  it('finishes every turn but the last of a session in a turn, and a turn with no calls and no updates has no chapters', () => {
    const turns = turnChapters([message('m1', 100), reply('r1', 110), message('m2', 120)], [], new Map(), true);

    expect(turns.map((turn) => [turn.finished, turn.chapters.length])).toEqual([
      [true, 0],
      [false, 0],
    ]);
  });

  it('keeps the calls before the first update in place too, until something before them settles', () => {
    const start = new Map([['m1', [{ id: 'chapter:m1:start', count: 2, lastAt: 110 }]]]);
    const live = (items: readonly ChapterEntry[], turnAt: number) => turnChapters(items, [], start, true, false, turnAt).map((turn) => [turn.chapters.length, turn.live]);

    expect(live([message('m1', 100)], 100)).toEqual([[1, 1]]);
    expect(live([message('m1', 100), update('u1', 120)], 100)).toEqual([[2, 2]]);
    expect(live([message('m1', 100), update('u1', 120), update('u2', 140)], 130)).toEqual([[3, 1]]);
  });

  it("keeps a running turn's work live past a message that joins it, and settles what came before the turn or before a reply that ended one", () => {
    const run = (items: readonly ChapterEntry[], turnAt: number | null, stages: readonly StageReport[] = [], inTurn = true) => turnChapters(items, stages, new Map(), inTurn, false, turnAt).map((turn) => [turn.id, turn.finished, turn.live, turn.finalReplyId]);
    const joined = [message('m1', 100), update('u1', 110), message('m2', 120), update('u2', 130)];

    // m2 came mid-turn: nothing folds until the turn ends, then each display turn does.
    expect(run(joined, 101, [stage('st1', 115)])).toEqual([['m1', false, 2, null], ['m2', false, 1, null]]);
    expect(run(joined, 101, [], false)).toEqual([['m1', true, 0, 'u1'], ['m2', true, 0, 'u2']]);
    // Nor does work that no reply preceded: a stage report, or calls alone.
    const wordless = [message('m1', 100), message('m2', 120)];
    const calls = new Map([['m1', [{ id: 'chapter:m1:start', count: 2, lastAt: 110 }]]]);

    expect(run(wordless, 101, [stage('st1', 115)])).toEqual([['m1', false, 1, null], ['m2', false, 0, null]]);
    expect(run(wordless, 119, [stage('st1', 115)])).toEqual([['m1', true, 0, null], ['m2', false, 0, null]]);
    for (const [turnAt, live] of [[101, 1], [119, 0]] as const) expect(turnChapters(wordless, [], calls, true, false, turnAt)[0]).toMatchObject({ finished: live === 0, live });
    // The turn m1 started was interrupted, and m2 started another, before and after its line confirms it.
    expect(run(joined, 119)).toEqual([['m1', true, 0, 'u1'], ['m2', false, 1, null]]);
    expect(run([message('m1', 100), update('u1', 110), { ...message('m2', 120), pending: true }], 119)).toEqual([['m1', true, 0, 'u1']]);
    // Background work went on with a turn, under its old start, after a reply that ended it.
    const resumed = [message('m1', 100), update('u1', 110), reply('r1', 120)];

    expect(run(resumed, 101)).toEqual([['m1', true, 0, 'r1']]);
    expect(run([...resumed, update('u2', 130)], 101)).toEqual([['m1', false, 1, null]]);
    // Text still being written and a question end nothing.
    expect(run([message('m1', 100), update('u1', 110), { ...reply('r1', 120), provisional: true }], 101)).toEqual([['m1', false, 1, null]]);
    expect(run([message('m1', 100), update('u1', 110), reply('q1', 120, 'reply', QUESTION)], 101)).toEqual([['m1', false, 1, null]]);
  });

  it('starts no turn at a message the harness has not received, so the running turn neither finishes nor takes a final reply', () => {
    const held: ChapterEntry = { ...message('m2', 130), pending: true };
    const turns = turnChapters([message('m1', 100), update('u1', 110), held], [], new Map(), true);

    expect(turns.map((turn) => [turn.id, turn.finished, turn.finalReplyId, turn.itemIds])).toEqual([['m1', false, null, ['m1', 'u1', 'm2']]]);

    // Received, it starts the next turn and finishes this one.
    const received = turnChapters([message('m1', 100), update('u1', 110), message('m2', 130)], [], new Map(), true);

    expect(received.map((turn) => [turn.id, turn.finished, turn.finalReplyId])).toEqual([
      ['m1', true, 'u1'],
      ['m2', false, null],
    ]);
  });

  it('draws a page whose turn message was retained away as a turn of its kept items, named by its first', () => {
    const turns = turnChapters([update('u1', 110), reply('r1', 200), message('m2', 300)], [], new Map(), false);

    expect(turns.map((turn) => [turn.id, turn.messageId])).toEqual([
      ['u1', null],
      ['m2', 'm2'],
    ]);
    expect(outline(turns)).toEqual([['update:u1 0'], []]);
    expect(turns[0]!.totals.from).toBe(110);
  });

  it("matches a call to its entry by any of its native IDs, and leaves withdrawn items and other entries' calls out", () => {
    const lines: ChapterEntry = { ...update('u1', 110), native: ['api-1', 'line-1', 'line-2'] };
    const withdrawn: ChapterEntry = { ...update('screen', 115), withdrawn: true };
    const turns = counted([message('m1', 100), lines, withdrawn, reply('r1', 200)], [], [{ after: 'line-2', at: 111, label: 'a' }, { after: 'line-1', at: 112, label: 'b' }, ...calls('screen', 1, 116), ...calls('gone', 9, 50)]);

    expect(outline(turns)).toEqual([['update:u1 2']]);
  });
});

describe('chapterCalls', () => {
  it("lists each chapter's calls in record order and leaves the report's own call out", () => {
    const [turn] = turnChapters([message('m1', 100), update('u1', 120), reply('r1', 200)], [stage('st1', 130)], new Map(), false);
    const read = [...calls('m1', 1, 101), ...calls('u1', 1, 121), report('u1', 130), ...calls('u1', 2, 131)];

    expect(Object.fromEntries([...chapterCalls(turn!, read)].map(([id, own]) => [id, own.map((call) => call.label)]))).toEqual({
      'chapter:m1:start': ['m1 0'],
      'chapter:u1': ['u1 0'],
      'chapter:st1': ['u1 0', 'u1 1'],
    });
  });
});
