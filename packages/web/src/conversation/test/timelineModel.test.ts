import { describe, expect, it } from 'vitest';
import { timeline, awaitingReply, shownSpans, updateGroups } from '../timelineModel.js';
import { message, reply, session, artifact } from '../../test/pageFixtures.js';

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

  describe('groups of progress replies', () => {
    const update = (id: string, at: number, extra: Parameters<typeof reply>[2] = {}) => reply(id, at, { kind: 'aside', ...extra });
    const updates = (count: number, from = 1) => Array.from({ length: count }, (_, index) => update(`a${from + index}`, 10 + from + index));
    const groups = (items: Parameters<typeof timeline>[0], artifacts: Parameters<typeof timeline>[1] = []) => updateGroups(timeline(items, artifacts)).map((group) => `${group.ids.join(' ')}${group.earlier ? ' +latest' : ''}`);

    it('folds every update of a turn once a reply follows, where that hides at least two', () => {
      expect(groups([message('m1', 1), reply('r1', 20)])).toEqual([]);
      expect(groups([message('m1', 1), ...updates(1), reply('r1', 20)])).toEqual([]);
      expect(groups([message('m1', 1), ...updates(2), reply('r1', 20)])).toEqual(['a1 a2']);
      expect(groups([message('m1', 1), ...updates(3), reply('r1', 20)])).toEqual(['a1 a2 a3']);
    });

    it("keeps the newest update shown while it is the agent's latest message, in a running turn or one that ended with no reply", () => {
      expect(groups([message('m1', 1), ...updates(1)])).toEqual([]);
      expect(groups([message('m1', 1), ...updates(2)])).toEqual([]);
      expect(groups([message('m1', 1), ...updates(3)])).toEqual(['a1 a2 +latest']);
      // Our later message is not the agent's: the newest update stays shown until the agent says more.
      expect(groups([message('m1', 1), ...updates(3), message('m2', 30)])).toEqual(['a1 a2 +latest']);
      expect(groups([message('m1', 1), ...updates(3), message('m2', 30), update('b1', 31)])).toEqual(['a1 a2 a3']);
      // A note is not the agent's message either.
      expect(groups([message('m1', 1), ...updates(3), reply('n1', 30, { kind: 'note' })])).toEqual(['a1 a2 +latest']);
    });

    it('starts a run wherever updates follow one another: at the first entry loaded, or in a turn no message started', () => {
      expect(groups([...updates(2), reply('r1', 20)])).toEqual(['a1 a2']);
      expect(groups([reply('r0', 1), ...updates(2), reply('r1', 20)])).toEqual(['a1 a2']);
      // An earlier page that ends inside a run makes the run longer, its first update another.
      expect(groups([...updates(2, 1), ...updates(2, 3), reply('r1', 20)])).toEqual(['a1 a2 a3 a4']);
    });

    it('ends a run at a message from another session, a note, an artifact and a reply, and hides none of them', () => {
      const from = message('s1', 13, { text: '[from child Codex session c1] finished:\nDone.', fromSession: 'c1' });

      expect(groups([message('m1', 1), ...updates(2), from, ...updates(2, 3), reply('r1', 20)])).toEqual(['a1 a2', 'a3 a4']);
      expect(groups([message('m1', 1), ...updates(2), reply('n1', 13, { kind: 'note' }), ...updates(2, 3), reply('r1', 20)])).toEqual(['a1 a2', 'a3 a4']);
      expect(groups([message('m1', 1), ...updates(2), reply('r0', 13), ...updates(1, 3), reply('r1', 20)])).toEqual(['a1 a2']);
      const written = updates(2)[1]!.at;

      expect(groups([message('m1', 1), ...updates(2), ...updates(2, 3), reply('r1', 20)], [{ ...artifact('chat/a.md', 'markdown', 'md'), updatedAt: written, announcedAt: written }])).toEqual(['a1 a2', 'a3 a4']);
    });

    it('never hides an update that asks or withdraws a question, which ends the run as a reply does', () => {
      const asks = update('q1', 13, { opening: 'One thing.\n\n1. **Scope.** Fix the callers now? {#other-callers}\n   - A) Yes (recommended) — one commit.\n   - B) No — later.' });
      const withdraws = update('w1', 13, { opening: '[withdraw: other-callers]' });

      expect(groups([message('m1', 1), ...updates(2), asks, ...updates(2, 3), reply('r1', 20)])).toEqual(['a1 a2', 'a3 a4']);
      expect(groups([message('m1', 1), ...updates(2), withdraws, ...updates(2, 3), reply('r1', 20)])).toEqual(['a1 a2', 'a3 a4']);
      // A child has no cards, so its updates fold whatever they hold.
      expect(updateGroups(timeline([message('m1', 1), ...updates(2), asks, withdraws, ...updates(2, 3), reply('r1', 20)], []), true).map((group) => group.ids.join(' '))).toEqual(['a1 a2 q1 w1 a3 a4']);
      // As the agent's latest message it keeps the updates before it folded whole.
      expect(groups([message('m1', 1), ...updates(2), asks])).toEqual(['a1 a2']);
    });

    it('follows an update whose kind or place changes as it streams, and leaves out a withdrawn one', () => {
      const streaming = [message('m1', 1), ...updates(2), reply('p1', 13, { provisional: true })];

      // A provisional reply after the updates folds them; replaced by an update, the run is one and its newest shows.
      expect(groups(streaming)).toEqual(['a1 a2']);
      expect(groups([message('m1', 1), ...updates(2), update('p1', 13, { provisional: true })])).toEqual(['a1 a2 +latest']);
      expect(groups([message('m1', 1), update('a1', 11), update('gone', 12, { withdrawn: true }), update('a2', 13), reply('r1', 20)])).toEqual(['a1 a2']);
    });

    it('leaves out an update with no text, which neither shows nor counts toward a group', () => {
      const items = [message('m1', 1), update('empty', 11, { opening: ' ' }), update('a1', 12), reply('r1', 20)];

      expect(timeline(items, []).map((entry) => (entry.type === 'artifact' ? entry.artifact.path : entry.item.id))).toEqual(['m1', 'a1', 'r1']);
      expect(groups(items)).toEqual([]);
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
