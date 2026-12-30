import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { EnvironmentClaimEvent } from '../../transitions/claimStore.js';
import { Store } from '../../db/store.js';
import { migrated } from '../../db/test/migrated.js';
import { Rig, issue } from './flowRig.js';

const KEY = 'issue:assignment-1';

/** A notice from environment B for issue #7's assignment `KEY`, as the managing environment read it with the source's current key `current`. */
function notice(current: string | null = KEY, environment = 'env-b'): EnvironmentClaimEvent {
  return { type: 'environment-claim', environment, machine: 'laptop.example.ts.net', source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: 'https://github.com/acme/widgets/issues/7', key: KEY, current };
}

/** A harness whose poll has given issue #7 a work item, triaging, that never had a session. */
function arrived(): { h: Rig; ticketId: number } {
  const h = new Rig();

  h.poll(issue('7'));
  return { h, ticketId: h.store.work.findTicket('github', '7')!.id };
}

describe("another environment's claim", () => {
  it('deletes the never-started work item, makes no new one while the assignment stays, and releases when a poll reads another assignment', () => {
    const { h, ticketId } = arrived();

    expect(h.store.work.workItemsForTicket(ticketId)).toHaveLength(1);
    expect(h.send(notice()).notice).toEqual({ answer: 'applied' });
    expect(h.store.work.workItemsForTicket(ticketId)).toEqual([]);
    expect([h.store.work.ticket(ticketId)?.claimKey, h.store.claims.environmentOf(ticketId, KEY), h.store.link.ticketWork(ticketId)]).toEqual([KEY, 'env-b', 'env-b']);

    // Polls and other events keep it: the environment has no work item here whose end would release it.
    expect(h.poll(issue('7'))).toEqual([]);
    expect(h.act({ type: 'tick' })).toEqual([]);
    expect(h.store.work.workItemsForTicket(ticketId)).toEqual([]);

    // The poll's read of the claimed ticket finds the same assignment, then another, which returns the ticket here.
    expect(h.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId, expectedKey: KEY, key: KEY }] })).toEqual([]);
    expect(h.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId, expectedKey: KEY, key: 'issue:assignment-2' }] }).map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticketId)?.claimKey).toBeNull();
    expect(h.store.work.workItemsForTicket(ticketId)).toHaveLength(1);
  });

  it('claims a ticket this environment never stored, so its first poll makes no work item', () => {
    const h = new Rig();

    expect(h.send(notice()).notice).toEqual({ answer: 'applied' });
    expect(h.poll(issue('7'))).toEqual([]);
    expect(h.store.work.workItemsForTicket(h.store.work.findTicket('github', '7')!.id)).toEqual([]);
  });

  it('changes nothing for an assignment that is no longer the current one, or for none', () => {
    const { h, ticketId } = arrived();

    expect(h.send(notice('issue:assignment-2')).notice).toEqual({ answer: 'stale' });
    expect(h.send(notice(null)).notice).toEqual({ answer: 'stale' });
    expect([h.store.work.workItemsForTicket(ticketId).length, h.store.work.ticket(ticketId)?.claimKey, h.store.link.ticketWork(ticketId)]).toEqual([1, null, null]);
  });

  it('is refused when work here has a session, and keeps both, naming the environment as where the ticket was last worked', () => {
    const h = new Rig();
    const [triage] = h.poll(issue('7'));
    const ticketId = h.store.work.findTicket('github', '7')!.id;

    // An automatic start of a playbook with autoStart gives the work item its session.
    h.started(h.triaged(triage, 'support:defect')[0]);

    const answer = h.send(notice()).notice;

    expect(answer).toEqual({ answer: 'refused', reason: expect.stringContaining('already started work') });
    expect([h.store.work.workItemsForTicket(ticketId).length, h.store.work.ticket(ticketId)?.claimKey, h.store.link.ticketWork(ticketId)]).toEqual([1, null, 'env-b']);
  });

  it('is refused while a start is queued', () => {
    const h = new Rig({ sessions: 0 });

    h.poll(issue('7'));

    const ticketId = h.store.work.findTicket('github', '7')!.id;
    const item = h.store.work.workItemsForTicket(ticketId)[0]!;

    h.store.work.updateWorkItem(item.id, { status: 'queued', queuedAt: h.now, playbook: 'dev' });
    expect(h.send(notice()).notice).toEqual({ answer: 'refused', reason: expect.stringContaining('already started work') });
    expect(h.store.work.workItem(item.id)).not.toBeNull();
  });

  it("is refused when a third environment's claim holds the assignment, and applies again for the same environment", () => {
    const { h, ticketId } = arrived();

    expect(h.send(notice()).notice).toEqual({ answer: 'applied' });
    expect(h.send(notice()).notice).toEqual({ answer: 'applied' });
    expect(h.send(notice(KEY, 'env-c')).notice).toEqual({ answer: 'refused', reason: expect.stringContaining('already claims') });
    expect(h.store.claims.environmentOf(ticketId, KEY)).toBe('env-b');
  });

  it('records what it did in the ticket History', () => {
    const { h, ticketId } = arrived();

    h.send(notice('issue:assignment-0'));
    h.send(notice());

    const facts = h.store.ticketHistory(ticketId)!.events.filter((one) => one.type === 'environment-claim').map((one) => one.fact);

    expect(facts).toEqual([
      { type: 'environment-claimed', machine: 'laptop.example.ts.net', outcome: 'stale', reason: null },
      { type: 'environment-claimed', machine: 'laptop.example.ts.net', outcome: 'applied', reason: null },
    ]);
  });

  it("replaces a session's claim of the same assignment that was released earlier", () => {
    const dir = mkdtempSync(join(tmpdir(), 'volant-claim-'));

    try {
      const path = join(dir, 'volant.db');
      migrated.write(path);
      const raw = new DatabaseSync(path);
      raw.exec(`INSERT INTO tickets (id, project, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'p', 'github', '7', 'Issue 7', 'https://github.com/acme/widgets/issues/7', 1, '');
        INSERT INTO claims (ticketId, key, at, sessionId, workItemId, playbook) VALUES (1, '${KEY}', 5, 's1', 9, 'support:defect')`);
      raw.close();
      const h = new Rig({ store: Store.open(path) });

      expect(h.store.claims.released(1, KEY)).toBe(true);
      expect(h.send(notice()).notice).toEqual({ answer: 'applied' });
      expect([h.store.work.ticket(1)?.claimKey, h.store.claims.environmentOf(1, KEY), h.store.claims.forTicket(1)]).toEqual([KEY, 'env-b', []]);
      h.store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
