import { describe, expect, it } from 'vitest';
import type { SessionLimit } from '../../../../domain/src/model.js';
import type { SessionLaunch } from '../../../../domain/src/contract/harness.js';
import { usedSlots, nextStart, queueWaits } from '../../../../domain/src/transitions/starts.js';
import type { LiveSession, QueuedItem, StartRecords } from '../../../../domain/src/transitions/starts.js';
import { Rig, playbooks, settings } from '../../flow/test/flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

// The scheduler and the wait reasons run on records built here: no store, no settings, no rig.

const NOW = 1_000_000_000;
const HOUR = 3_600_000;

/** Session `id` of work item `item` on ticket `ticket`, the work item's latest, running its turn in the acme harness. */
function live(id: string, item: number, ticket: number, change: { state?: LiveSession['state']; status?: LiveSession['item']['status']; playbook?: string | null; harness?: string; rateLimit?: SessionLimit | null; latest?: string; outcome?: 'opened' | null; session?: boolean; snoozed?: boolean; host?: string | null } = {}): LiveSession {
  const state = change.state ?? 'running';

  return {
    id,
    kind: 'task',
    shortId: `${id}-short`,
    state,
    harness: change.harness ?? 'acme',
    rateLimit: change.rateLimit ?? null,
    item: { id: item, ticketId: ticket, status: change.status ?? 'running', playbook: change.session === true ? null : (change.playbook ?? 'dev:develop'), latest: { id: change.latest ?? id, kind: 'task', state, outcome: change.outcome ?? null, stateDetail: null }, approval: null },
    ticket: { snoozed: change.snoozed ?? false, source: change.session === true ? 'adhoc' : 'github' },
  };
}

/** Queued work item `id` of ticket `ticket`, with no playbook unless given, queued at `queuedAt`, starting in the acme harness. */
function queued(id: number, ticket: number, change: Partial<QueuedItem['ticket']> & { queuedAt?: number; harness?: string; playbook?: string | null; approved?: boolean } = {}): QueuedItem {
  return {
    id,
    ticketId: ticket,
    queuedAt: change.queuedAt ?? NOW - id,
    playbook: change.playbook ?? null,
    harness: change.harness ?? 'acme',
    approved: change.approved ?? false,
    ticket: { snoozed: change.snoozed ?? false, blockers: change.blockers ?? [], claimKey: change.claimKey ?? null },
  };
}

/** dev:develop, which holds at most one slot, and dev:review, with no limit of its own. */
const LIMITED = playbooks([], {
  'dev:develop': { description: 'Develop', concurrency: 1, template: 'Develop.' },
  'dev:review': { description: 'Review', template: 'Review.' },
});

/** A usage limit of the session's harness that resets at `resetsAt`, which the session waits on while its turn has ended. */
function usageLimit(resetsAt: number | null, kind: 'usage' | 'throttle' = 'usage'): SessionLimit {
  return { kind, window: '5h', resetsAt, exact: true, cli: false, message: null, since: NOW - HOUR, at: NOW - HOUR, launchId: null, attempts: 0, nextAt: resetsAt ?? NOW + HOUR };
}

function records(sessions: LiveSession[], items: QueuedItem[] = [], concurrency = 2): StartRecords {
  return { concurrency, playbooks: LIMITED, live: sessions, queued: items, harnessWaits: {} };
}

describe('slots', () => {
  it('counts each running or set-up work item’s active session, and starts nothing while every slot is held', () => {
    const full = records([live('s1', 1, 1), live('s2', 2, 2, { status: 'setup' })], [queued(3, 3)]);

    expect(usedSlots(full.live)).toBe(2);
    expect(queueWaits(full, full.queued[0]!, NOW)).toEqual([{ kind: 'slot', used: 2, limit: 2 }]);
    expect(nextStart(full, NOW)).toBeNull();
    expect(nextStart({ ...full, concurrency: 3 }, NOW)).toBe(3);
  });

  it('holds no slot for a session waiting on a question, an opened question, a work item not running, a snoozed ticket or an older session', () => {
    const free = [
      live('s1', 1, 1, { state: 'waiting' }),
      live('s2', 2, 2, { outcome: 'opened' }),
      live('s3', 3, 3, { status: 'in-review' }),
      live('s4', 4, 4, { status: 'blocked', state: 'idle' }),
      live('s5', 5, 5, { snoozed: true }),
      live('s6', 6, 6, { latest: 's7' }),
    ];

    expect(usedSlots(free)).toBe(0);
    expect(nextStart(records(free, [queued(9, 9)], 1), NOW)).toBe(9);
  });

  it('holds a slot for a session work item only while it is in a turn', () => {
    expect(usedSlots([live('s1', 1, 1, { session: true, state: 'idle' }), live('s2', 2, 2, { session: true, state: 'idle' })])).toBe(0);
    expect(usedSlots([live('s1', 1, 1, { session: true, state: 'starting' }), live('s2', 2, 2, { session: true, state: 'running' })])).toBe(2);
  });
});

describe('playbook limits', () => {
  it("holds a work item while its playbook's sessions hold its limit, counted as slots are, and starts the next one of another playbook", () => {
    // s2 waits on a question and s3 is snoozed, so only s1 holds a dev:develop slot.
    const sessions = [live('s1', 1, 1), live('s2', 2, 2, { state: 'waiting' }), live('s3', 3, 3, { snoozed: true })];
    const develop = queued(4, 4, { playbook: 'dev:develop', queuedAt: NOW - 10 });
    const review = queued(5, 5, { playbook: 'dev:review', queuedAt: NOW - 5 });

    expect(usedSlots(sessions, 'dev:develop')).toBe(1);
    expect(queueWaits(records(sessions, [], 5), develop, NOW)).toEqual([{ kind: 'playbook', playbook: 'dev:develop', used: 1, limit: 1 }]);
    expect(queueWaits(records(sessions, [], 5), review, NOW)).toEqual([]);
    expect(nextStart(records(sessions, [develop, review], 5), NOW)).toBe(5);
    expect(nextStart(records(sessions.slice(1), [develop, review], 5), NOW)).toBe(4);
  });

  it('names both limits when both are full, and none for a playbook without a limit or a work item without a playbook', () => {
    const sessions = [live('s1', 1, 1), live('s2', 2, 2, { playbook: 'dev:review' })];

    expect(queueWaits(records(sessions), queued(3, 3, { playbook: 'dev:develop' }), NOW)).toEqual([
      { kind: 'slot', used: 2, limit: 2 },
      { kind: 'playbook', playbook: 'dev:develop', used: 1, limit: 1 },
    ]);
    expect(queueWaits(records(sessions, [], 5), queued(4, 4), NOW)).toEqual([]);
    expect(queueWaits({ ...records(sessions, [], 5), playbooks: new Map() }, queued(5, 5, { playbook: 'dev:develop' }), NOW)).toEqual([]);
  });
});

describe('an approved work item', () => {
  it('starts past both full limits, in queue order before older work that waits for a slot', () => {
    const sessions = [live('s1', 1, 1), live('s2', 2, 2)];
    const older = queued(3, 3, { playbook: 'dev:review', queuedAt: NOW - 10 });
    const approved = queued(4, 4, { playbook: 'dev:develop', approved: true, queuedAt: NOW - 5 });

    expect(queueWaits(records(sessions), approved, NOW)).toEqual([]);
    expect(nextStart(records(sessions, [older, approved]), NOW)).toBe(4);
    // With slots free, the older one starts first.
    expect(nextStart(records([], [older, approved]), NOW)).toBe(3);
  });

  it("still waits for its own session's turn, a snooze, blockers, a usage limit and a harness that is not Ready", () => {
    const blockers = [{ url: 'https://example.com/acme/app/issues/12', ref: '#12', title: 'Schema change' }];
    const sessions = [live('s1', 1, 1), live('s2', 2, 2, { state: 'idle', status: 'blocked', rateLimit: usageLimit(NOW + HOUR) })];
    const item = queued(1, 1, { playbook: 'dev:develop', approved: true, snoozed: true, blockers });

    expect(queueWaits({ ...records(sessions, [], 1), harnessWaits: { acme: 'Acme is signed out.' } }, item, NOW)).toEqual([
      { kind: 'session', sessionId: 's1', shortId: 's1-short' },
      { kind: 'snoozed' },
      { kind: 'blockers', blockers },
      { kind: 'limit', harness: 'acme', until: NOW + HOUR },
      { kind: 'harness', harness: 'acme', reason: 'Acme is signed out.' },
    ]);
  });
});

describe("a work item's own session", () => {
  it('waits for its own session that is starting, running or waiting, not for another work item of the ticket', () => {
    const sessions = [live('s1', 1, 7, { state: 'starting', playbook: 'dev:review' }), live('s2', 2, 7, { state: 'waiting' }), live('s3', 3, 8)];
    const item = queued(2, 7);

    expect(queueWaits(records(sessions, [], 5), item, NOW)).toEqual([{ kind: 'session', sessionId: 's2', shortId: 's2-short' }]);
    expect(nextStart(records(sessions, [item], 5), NOW)).toBeNull();
    expect(nextStart(records(sessions.slice(0, 1), [item], 5), NOW)).toBe(2);
  });

  it('does not wait for a session of the ticket whose turn ended, such as one kept open idle', () => {
    const sessions = [live('s1', 1, 7, { state: 'idle', status: 'finished' }), live('s2', 2, 7, { state: 'failed', status: 'blocked' })];

    expect(queueWaits(records(sessions), queued(3, 7), NOW)).toEqual([]);
    expect(nextStart(records(sessions, [queued(3, 7)]), NOW)).toBe(3);
  });
});

describe('snooze', () => {
  it('holds a snoozed ticket’s queued work item, and starts the next one in the queue instead', () => {
    const items = [queued(1, 1, { snoozed: true, queuedAt: NOW - 10 }), queued(2, 2, { queuedAt: NOW - 5 })];

    expect(queueWaits(records([]), items[0]!, NOW)).toEqual([{ kind: 'snoozed' }]);
    expect(nextStart(records([], items), NOW)).toBe(2);
    expect(nextStart(records([], [{ ...items[0]!, ticket: { ...items[0]!.ticket, snoozed: false } }, items[1]!]), NOW)).toBe(1);
  });
});

describe('blockers', () => {
  it('holds a ticket with an open blocker until the source reads none', () => {
    const blockers = [{ url: 'https://example.com/acme/app/issues/12', ref: '#12', title: 'Schema change' }];
    const item = queued(1, 1, { blockers });

    expect(queueWaits(records([]), item, NOW)).toEqual([{ kind: 'blockers', blockers }]);
    expect(nextStart(records([], [item]), NOW)).toBeNull();
    expect(nextStart(records([], [queued(1, 1, { blockers: [] })]), NOW)).toBe(1);
  });
});

describe('usage limits', () => {
  it("holds a start in the harness whose session waits on a usage limit until the reset, and not one in another harness", () => {
    const limited = [live('s1', 1, 1, { state: 'idle', status: 'blocked', rateLimit: usageLimit(NOW + HOUR) })];
    const same = queued(2, 2);
    const other = queued(3, 3, { harness: 'acme-other' });

    expect(queueWaits(records(limited), same, NOW)).toEqual([{ kind: 'limit', harness: 'acme', until: NOW + HOUR }]);
    expect(queueWaits(records(limited), other, NOW)).toEqual([]);
    expect(nextStart(records(limited, [same, other]), NOW)).toBe(3);
    expect(nextStart(records(limited, [same]), NOW + HOUR)).toBe(2);
  });

  it('holds nothing for a throttle, a limit with no known reset, or a session whose turn is still running', () => {
    const sessions = [
      live('s1', 1, 1, { state: 'idle', status: 'blocked', rateLimit: usageLimit(NOW + HOUR, 'throttle') }),
      live('s2', 2, 2, { state: 'idle', status: 'blocked', rateLimit: usageLimit(null) }),
      live('s3', 3, 3, { state: 'running', rateLimit: usageLimit(NOW + HOUR) }),
    ];

    expect(queueWaits(records(sessions, [], 5), queued(4, 4), NOW)).toEqual([]);
  });
});

describe('nextStart', () => {
  it('starts in queue order, by queued time and then ID', () => {
    expect(nextStart(records([], [queued(5, 5, { queuedAt: NOW }), queued(4, 4, { queuedAt: NOW }), queued(3, 3, { queuedAt: NOW + 1 })]), NOW)).toBe(4);
  });

  it('skips a ticket whose assignment another environment claims, though its row shows no wait', () => {
    const items = [queued(1, 1, { claimKey: 'acme:1', queuedAt: NOW - 10 }), queued(2, 2)];

    expect(queueWaits(records([]), items[0]!, NOW)).toEqual([]);
    expect(nextStart(records([], items), NOW)).toBe(2);
    expect(nextStart(records([], [items[0]!]), NOW)).toBeNull();
  });

  it('starts nothing with nothing queued', () => {
    expect(nextStart(records([live('s1', 1, 1)]), NOW)).toBeNull();
  });
});

describe('the start request', () => {
  /** A rig whose default harness is acme, which chooses a launch named by its count. */
  function acme(): { h: Rig; asked: string[] } {
    const h = new Rig({ settings: settings({ harness: 'acme' }) });
    const asked: string[] = [];

    h.prepare = (harness): SessionLaunch => {
      asked.push(harness);
      return harness === 'acme' ? { launchId: `acme-launch-${asked.length}` } : {};
    };

    return { h, asked };
  }

  it("stores and sends the harness's own launch for a start and a retry, and nothing the harness did not choose", () => {
    const { h, asked } = acme();
    // A playbook's work item, whose Retry queues it, started with a model of acme's.
    h.store.work.updateWorkItem(legacyPrompt(h.store.work, { prompt: 'Tidy the README', repoRoot: 'D:/git/acme' }, h.now), { playbook: 'support:defect' });

    const [start] = h.act({ type: 'start', workItemId: 1, choice: { model: { id: 'acme-1' } } });
    expect(start).toMatchObject({ type: 'start-session', harness: 'acme', launchId: 'acme-launch-1' });
    expect(start).not.toHaveProperty('harnessRecord');
    expect(h.store.sessions.session('s1')).toMatchObject({ harness: 'acme', launchId: 'acme-launch-1', nativeSessionId: null, harnessRecord: null });

    h.act({ type: 'session-start-failed', sessionId: 's1', message: 'acme is not installed' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toMatchObject([{ type: 'start-session', sessionId: 's2', launchId: 'acme-launch-2' }]);
    expect(asked).toEqual(['acme', 'acme']);
  });

  /** Claude's list: `acme` models newest first, its alias, and `acme-1`, which does not support effort or speed. */
  function listed(h: Rig): void {
    const model = (id: string, efforts: string[], speeds: string[], extra: { alias?: true; defaultEffort?: string; defaultSpeed?: string } = {}) => ({ harness: 'claude', id, label: id, coding: null, efforts, speeds, isDefault: false, from: 'listed' as const, hidden: false, via: 'sign-in' as const, family: 'acme', generation: id.slice(-1), ...extra });
    h.modelLists.set('claude', {
      from: 'listed',
      at: 1,
      providers: [],
      models: [model('acme', ['low', 'medium', 'high'], [], { alias: true }), model('acme-3', ['low', 'medium', 'high'], ['standard', 'fast'], { defaultEffort: 'medium' }), model('acme-2', ['low', 'medium'], ['standard', 'fast'], { defaultEffort: 'low' }), model('acme-1', [], [])],
    });
  }
  const setHarness = (h: Rig, values: Record<string, unknown>): void => {
    (h.settings as { harnesses: Record<string, Record<string, unknown>> }).harnesses = { claude: { ...h.settings.harnesses['claude'], ...values } };
  };

  it("resolves the start's model, effort and speed against the harness's list, and records the choice on the session", () => {
    const h = new Rig();
    listed(h);
    setHarness(h, { model: { follow: 'acme' }, effort: 'high', speed: 'fast' });
    legacyPrompt(h.store.work, { prompt: 'Tidy the README', repoRoot: 'D:/git/acme' }, h.now);

    // A followed family launches its newest listed ID, never the alias, with the effort and speed it takes.
    expect(h.act({ type: 'start', workItemId: 1 })).toMatchObject([{ type: 'start-session', model: 'acme-3', effort: 'high', speed: 'fast' }]);
    expect(h.store.sessions.session('s1')).toMatchObject({ requested: { follow: 'acme' }, launched: 'acme-3', effort: 'high', speed: 'fast' });

    // An effort the model does not take runs at the model's listed one; a speed left unset, at the standard one where it lists no other.
    h.act({ type: 'session-start-failed', sessionId: 's1', message: 'no' });
    setHarness(h, { model: 'acme-2', effort: 'high', speed: '' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toMatchObject([{ model: 'acme-2', effort: 'low', speed: 'standard' }]);

    // A pinned alias launches its family's newest ID too.
    h.act({ type: 'session-start-failed', sessionId: 's2', message: 'no' });
    setHarness(h, { model: 'acme', effort: '', speed: '' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toMatchObject([{ model: 'acme-3', effort: 'medium', speed: 'standard' }]);

    // A model that takes neither gets neither.
    h.act({ type: 'session-start-failed', sessionId: 's3', message: 'no' });
    setHarness(h, { model: 'acme-1', effort: 'high', speed: 'fast' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toMatchObject([{ model: 'acme-1', effort: null, speed: null }]);
    expect(h.store.sessions.session('s4')).toMatchObject({ requested: { id: 'acme-1' }, launched: 'acme-1', effort: null, speed: null });
  });

  it('fails a start with no model chosen, before anything is prepared for it, and starts nothing', () => {
    const h = new Rig();
    setHarness(h, { model: '' });
    legacyPrompt(h.store.work, { prompt: 'Tidy the README', repoRoot: 'D:/git/acme' }, h.now);

    expect(h.act({ type: 'start', workItemId: 1 })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'failed', error: expect.stringMatching(/^No model is chosen/) });
    expect(h.store.sessions.sessionsFor(1)).toEqual([]);

    // An older build's "default" reads as none.
    setHarness(h, { model: 'default' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'failed', error: expect.stringMatching(/^No model is chosen/) });
  });

  it('fails a start whose followed family the list has no model of', () => {
    const h = new Rig();
    listed(h);
    setHarness(h, { model: { follow: 'mythos' } });
    legacyPrompt(h.store.work, { prompt: 'Tidy the README', repoRoot: 'D:/git/acme' }, h.now);

    expect(h.act({ type: 'start', workItemId: 1 })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'failed', error: expect.stringMatching(/^No listed model is the newest mythos/) });
  });

  it('starts a harness that chooses nothing with no launch, leaving the server to refuse an unknown harness', () => {
    const { h } = acme();
    h.settings.models.default.harness = 'acme-retired';
    legacyPrompt(h.store.work, { prompt: 'Tidy the docs', repoRoot: 'D:/git/acme', model: { id: 'acme-1' } }, h.now);

    const [start] = h.act({ type: 'start', workItemId: 1 });
    expect(start).toMatchObject({ type: 'start-session', harness: 'acme-retired' });
    expect(start).not.toHaveProperty('launchId');
    expect(h.store.sessions.session('s1')).toMatchObject({ launchId: null, nativeSessionId: null, harnessRecord: null });
  });
});
