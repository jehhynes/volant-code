import { describe, expect, it } from 'vitest';
import { timeline, awaitingReply, shownSpans, turnRows, workedFor } from '../timelineModel.js';
import { message, reply, session, artifact, startChapter, stageChapter, turnView, updateChapter } from '../../test/pageFixtures.js';

describe('the timeline model', () => {

  it('shows each reply in its place, leaves out withdrawn items and replies that are only a state, places artifacts by time, and waits for a reply only while the session works', () => {
    const items = [message('m1', 1), reply('r1', 2), reply('r2', 3), reply('gone', 3, { withdrawn: true }), reply('state', 3, { opening: '' }), message('m2', 4)];
    const entries = timeline(items, [artifact('chat/a.md', 'markdown', 'md')]);

    expect(entries.map((entry) => (entry.type === 'artifact' ? entry.artifact.path : entry.item.id))).toEqual(['m1', 'r1', 'r2', 'm2', 'chat/a.md']);
    expect(awaitingReply(items, session({ state: 'running' }))).toBe(true);
    expect(awaitingReply(items, session({ state: 'idle' }))).toBe(false);
    expect(awaitingReply([...items, reply('r3', 5, { answers: 'm2' })], session({ state: 'running' }))).toBe(false);
  });

  it('places an artifact at the later of its last write and its latest announcement, so a file written long ago shows where a reply named it', () => {
    const items = [message('m1', 10), reply('r1', 20), message('m2', 30)];
    const old = { ...artifact('chat/old.md', 'markdown', 'md'), updatedAt: 1, announcedAt: 1_025 };
    const order = (list: Parameters<typeof timeline>[1]) => timeline(items, list).map((entry) => (entry.type === 'artifact' ? entry.artifact.path : entry.item.id));

    expect(order([old])).toEqual(['m1', 'r1', 'chat/old.md', 'm2']);
    // Never announced since, it is older than every item shown, so it shows nowhere.
    const { announcedAt: _announced, ...unannounced } = old;

    expect(order([unannounced])).toEqual(['m1', 'r1', 'm2']);
  });

  describe("each turn's fold (turnRows)", () => {
    const update = (id: string, at: number, extra: Parameters<typeof reply>[2] = {}) => reply(id, at, { kind: 'aside', ...extra });
    /** The rows drawn, a fold as `[<turn ID>: <updates it holds>]`. */
    const rows = (items: Parameters<typeof timeline>[0], turns: Parameters<typeof turnRows>[1], artifacts: Parameters<typeof timeline>[1] = []) =>
      turnRows(timeline(items, artifacts), turns).map((row) => (row.type === 'turn' ? `[${row.fold.turn.id}:${[...row.fold.updates.keys()].join(' ')}]` : row.entry.type === 'artifact' ? row.entry.artifact.path : row.entry.item.id));

    it("places a finished turn's fold right after its message, holding its updates, with its final reply after it", () => {
      const turn = turnView('m1', [startChapter('m1', 3), updateChapter('a1', 4), updateChapter('a2', 0)], { finalReplyId: 'r1' });

      expect(rows([message('m1', 1), update('a1', 2), update('a2', 3), reply('r1', 4)], [turn])).toEqual(['m1', '[m1:a1 a2]', 'r1']);
      // A fold of its Start calls alone holds no update.
      expect(rows([message('m1', 1), reply('r1', 4)], [turnView('m1', [startChapter('m1', 7)], { finalReplyId: 'r1' })])).toEqual(['m1', '[m1:]', 'r1']);
    });

    it('keeps questions, notes, artifacts and full-weight replies mid-turn after the fold, in their order', () => {
      const asks = update('q1', 3, { opening: 'One thing.\n\n1. **Scope.** Fix the callers now? {#other-callers}\n   - A) Yes (recommended) — one commit.\n   - B) No — later.' });
      const items = [message('m1', 1), update('a1', 2), asks, reply('n1', 4, { kind: 'note' }), update('a2', 5), reply('mid', 6), update('a3', 7), reply('r1', 9)];
      const written = { ...artifact('chat/a.md', 'markdown', 'md'), updatedAt: 1_004, announcedAt: 1_004 };
      const turn = turnView('m1', [updateChapter('a1', 2), updateChapter('a2', 3), updateChapter('a3', 1)], { finalReplyId: 'r1' });

      expect(rows(items, [turn], [written])).toEqual(['m1', '[m1:a1 a2 a3]', 'q1', 'n1', 'chat/a.md', 'mid', 'r1']);
    });

    it("holds a running turn's chapters before its newest, whose update keeps its place, or shows under the fold before a newest stage report", () => {
      const items = [message('m1', 1), update('a1', 2), update('a2', 3)];

      expect(rows(items, [turnView('m1', [startChapter('m1', 3), updateChapter('a1', 2), updateChapter('a2', 0)], { finished: false })])).toEqual(['m1', '[m1:a1]', 'a2']);
      // Before its first update, its fold is its Start calls; with no calls, it has none.
      expect(rows([message('m1', 1)], [turnView('m1', [startChapter('m1', 12)], { finished: false })])).toEqual(['m1', '[m1:]']);
      expect(rows([message('m1', 1), update('a1', 2)], [turnView('m1', [updateChapter('a1', 0)], { finished: false })])).toEqual(['m1', 'a1']);

      // A newest stage report shows under the fold, after the update right before it, which leaves its place to show there.
      const newest = (chapters: ReturnType<typeof updateChapter>[]) => {
        const [, fold, ...rest] = turnRows(timeline([message('m1', 1), update('a0', 2), update('a1', 3)], []), [turnView('m1', chapters, { finished: false })]);

        return fold?.type === 'turn' ? [fold.fold.chapters.map((chapter) => chapter.id), fold.fold.newest.map((chapter) => chapter.id), [...fold.fold.updates.keys()], rest.length] : null;
      };

      expect(newest([updateChapter('a0', 0), updateChapter('a1', 0), stageChapter('st1', '2/3 tests', 0)])).toEqual([['chapter:a0'], ['chapter:a1', 'chapter:st1'], ['a0', 'a1'], 0]);
      expect(newest([updateChapter('a0', 0), stageChapter('st0', '1/3 plan', 0), updateChapter('a1', 0)])).toEqual([['chapter:a0', 'chapter:st0'], [], ['a0'], 1]);
    });

    it('places the fold of a turn whose message is on an earlier page before its first entry here', () => {
      const first = turnView('m0', [updateChapter('a1', 2), updateChapter('a2', 1)], { finalReplyId: 'r1' });
      const second = turnView('m1', [startChapter('m1', 4)], { finalReplyId: 'r2' });

      expect(rows([update('a2', 3), reply('r1', 4), message('m1', 5), reply('r2', 6)], [first, second])).toEqual(['[m0:a2]', 'r1', 'm1', '[m1:]', 'r2']);
      // A first entry no turn names still takes the turn whose message is not here.
      expect(rows([reply('n1', 2, { kind: 'note' }), update('a2', 3), reply('r1', 4)], [first])).toEqual(['[m0:a2]', 'n1', 'r1']);
    });

    it('takes the leading turn by the entries it names or its start, never an older turn the page holds after it', () => {
      const first = turnView('m0', [updateChapter('a1', 2), updateChapter('a2', 1)], { finalReplyId: 'r1' });
      const older = turnView('mx', [updateChapter('ax', 5)], { totals: { ...first.totals, from: 500 } });

      // The page starts on a note; a later entry names the turn.
      expect(rows([reply('n1', 2, { kind: 'note' }), update('a2', 3), reply('r1', 4)], [first, older])).toEqual(['[m0:a2]', 'n1', 'r1']);
      // No entry names it: the newest turn that started before the first entry.
      expect(rows([reply('n1', 2, { kind: 'note' })], [first, older])).toEqual(['[m0:]', 'n1']);
    });

    it('folds nothing of a turn with no chapters, or one the server has not sent chapters for, such as a message just sent', () => {
      expect(rows([message('m1', 1), reply('r1', 2)], [turnView('m1', [], { finalReplyId: 'r1' })])).toEqual(['m1', 'r1']);
      expect(rows([message('m1', 1), update('a1', 2), reply('r1', 3), message('m2', 4), update('b1', 5)], [turnView('m1', [updateChapter('a1', 1)], { finalReplyId: 'r1' })])).toEqual(['m1', '[m1:a1]', 'r1', 'm2', 'b1']);
    });

    it("keeps folding a turn's later updates past a message with no turn of its own, such as an unconfirmed one", () => {
      const items = [message('m1', 1), update('a1', 2), message('m2', 3, { delivery: 'unconfirmed' }), update('a2', 4), update('a3', 5)];
      const turn = turnView('m1', [updateChapter('a1', 1), updateChapter('a2', 1), updateChapter('a3', 0)], { finished: false });

      expect(rows(items, [turn])).toEqual(['m1', '[m1:a1 a2]', 'm2', 'a3']);
    });

    it('says how long a turn worked in its largest units', () => {
      expect([workedFor(400), workedFor(45_000), workedFor(12 * 60_000), workedFor(65 * 60_000)]).toEqual(['0s', '45s', '12m', '1h 5m']);
    });

    it('leaves out an update with no text, which shows nothing', () => {
      const items = [message('m1', 1), update('empty', 11, { opening: ' ' }), update('a1', 12), reply('r1', 20)];

      expect(timeline(items, []).map((entry) => (entry.type === 'artifact' ? entry.artifact.path : entry.item.id))).toEqual(['m1', 'a1', 'r1']);
    });

    it('keeps an artifact that an empty first update announced', () => {
      const items = [update('empty', 11, { opening: '' }), reply('r1', 20)];
      const announced = { ...artifact('chat/a.md', 'markdown', 'md'), updatedAt: 1_011, announcedAt: 1_011 };

      expect(timeline(items, [announced]).map((entry) => (entry.type === 'artifact' ? entry.artifact.path : entry.item.id))).toEqual(['chat/a.md', 'r1']);
    });
  });
});

import { showing, message as earlierMessage, artifact as earlierArtifact } from './timelineFixtures.js';

describe("an earlier session's artifacts", () => {
  it("bounds a session's artifacts by when it was the work item's session", () => {
    expect(shownSpans(showing('e1'))).toEqual([{ from: 100, to: 200 }]);
    expect(shownSpans(showing('e2'))).toEqual([{ from: 200, to: 300 }]);
    expect(shownSpans(showing(null))).toEqual([{ from: 300 }]);
  });

  it('gives no bound for a session the entry does not list', () => {
    expect(shownSpans(showing('gone'))).toBeNull();
  });

  it('shows an artifact only in the session current when it was last written', () => {
    const items = [earlierMessage('m1', 110), earlierMessage('m2', 150)];
    const artifacts = [earlierArtifact('chat/setup.md', 180), earlierArtifact('chat/review.md', 320), earlierArtifact('chat/edge.md', 200)];
    const paths = (spans: Parameters<typeof timeline>[2]) => timeline(items, artifacts, spans).flatMap((entry) => (entry.type === 'artifact' ? [entry.artifact.path] : []));

    // Written after the earlier session's last message but before the next session started: still the earlier session's.
    expect(paths(shownSpans(showing('e1')))).toEqual(['chat/setup.md']);
    expect(paths(null)).toEqual(['chat/setup.md', 'chat/edge.md', 'chat/review.md']);
  });

  it('credits an artifact written after a reply resumed an older session to that session, not the newer one that started before it', () => {
    // e1 ran 100–200, e2 200–300, s from 300 until a reply picked e1 at 400; e1 is current again.
    const picked = { e1: [{ from: 100, to: 200 }, { from: 400 }], s: [{ from: 300, to: 400 }] };
    const items = [earlierMessage('m1', 110), earlierMessage('m2', 400)];
    const artifacts = [earlierArtifact('chat/first.md', 150), earlierArtifact('chat/newer.md', 350), earlierArtifact('chat/resumed.md', 450)];
    const paths = (shown: string | null) => timeline(items, artifacts, shownSpans(showing(shown, picked))).flatMap((entry) => (entry.type === 'artifact' ? [entry.artifact.path] : []));

    expect(paths('e1')).toEqual(['chat/first.md', 'chat/resumed.md']);
    expect(paths(null)).toEqual(['chat/newer.md']);
  });
});
