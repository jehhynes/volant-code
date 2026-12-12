import { describe, expect, it } from 'vitest';
import { decodeEvent } from '../event.js';
import { HANDOFF } from '../handoffRoutes.js';
import { NEW_SESSION, PAGE_SESSION } from '../newSessionRoutes.js';
import { acceptingOlderHarness, withCurrentNames, withOlderHarness, withOlderNames } from '../olderNames.js';
import { LIST, SCOPE, SESSION, WORK_ITEM } from '../pageEvents.js';
import { objectOf, stringSchema } from '../schema.js';

const DESCRIPTOR = { id: 'codex', label: 'Codex', icon: 'M0 0' };

describe('the older wire names', () => {
  it("are written beside each harness view's current names, in nested objects and lists", () => {
    const reply = {
      defaultHarness: 'claude',
      harnesses: [DESCRIPTOR],
      rows: [{ id: 1, harness: { id: 'codex', live: true } }, { id: 2 }],
      session: { id: 's1', harness: 'codex' },
      targets: [{ id: 'codex gpt-6', harness: 'codex', harnessLabel: 'Codex' }],
    };

    expect(withOlderNames(reply)).toEqual({
      ...reply,
      defaultProvider: 'claude',
      providers: [DESCRIPTOR],
      rows: [{ id: 1, harness: { id: 'codex', live: true }, provider: { id: 'codex', live: true } }, { id: 2 }],
      session: { id: 's1', harness: 'codex', provider: 'codex' },
      targets: [{ id: 'codex gpt-6', harness: 'codex', harnessLabel: 'Codex', provider: 'codex', providerLabel: 'Codex' }],
    });
  });

  it("leave settings.json's own keys, Settings' list of harness IDs and a plugin's declared choices alone", () => {
    const read = {
      settings: { path: 'p', value: { models: { default: { harness: 'codex' } }, harnesses: { codex: {} } } },
      harnesses: ['claude', 'codex'],
      sourceFields: { board: [{ key: 'sync', type: 'select', options: ['provider', 'harness'], optionLabels: { provider: 'From the provider' } }] },
    };

    expect(withOlderNames(read)).toEqual(read);
    expect(withCurrentNames(read)).toEqual(read);
  });

  it("are read as the current names from an earlier build's reply, where those are absent", () => {
    const older = { defaultProvider: 'codex', providers: [DESCRIPTOR], row: { provider: { id: 'claude', live: false } }, both: { harness: 'claude', provider: 'codex' } };

    expect(withCurrentNames(older)).toEqual({ ...older, defaultHarness: 'codex', harnesses: [DESCRIPTOR], row: { provider: { id: 'claude', live: false }, harness: { id: 'claude', live: false } }, both: { harness: 'claude', provider: 'codex' } });
  });

  it("give a page's renderer the harness of an earlier build's list, scope and session events, through the production decoder", () => {
    const row = { workItemId: 1, ticketId: 1, title: 'Fix', sourceKind: 'github', url: 'u', links: [], actions: [], opens: [], details: [], search: '', provider: { id: 'codex', live: true } };
    const header = { notices: [], sources: [], repos: [], schedules: [], autoStart: true, providers: [DESCRIPTOR] };
    const list = decodeEvent([LIST], 'list', JSON.stringify({ groups: [{ key: 'g', title: 'G', rows: [row] }], header }));

    expect(list).toMatchObject({ value: { groups: [{ rows: [{ harness: { id: 'codex', live: true } }] }], header: { harnesses: [DESCRIPTOR] } } });

    const scope = decodeEvent([SCOPE], 'scope', JSON.stringify({ scope: { key: 'k', worktrees: [], scopeGen: 1, workItemId: 1, sessionId: null, workItem: { workItemId: 1, title: 'Fix', sessionId: null, unread: 0, provider: 'claude' } } }));

    expect(scope).toMatchObject({ value: { scope: { workItem: { harness: 'claude' } } } });
    expect(decodeEvent([SESSION], 'session', JSON.stringify({ session: { id: 's1', title: 'Fix', state: 'idle', waitingFor: null, launch: null, current: true, conversation: 'full', reason: null, interactions: [], limit: null, context: null, background: null, provider: 'codex' } }))).toMatchObject({ value: { session: { harness: 'codex' } } });
    const decoded = decodeEvent([WORK_ITEM], 'work-item', JSON.stringify({ workItem: { workItemId: 1, title: 'Fix', sessionId: 's2', unread: 0, provider: 'codex', sessions: [{ sessionId: 's1', startedAt: 1, provider: 'claude' }] } }));

    expect(decoded).toMatchObject({ value: { workItem: { harness: 'codex', sessions: [{ sessionId: 's1', harness: 'claude' }] } } });
  });

  it("keep a current reply readable by an earlier build's schema, which requires the older name", () => {
    const olderSchema = objectOf<{ defaultProvider: string; provider: string }>({ defaultProvider: stringSchema, provider: stringSchema });

    expect(olderSchema.parse(withOlderNames({ defaultHarness: 'claude', harness: 'codex' }))).toEqual({ value: { defaultProvider: 'claude', provider: 'codex' } });
  });
});

describe('a request naming its harness by the older name', () => {
  const newSession = { opId: 'o1', folder: 'D:/w', model: null, run: 'now' };

  it('is taken by New session, New session in this work item… and Continue in another harness…', () => {
    expect(NEW_SESSION.input.parse({ ...newSession, provider: 'codex' })).toEqual({ value: expect.objectContaining({ harness: 'codex' }) });
    expect(PAGE_SESSION.input.parse({ scopeGen: 1, opId: 'o1', text: 'Go', provider: 'codex' })).toEqual({ value: expect.objectContaining({ harness: 'codex' }) });
    expect(HANDOFF.input.parse({ scopeGen: 1, opId: 'o1', model: 'gpt-6', provider: 'codex' })).toEqual({ value: expect.objectContaining({ harness: 'codex' }) });
  });

  it('is taken with the current name when both name the same harness, which is what a current page sends', () => {
    const sent = withOlderHarness({ ...newSession, harness: 'codex' });

    expect(sent).toMatchObject({ harness: 'codex', provider: 'codex' });
    expect(NEW_SESSION.input.parse(sent)).toEqual({ value: expect.objectContaining({ harness: 'codex' }) });
    expect(NEW_SESSION.input.parse(sent)).not.toEqual({ value: expect.objectContaining({ provider: 'codex' }) });
  });

  it('is refused when the two names differ, and leaves a request without a harness as it is', () => {
    expect(NEW_SESSION.input.parse({ ...newSession, harness: 'claude', provider: 'codex' })).toEqual({ error: 'harness and provider name different harnesses.' });
    expect(withOlderHarness<{ text: string; harness?: string }>({ text: 'Go' })).toEqual({ text: 'Go' });
    expect(acceptingOlderHarness(objectOf<{ text: string }>({ text: stringSchema })).parse({ text: 'Go' })).toEqual({ value: { text: 'Go' } });
  });
});
