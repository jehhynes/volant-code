import { describe, expect, it } from 'vitest';
import { decodeEvent } from '../event.js';
import { HANDOFF, HANDOFF_PREVIEW } from '../handoffRoutes.js';
import { HARNESS_LIST, HARNESS_LIST_AT_OLDER_PATH, NEW_SESSION, PAGE_SESSION } from '../newSessionRoutes.js';
import { DONE_SEARCH } from '../listHeaderRoutes.js';
import { CONTEXT_DETAILS } from '../sessionRoutes.js';
import { SETTINGS_READ } from '../settingsRoutes.js';
import { acceptingOlderHarness, withCurrentNames, withOlderHarness, withOlderNames } from '../olderNames.js';
import { LIST, SCOPE, SESSION, WORK_ITEM } from '../pageEvents.js';
import { objectOf, stringSchema } from '../schema.js';

const DESCRIPTOR = { id: 'codex', label: 'Codex', icon: 'M0 0' };

describe('the older wire names', () => {
  const row = { workItemId: 1, title: 'Fix', sourceKind: 'github', harness: { id: 'codex', live: true } };
  const header = { notices: [], sources: [], autoStart: true, harnesses: [DESCRIPTOR] };
  const sessionView = { id: 's1', launch: 'L', conversation: 'full', interactions: [], harness: 'codex' };
  const target = { id: 'codex gpt-6', harness: 'codex', harnessLabel: 'Codex', model: 'gpt-6', modelLabel: 'GPT-6', fits: true, text: '' };
  const list = { defaultHarness: 'claude', harnesses: [DESCRIPTOR], models: { codex: 'gpt-6' }, modelChoices: {}, modes: {} };
  const workItem = { workItemId: 1, title: 'Fix', sessionId: 's2', unread: 0, harness: 'codex', sessions: [{ sessionId: 's1', startedAt: 1, harness: 'claude' }] };

  it("are written beside the current names of each declared place of each event and reply that changed", () => {
    const hello = { groups: [{ rows: [row, { workItemId: 2, title: 'Other', sourceKind: 'github' }] }], header, scope: { key: 'k', workItem }, sessions: [sessionView] };

    expect(withOlderNames('hello', hello)).toEqual({
      groups: [{ rows: [{ ...row, provider: { id: 'codex', live: true } }, { workItemId: 2, title: 'Other', sourceKind: 'github' }] }],
      header: { ...header, providers: [DESCRIPTOR] },
      scope: { key: 'k', workItem: { ...workItem, provider: 'codex', sessions: [{ sessionId: 's1', startedAt: 1, harness: 'claude', provider: 'claude' }] } },
      sessions: [{ ...sessionView, provider: 'codex' }],
    });
    expect(withOlderNames('session', { session: sessionView })).toEqual({ session: { ...sessionView, provider: 'codex' } });
    expect(withOlderNames(HARNESS_LIST.path, list)).toEqual({ ...list, defaultProvider: 'claude', providers: [DESCRIPTOR] });
    expect(withOlderNames(HANDOFF_PREVIEW.path, { targets: [target] })).toEqual({ targets: [{ ...target, provider: 'codex', providerLabel: 'Codex' }] });
    expect(withOlderNames(CONTEXT_DETAILS.path, { details: { harness: 'codex', usageNote: '' } })).toEqual({ details: { harness: 'codex', usageNote: '', provider: 'codex' } });
    expect(withOlderNames(DONE_SEARCH.path, { rows: [row], more: false })).toEqual({ rows: [{ ...row, provider: { id: 'codex', live: true } }], more: false });
  });

  it("leave every other place alone, an open dictionary whose keys spell the names or a shape's fields included, and give it back as it is", () => {
    // Source kinds and harnesses whose IDs are the names the aliases use, beside the fields that tell a declared shape.
    const sourceLabels = { harness: 'Harness board', interactions: 'Board I', launch: 'Board L', workItemId: 'Board W', sourceKind: 'Board S' };
    const settings = { sourceLabels, harnesses: ['claude', 'harness'], settings: { sources: { board: { harness: 'x', interactions: [], launch: 'L' } } } };
    const harnessList = { ...list, models: { harness: 'model-h' }, modes: { harness: null } };
    const older = withOlderNames(HARNESS_LIST.path, harnessList) as Record<string, unknown>;

    expect(withOlderNames(SETTINGS_READ.path, settings)).toBe(settings);
    expect(withCurrentNames(SETTINGS_READ.path, { sourceLabels: { provider: 'Provider board', interactions: 'I', launch: 'L' } })).toEqual({ sourceLabels: { provider: 'Provider board', interactions: 'I', launch: 'L' } });
    expect(older['models']).toBe(harnessList.models);
    expect(older['modes']).toBe(harnessList.modes);

    const reply = { reply: { id: 'r1', text: 'harness', harness: 'codex' } };

    expect(withOlderNames('reply', reply)).toBe(reply);
    expect(withOlderNames('session', { session: { ...sessionView, provider: 'claude' } })).toEqual({ session: { ...sessionView, provider: 'claude' } });
  });

  it("are read as the current names from an earlier build's reply, where those are absent", () => {
    const olderList = { defaultProvider: 'codex', providers: [DESCRIPTOR], models: {}, modelChoices: {}, modes: {} };
    const both = { defaultHarness: 'claude', defaultProvider: 'codex', providers: [DESCRIPTOR], models: {}, modelChoices: {}, modes: {} };

    expect(withCurrentNames(HARNESS_LIST_AT_OLDER_PATH.path, olderList)).toEqual({ ...olderList, defaultHarness: 'codex', harnesses: [DESCRIPTOR] });
    expect(withCurrentNames(HARNESS_LIST.path, both)).toEqual({ ...both, harnesses: [DESCRIPTOR] });
    expect(withCurrentNames(HANDOFF_PREVIEW.path, { targets: [{ id: 't', provider: 'codex', providerLabel: 'Codex' }] })).toEqual({ targets: [{ id: 't', provider: 'codex', providerLabel: 'Codex', harness: 'codex', harnessLabel: 'Codex' }] });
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
    const olderSchema = objectOf<{ defaultProvider: string }>({ defaultProvider: stringSchema });

    expect(olderSchema.parse(withOlderNames(HARNESS_LIST.path, list))).toEqual({ value: { defaultProvider: 'claude' } });
  });
});

describe("Settings of a server from before the rename", () => {
  it('are not read, rather than read without their harnesses', () => {
    const read = { settings: { path: 'C:/cfg/settings.json', version: 'v1', value: {} }, configDir: 'C:/cfg', providers: ['claude'], providerLabels: { claude: 'Claude' }, providerSettings: {} };

    expect(SETTINGS_READ.response.parse(read)).toEqual({ error: 'Expected {settings, configDir, harnesses}.' });
    expect(SETTINGS_READ.response.parse({ ...read, providers: undefined, harnesses: ['claude'] })).toMatchObject({ value: { harnesses: ['claude'] } });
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
