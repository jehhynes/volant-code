import { describe, expect, it } from 'vitest';
import { NOT_MANAGED, heldElsewhere } from '../../../../domain/src/transitions/triage.js';
import type { ModelPreference } from '@volant/shared/models';
import { Rig, issue, settings } from './flowRig.js';

const MANAGER = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
const HERE = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';

/** A rig whose settings name the project's managing environment, and which runs as `environment`. */
function rig(environment: string): Rig {
  const h = new Rig({ settings: { ...settings(), projects: { p: { name: 'Acme', managedBy: { id: MANAGER, address: null } } } } });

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
  it("refuses Run now, a pick and Triage again on the pool of a project it does not manage, naming the project", () => {
    const h = rig(HERE);

    h.settings = { ...h.settings, schedules: { daily: { project: 'p', playbook: 'ops:cleanup', repo: 'widgets', every: null, day: null, at: null } } };
    const pooled = h.store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '5', ref: '#5', repo: '', sourceId: null, title: 'Pooled', url: 'u5', assigned: false, pool: true, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    expect(h.send({ type: 'run-schedule', name: 'daily' }).refused).toBe('Run schedules of Acme in the environment that manages it; this one does not.');

    for (const event of [{ type: 'pick', ticketId: pooled.id }, { type: 'retriage-pool', ticketId: pooled.id }] as const) {
      expect(h.send(event).refused).toBe('Work the pool of Acme in the environment that manages it; this one does not.');
    }
  });

  it('triages no pool ticket', () => {
    const h = rig(HERE);

    h.store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '5', ref: '#5', repo: '', sourceId: null, title: 'Pooled', url: 'u5', assigned: false, pool: true, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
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

  it("starts nothing by itself after triage", () => {
    const h = rig(HERE);
    const triage = triaging(h);

    expect(h.triaged(triage, 'support:defect')).toEqual([]);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'unstarted', error: NOT_MANAGED });
  });
});

describe('the held automatic start (multi-environment.md § Where a work item runs)', () => {
  it('holds the start of a ticket last worked in another environment, naming its machine', () => {
    const h = rig(MANAGER);
    const triage = h.poll(issue('1'))[0];

    h.store.link.setTicketWork(1, HERE, h.now);
    h.store.link.savePair({ self: MANAGER, peer: HERE, machine: 'laptop', token: 't', tokenHash: 'h', secret: 's', pairedAt: 1, usedAt: 1 });
    expect(h.triaged(triage, 'support:defect')).toEqual([]);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'unstarted', error: heldElsewhere('laptop') });
  });

  it('starts a ticket last worked here, remembers a start here, and keeps the other reasons a start waits', () => {
    const h = rig(MANAGER);
    const triage = h.poll(issue('1'))[0];

    h.store.link.setTicketWork(1, HERE, h.now);
    h.triaged(triage, 'support:defect');
    const action = h.act({ type: 'start', workItemId: 1 })[0];
    // Only a session that started here makes this the environment the ticket was last worked in.
    expect(h.store.link.ticketWork(1)).toBe(HERE);
    h.started(action);
    expect(h.store.link.ticketWork(1)).toBe(MANAGER);

    const off = rig(MANAGER);
    off.settings = { ...off.settings, sessions: { ...off.settings.sessions, autoStart: false } };
    const held = off.poll(issue('1'))[0];
    off.store.link.setTicketWork(1, HERE, off.now);
    off.triaged(held, 'support:defect');
    expect(off.store.work.workItem(1)!.error).toBe('Auto-start was off, so it waits for Start.');
  });
});

describe('Start in another environment (multi-environment.md § Starting a ticket in another environment)', () => {
  const looked = (key: string, extra: Partial<ReturnType<typeof issue>> = {}) => ({ ...issue(key), number: key, keyed: true, blockers: [], ...extra });
  const start = (h: Rig, extra: { playbook?: string; shown?: string | null; ticket?: ReturnType<typeof looked>; choice?: ModelPreference } = {}) =>
    h.send({ type: 'start-ticket', project: 'p', source: 'github', ticket: extra.ticket ?? looked('4'), playbook: extra.playbook ?? 'dev:develop', triage: null, prompt: () => 'Do it.', shown: extra.shown === undefined ? 'dev:develop' : extra.shown, ...(extra.choice === undefined ? {} : { choice: extra.choice }) });

  it("launches the task session with the start's model choice, and refuses a harness it cannot run", () => {
    const h = rig(HERE);
    const choice = { harness: 'codex', model: { id: 'gpt-8' }, effort: 'low' } as const;

    h.modelLists.set('codex', { from: 'listed', at: 0, providers: [], models: ['gpt-9', 'gpt-8'].map((id) => ({ harness: 'codex', id, label: id, family: 'gpt', coding: true, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'listed' as const, hidden: false, via: 'sign-in' as const })) });

    expect(start(h, { choice, playbook: 'dev:question' }).actions).toEqual([expect.objectContaining({ type: 'start-session', workItemId: 1, kind: 'task', harness: 'codex', model: 'gpt-8', effort: 'low' })]);
    expect(start(rig(HERE), { choice: { harness: 'gone' } }).refused).toBe('Choose Claude or Codex.');
  });

  it("with the managing environment's triage, starts its playbook at once with the prompt sent, and keeps its context, focus, rating and new links", () => {
    const h = rig(HERE);
    const triage = { playbook: 'dev:question', context: 'The cache is stale.', immediacy: 'URGENT', severity: 'HIGH', focus: 'https://github.test/4#c1', links: [{ label: 'mention', target: 'https://github.test/9' }, { label: '#8', target: 'https://github.test/8' }] } as const;
    const event = { type: 'start-ticket', project: 'p', source: 'github', ticket: looked('4'), playbook: 'dev:question', triage, shown: 'dev:question', prompt: (id: number) => `Answer it as {{session.id}}, item ${id}.` } as const;
    // The ticket worked here before, where a session reported a link that triage found mentioned.
    const { id } = h.store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '4', ref: '#4', repo: '', sourceId: null, title: 'Issue 4', url: 'u4', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    h.store.work.addLink({ ticketId: id, label: 'PR #9', target: 'https://github.test/9', reportedAt: 5, mentioned: false });

    const { actions, made } = h.send(event);
    const item = made!.workItemId;

    expect(actions).toEqual([expect.objectContaining({ type: 'start-session', workItemId: item })]);
    expect(h.item(item).taskPrompt).toMatch(new RegExp(`^Answer it as (?!\\{).+, item ${item}\\.$`));
    expect(h.store.work.triagesFor(item)).toEqual([expect.objectContaining({ playbook: 'dev:question', context: 'The cache is stale.', immediacy: 'URGENT', severity: 'HIGH', focus: 'https://github.test/4#c1', endedAt: h.now, error: null })]);
    expect(h.store.work.linksFor(id)).toEqual([expect.objectContaining({ label: 'PR #9', reportedAt: 5, mentioned: false }), expect.objectContaining({ label: '#8', mentioned: true })]);

    // Another playbook chosen keeps the same triage.
    const other = rig(HERE);

    other.send({ ...event, playbook: 'dev:develop' });
    expect(other.item(1).playbook).toBe('dev:develop');
    expect(other.store.work.triagesFor(1)).toEqual([expect.objectContaining({ playbook: 'dev:question', context: 'The cache is stale.' })]);
  });

  it('with a playbook, queues at once, and an open blocker holds it', () => {
    const h = rig(HERE);

    expect(start(h, { playbook: 'dev:develop' }).actions).toEqual([expect.objectContaining({ type: 'start-session', workItemId: 1 })]);

    const blocked = rig(HERE);
    expect(start(blocked, { playbook: 'dev:develop', ticket: looked('4', { blockers: [{ url: 'b', ref: '#2', title: 'B' }] }) }).actions).toEqual([]);
    expect(blocked.store.work.workItem(1)).toMatchObject({ status: 'queued' });
  });

  it('refuses before writing anything: another namespace, a claimed ticket, work here with a session, or in the managing environment', () => {
    const h = rig(HERE);

    expect(start(h, { playbook: 'support:defect' }).refused).toMatch(/is not a task playbook this environment can start/);
    expect(start(h, { playbook: 'dev:question', shown: null }).refused).toMatch(/is not a task playbook this environment can start/);
    // A playbook of that name in another project here is not the ticket's.
    const other = rig(HERE);

    other.playbooks.set('dev:develop', { ...other.playbooks.get('dev:develop')!, project: 'contoso' });
    expect(start(other, { playbook: 'dev:develop' }).refused).toBe('dev:develop is not a task playbook this environment can start the ticket in.');
    expect(h.store.work.findTicket('github', '4')).toBeNull();

    const claimed = h.store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '4', ref: '#4', repo: '', sourceId: null, title: 'Issue 4', url: 'u4', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    h.store.work.updateTicket(claimed.id, { claimKey: 'k' });
    expect(start(h).refused).toBe("A session here claims the ticket's assignment.");

    const busy = rig(HERE);
    start(busy, { playbook: 'dev:develop' });
    expect(start(busy).refused).toBe('The ticket already has work in this environment.');

    expect(start(rig(MANAGER)).refused).toBe('This environment manages Acme, so Start runs the ticket in it, not through Start in another environment.');
  });
});
