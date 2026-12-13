import { describe, expect, it } from 'vitest';
import { parseSettings } from '@volant/domain/settings/settings';
import type { Settings } from '@volant/domain/settings/settings';
import type { Ticket } from '@volant/domain/model';
import type { Store } from '../../db/store.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { migrated } from '../../test/migrated.js';
import { buildSnapshot } from '../snapshot.js';
import { inputs, T0 } from './snapshotFixtures.js';

// What a snapshot says of a project several environments run (docs/multi-environment.md § Managing a project): the managing environment's
// rows that another environment may start, and an environment that does not manage the project listing no pool or schedules.

const DESK = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
const LAPTOP = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';

/** Settings whose project `acme` the desk manages, with the GitHub source and a schedule. */
function settings(managedBy: string): Settings {
  const parsed = parseSettings(
    JSON.stringify({
      repos: [{ name: 'app', folder: 'D:/git/app', projectKey: 'acme' }],
      sources: { github: { projectKey: 'acme', pollIntervalSeconds: 300, repository: 'app', namespace: 'dev', triagePlaybook: 'triage:github' } },
      schedules: { weekly: { projectKey: 'acme', playbook: 'ops:review', repo: 'app' } },
      projects: { acme: { name: 'ACME', managedBy: { id: managedBy, address: 'https://desk.example.ts.net' } } },
    }),
    BUILT_IN_HARNESSES,
  );

  if ('errors' in parsed) {
    throw new Error(JSON.stringify(parsed.errors));
  }

  return parsed.settings;
}

/** A GitHub ticket, assigned to an operator assignee unless `patch` says otherwise. */
const ticket = (store: Store, key: string, patch: Partial<Ticket> = {}): Ticket =>
  store.work.insertTicket({ project: 'acme', source: 'github', sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title: `Issue ${key}`, url: `https://github.com/acme/app/issues/${key}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '', keyed: true, ...patch } as never);

/** The snapshot of the environment `environment`, reading the GitHub source, with or without its lookup. */
const snapshotOf = (store: Store, environment: string, managedBy = DESK, lookup = true) =>
  buildSnapshot(store, { ...inputs(), settings: settings(managedBy), environment, enabled: ['github'], sources: ['github'], ...(lookup ? { lookups: ['github'] } : {}) }, BUILT_IN_HARNESSES);

describe('a snapshot of a project several environments run', () => {
  it("marks the managing environment's never-started work items of assigned, keyed, unsnoozed tickets for a start elsewhere, with where each was last worked", () => {
    const store = migrated.open();
    const waiting = store.work.insertWorkItem({ ticketId: ticket(store, '7').id, playbook: 'dev:fix', status: 'unstarted', createdAt: T0 } as never);
    const worked = ticket(store, '8');
    const elsewhere = store.work.insertWorkItem({ ticketId: worked.id, playbook: 'dev:fix', status: 'unstarted', createdAt: T0 } as never);
    const snoozed = store.work.insertWorkItem({ ticketId: ticket(store, '9', { snoozed: true }).id, playbook: 'dev:fix', status: 'unstarted', createdAt: T0 } as never);
    const keyless = store.work.insertWorkItem({ ticketId: ticket(store, '10', { keyed: false }).id, playbook: 'dev:fix', status: 'unstarted', createdAt: T0 } as never);
    const running = store.work.insertWorkItem({ ticketId: ticket(store, '11').id, playbook: 'dev:fix', status: 'running', createdAt: T0 } as never);

    store.link.setTicketWork(worked.id, LAPTOP, T0);

    const view = (id: number) => buildSnapshot(store, { ...inputs(), settings: settings(DESK), environment: DESK, enabled: ['github'], sources: ['github'], lookups: ['github'] }, BUILT_IN_HARNESSES).workItems.find((one) => one.id === id)!;

    expect(view(waiting.id)).toMatchObject({ startElsewhere: { source: 'github', kind: 'github', sourceKey: '7', url: 'https://github.com/acme/app/issues/7', shown: 'dev:fix' } });
    expect(view(waiting.id).workedIn).toBeUndefined();
    expect(view(elsewhere.id)).toMatchObject({ startElsewhere: { sourceKey: '8' }, workedIn: LAPTOP });
    for (const id of [snoozed.id, keyless.id, running.id]) {
      expect(view(id).startElsewhere).toBeUndefined();
    }

    // A never-started one that cannot start elsewhere says why; one that can, or a running one, says nothing.
    expect([view(snoozed.id).onlyHere, view(keyless.id).onlyHere, view(waiting.id).onlyHere, view(running.id).onlyHere]).toEqual(['It is snoozed', 'Its source cannot start it elsewhere', undefined, undefined]);

    // Last worked here, it names no other environment; a source without a lookup starts nowhere else.
    store.link.setTicketWork(worked.id, DESK, T0 + 1);
    expect(view(elsewhere.id).workedIn).toBeUndefined();
    expect(snapshotOf(store, DESK, DESK, false).workItems.find((one) => one.id === waiting.id)?.startElsewhere).toBeUndefined();
    expect(snapshotOf(store, DESK).sourceStates).toEqual([expect.objectContaining({ name: 'github', enabled: true, lookup: true })]);
  });

  it('lists no pool, schedules or starts elsewhere in an environment that does not manage the project', () => {
    const store = migrated.open();
    const waiting = store.work.insertWorkItem({ ticketId: ticket(store, '7').id, playbook: 'dev:fix', status: 'unstarted', createdAt: T0 } as never);

    ticket(store, '12', { assigned: false, pool: true });

    const desk = snapshotOf(store, DESK);
    const laptop = snapshotOf(store, LAPTOP);

    expect([desk.pool.map((one) => one.ticket.sourceKey), desk.schedules.map((one) => one.name)]).toEqual([['12'], ['weekly']]);
    expect([laptop.pool, laptop.schedules]).toEqual([[], []]);
    expect(laptop.workItems.find((one) => one.id === waiting.id)?.startElsewhere).toBeUndefined();
    expect(laptop.workItems.find((one) => one.id === waiting.id)?.onlyHere).toBeUndefined();
  });
});
