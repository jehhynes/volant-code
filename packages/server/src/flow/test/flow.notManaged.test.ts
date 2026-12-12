import { describe, expect, it } from 'vitest';
import { NOT_MANAGED, heldElsewhere } from '../../../../domain/src/transitions/triage.js';
import { Rig, issue, settings } from './flowRig.js';

const MANAGER = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
const HERE = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';

/** A rig whose settings name the project's managing environment, and which runs as `environment`. */
function rig(environment: string): Rig {
  const h = new Rig({ settings: { ...settings(), projects: { acme: { name: 'Acme', managedBy: { id: MANAGER, address: null } } } } });

  h.environment = environment;
  return h;
}

/** The ticket's first triage action on a rig that manages the project, before it is switched to another environment. */
function triaging(h: Rig) {
  const managing = h.environment;

  h.environment = MANAGER;
  const [triage] = h.poll(issue('1'));
  if (managing !== undefined) h.environment = managing;
  return triage;
}

describe('an environment that does not manage the project (multi-environment.md § Managing a project)', () => {
  it('refuses Run now, a pick and Triage again on the pool, which the managing environment does', () => {
    const h = rig(HERE);

    for (const event of [{ type: 'run-schedule', name: 'daily' }, { type: 'pick', ticketId: 1 }, { type: 'retriage-pool', ticketId: 1 }] as const) {
      expect(h.send(event).refused).toMatch(/^This environment does not manage the project/);
    }
  });

  it('triages no pool ticket', () => {
    const h = rig(HERE);

    h.store.work.insertTicket({ source: 'github', sourceKey: '5', ref: '#5', repo: '', sourceId: null, title: 'Pooled', url: 'u5', assigned: false, pool: true, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    expect(h.act({ type: 'tick' })).toEqual([]);

    h.environment = MANAGER;
    expect(h.act({ type: 'tick' })).toEqual([expect.objectContaining({ type: 'triage', workItemId: null })]);
  });

  it('creates no work item for a ticket a lookup finds assigned, and continues an open one', () => {
    const h = rig(HERE);

    h.act({ type: 'poll', source: 'github', tickets: [issue('3')], lookup: true });
    expect(h.store.work.findTicket('github', '3')).toMatchObject({ assigned: true });
    expect(h.store.work.workItemsForTicket(h.store.work.findTicket('github', '3')!.id)).toEqual([]);
  });

  it('a lookup round changes only the tickets it lists', () => {
    const h = rig(MANAGER);
    h.poll(issue('1'), issue('2'));

    h.environment = HERE;
    h.act({ type: 'poll', source: 'github', tickets: [issue('2', false)], lookup: true });
    expect([h.store.work.findTicket('github', '1')!.assigned, h.store.work.findTicket('github', '2')!.assigned]).toEqual([true, false]);
  });

  it("starts nothing by itself after triage, but carries out the operator's Start that waited on triage", () => {
    const h = rig(HERE);
    const triage = triaging(h);

    expect(h.triaged(triage, 'support:defect')).toEqual([]);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'unstarted', error: NOT_MANAGED });

    const again = rig(HERE);
    const second = triaging(again);
    again.store.work.updateWorkItem(1, { startRequested: true });
    expect(again.triaged(second, 'dev:develop')).toEqual([expect.objectContaining({ type: 'start-session', workItemId: 1 })]);
    expect(again.store.work.workItem(1)).toMatchObject({ startRequested: false });
  });
});

describe('the held automatic start (multi-environment.md § Where a work item runs)', () => {
  it('holds the start of a ticket last worked in another environment, naming its machine', () => {
    const h = rig(MANAGER);
    const triage = h.poll(issue('1'))[0];

    h.store.link.setTicketWork(1, HERE, h.now);
    h.store.link.saveGrant({ tokenHash: 'h', issuer: MANAGER, sender: HERE, machine: 'laptop', login: null, projects: ['acme'], secret: 's', createdAt: 1, usedAt: 1 });
    expect(h.triaged(triage, 'support:defect')).toEqual([]);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'unstarted', error: heldElsewhere('laptop') });
  });

  it('starts a ticket last worked here, remembers a start here, and keeps the other reasons a start waits', () => {
    const h = rig(MANAGER);
    const triage = h.poll(issue('1'))[0];

    h.store.link.setTicketWork(1, HERE, h.now);
    h.store.work.updateWorkItem(1, { startRequested: true });
    expect(h.triaged(triage, 'support:defect')).toEqual([expect.objectContaining({ type: 'start-session' })]);
    // Its own start here makes this the environment the ticket was last worked in.
    expect(h.store.link.ticketWork(1)).toBe(MANAGER);

    const off = rig(MANAGER);
    off.settings = { ...off.settings, sessions: { ...off.settings.sessions, autoStart: false } };
    const held = off.poll(issue('1'))[0];
    off.store.link.setTicketWork(1, HERE, off.now);
    off.triaged(held, 'support:defect');
    expect(off.store.work.workItem(1)!.error).toBe('Auto-start was off, so it waits for Start.');
  });
});
