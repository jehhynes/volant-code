import { describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { itemHarness, queueWaits, usedSlots } from '../../../../domain/src/transitions/starts.js';
import { liveSessions, queueRecords, queuedItem } from '../startsStore.js';
import { Rig, issue } from '../../flow/test/flowRig.js';

/** A work item running its task session `s1`, with a child session `c1` that `s1` started a minute later. */
function withChild(state: Session['state'] = 'running'): { h: Rig; parent: string } {
  const h = new Rig();
  const [triage] = h.poll(issue('1'));
  const parent = h.started(h.triaged(triage, 'support:defect')[0]);
  const { currentAt: _currentAt, currents: _currents, ...row } = h.store.sessions.session(parent)!;

  h.store.sessions.insertSession({ ...row, id: 'c1', kind: 'child', parentId: parent, shortId: 'c1', nativeSessionId: 'native-c1', launchId: 'launch-c1', state, startedAt: h.now + 60_000, stateAt: h.now + 60_000 });
  h.now += 120_000;

  return { h, parent };
}

const waitsOf = (h: Rig) => queueWaits(queueRecords(h.store, h.settings.sessions.concurrency, {}), queuedItem(h.store, h.item(1), itemHarness(h.settings, h.playbooks, h.item(1))), h.now);

describe('child sessions', () => {
  it('keep the parent the current session, however late they start, and take no slot', () => {
    const { h, parent } = withChild();

    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual(['c1', parent]);
    expect(liveSessions(h.store).map((one) => [one.id, one.item.latest.id])).toEqual([
      [parent, parent],
      ['c1', parent],
    ]);
    expect(usedSlots(liveSessions(h.store))).toBe(1);
  });

  it("are not released at their turn's end, as a replaced session is, and are once the work item is done", () => {
    const { h } = withChild();

    expect(h.act({ type: 'state-observed', sessionId: 'c1', state: 'idle', detail: null })).toEqual([]);
    expect(h.store.sessions.session('c1')).toMatchObject({ state: 'idle', releasing: false });

    expect(h.act({ type: 'mark-done', workItemId: 1 })).toContainEqual(expect.objectContaining({ type: 'stop-session', sessionId: 'c1', reason: 'release' }));
  });

  it("do not hold their work item's next start while in a turn, as its own earlier session does", () => {
    const { h, parent } = withChild();

    expect(waitsOf(h)).toEqual([{ kind: 'session', sessionId: parent, shortId: 'abc12345' }]);

    h.act({ type: 'state-observed', sessionId: parent, state: 'idle', detail: null });
    expect(waitsOf(h)).toEqual([]);
  });

  it('take a reply from the page without becoming current', () => {
    const { h, parent } = withChild('idle');

    expect(h.send({ type: 'pick-session', workItemId: 1, sessionId: 'c1' })).toMatchObject({ refused: null, actions: [] });
    expect(h.store.sessions.sessionsFor(1).at(-1)?.id).toBe(parent);
  });
});
