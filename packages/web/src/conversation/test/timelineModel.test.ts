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
      turnRows(timeline(items, artifacts), turns).map((row) => (row.type === 'turn' ? `[${row.fold.turn.id}:${[...row.fold.updates.keys()].join(' ')}]` : row.type === 'stage' ? `<${row.chapter.id}>` : row.type === 'calls' ? `{${row.chapter.id} ${row.chapter.count}}` : row.entry.type === 'artifact' ? row.entry.artifact.path : row.entry.item.id));

    it("puts a running turn's calls right after its message, update or stage report, and in the fold once it ends", () => {
      const chapters = [startChapter('m1', 1), updateChapter('a1', 2), stageChapter('st1', 'testing', 3, 1_003), updateChapter('a2', 0)];
      const items = [message('m1', 1), update('a1', 2), reply('n1', 2, { kind: 'note' }), update('a2', 4)];

      expect(rows(items, [turnView('m1', chapters, { finished: false, live: 4 })])).toEqual(['m1', '{chapter:m1:start 1}', 'a1', '{chapter:a1 2}', 'n1', '<chapter:st1>', '{chapter:st1 3}', 'a2']);
      // On a page that starts mid-turn, only those of what it shows.
      expect(rows(items.slice(3), [turnView('m1', chapters, { finished: false, live: 4 })])).toEqual(['a2']);
      expect(rows(items, [turnView('m1', chapters)])).toEqual(['m1', '[m1:a1 a2]', 'n1']);
    });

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

    it("folds a finished turn's work between agents into the chapter it came in, and leaves in view what the operator has to see", () => {
      const from = (id: string, ord: number, line: string, extra: Parameters<typeof message>[2] = {}) => message(id, ord, { text: `${line}\nText.`, fromSession: 'c1', sender: { name: 'Finder', workItemId: 1 }, ...extra });
      const DONE = '[from child Codex session c1] finished:';
      const did = (id: string, ord: number) => reply(id, ord, { kind: 'note', opening: 'Started a Codex session, c1:\nFind it.' });
      const between = (items: Parameters<typeof timeline>[0], turns: Parameters<typeof turnRows>[1]) =>
        turnRows(timeline(items, []), turns).map((row) => (row.type === 'turn' ? Object.fromEntries([...row.fold.activity].map(([id, some]) => [id.replace('chapter:', ''), some.map((entry) => (entry.type === 'artifact' ? '' : entry.item.id)).join(' ')])) : row.type === 'entry' && row.entry.type !== 'artifact' ? row.entry.item.id : row.type));
      const chapters = () => [startChapter('m1', 3), updateChapter('a1', 4, 1_002), { ...stageChapter('st1', 'x', 0), from: 1_004, to: 1_004 }, updateChapter('a2', 0, 1_005)];
      const items = [message('m1', 1), did('n1', 1.5), update('a1', 2), did('n2', 3), did('n3', 4), update('a2', 5), did('n4', 6), reply('i1', 7, { kind: 'note', opening: 'Interrupted.' }), reply('r1', 8)];

      expect(between(items, [turnView('m1', chapters(), { finalReplyId: 'r1' })])).toEqual(['m1', { 'm1:start': 'n1', a1: 'n2', st1: 'n3', a2: 'n4' }, 'i1', 'r1']);
      // The page starts in the turn: the chapter its first entry falls in.
      expect(between(items.slice(3), [turnView('m1', chapters(), { finalReplyId: 'r1', totals: { ...turnView('m1', []).totals, from: 900 } })])).toEqual([{ a1: 'n2', st1: 'n3', a2: 'n4' }, 'i1', 'r1']);
      // A result that started its turn is in its fold, with no calls too.
      expect(between([from('m1', 1, DONE), reply('r1', 2)], [turnView('m1', [], { finalReplyId: 'r1' })])).toEqual([{ 'm1:start': 'm1' }, 'r1']);
      // While its turn runs, and with no turns from the server, each is in its place.
      expect(between([from('m1', 1, DONE), did('n1', 2)], [turnView('m1', [], { finished: false, live: 0 })])).toEqual(['m1', 'n1']);
      expect(between([from('m1', 1, DONE), did('n1', 2)], [])).toEqual(['m1', 'n1']);
      // A failure, a parent's message, Volant Code's and one not delivered stay in view.
      for (const seen of [from('m1', 1, '[from child Codex session c1] failed: gone'), from('m1', 1, '[from parent Claude session s9]'), from('m1', 1, '[from Volant Code]'), from('m1', 1, DONE, { provisional: true }), from('m1', 1, DONE, { delivery: 'unconfirmed' })]) {
        expect(between([seen, reply('r1', 2)], [turnView('m1', [], { finalReplyId: 'r1' })])).toEqual(['m1', 'r1']);
      }
    });

    it('leaves a running turn in place, its stage reports among its updates, and folds only what is settled', () => {
      const items = [message('m1', 1), update('a1', 2), update('a2', 4), reply('n1', 6, { kind: 'note' })];
      const at = (id: string, ord: number) => ({ ...stageChapter(id, '2/3 tests', 0), from: 1_000 + ord, to: 1_000 + ord });
      const live = [updateChapter('a1', 0), at('st1', 3), updateChapter('a2', 0), at('st2', 5), at('st3', 7)];
      const all = ['m1', 'a1', '<chapter:st1>', 'a2', '<chapter:st2>', 'n1', '<chapter:st3>'];

      expect(rows(items, [turnView('m1', live, { finished: false, live: 5 })])).toEqual(all);
      // An older server does not say how many stay: all do.
      expect(rows(items, [turnView('m1', live, { finished: false })])).toEqual(all);
      // Background work went on with a turn that had ended: what was settled stays folded.
      expect(rows(items, [turnView('m1', live, { finished: false, live: 2 })])).toEqual(['m1', '[m1:a1 a2]', '<chapter:st2>', 'n1', '<chapter:st3>']);
      // The operator's message mid-turn folds nothing, and comes after all of the turn before it.
      expect(rows([...items, message('m2', 8), update('b1', 9)], [turnView('m1', live, { finished: false, live: 5 }), turnView('m2', [updateChapter('b1', 0)], { finished: false, live: 1 })])).toEqual([...all, 'm2', 'b1']);
      // Of a turn begun on an earlier page, only the stage reports from its first entry here on.
      expect(rows(items.slice(2), [turnView('m1', live, { finished: false, live: 5, totals: { ...turnView('m1', live).totals, from: 900 } })])).toEqual(['a2', '<chapter:st2>', 'n1', '<chapter:st3>']);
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
      const items = [message('m1', 1), update('a1', 2), message('m2', 3, { delivery: 'unconfirmed' }), update('a2', 4), reply('r1', 5)];

      expect(rows(items, [turnView('m1', [updateChapter('a1', 1), updateChapter('a2', 1)], { finalReplyId: 'r1' })])).toEqual(['m1', '[m1:a1 a2]', 'm2', 'r1']);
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
