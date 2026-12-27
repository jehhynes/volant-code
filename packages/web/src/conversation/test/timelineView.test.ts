import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../shell/store.js';
import { timelineView } from '../timelineView.js';
import { NO_SESSION } from '../sessionSlice.js';
import type { Asked } from '../interactions.js';
import { pageKey } from '../../test/pageKeys.js';
import { scope, session } from '../../test/pageFixtures.js';
import type { SessionSlice } from '../sessionSlice.js';

/** The time the test's clock gives. */
const NOW = 1_700_000_000_000;

// The timeline's folds and what it draws, over stubs of the owners it reads, in a pane the test draws into.
describe('the timeline view (timelineView.ts)', () => {
  const pages: AbortController[] = [];

  afterEach(() => pages.splice(0).forEach((page) => page.abort()));

  const build = (shown: () => ReturnType<SessionSlice['get']> = () => NO_SESSION) => {
    const page = new AbortController();
    const panel = document.body.appendChild(document.createElement('div'));
    const asked: Asked = { cards: new Map(), requestValues: new Map(), prompt: null };
    const view = timelineView(
      { store: new Store(), signal: page.signal, now: () => NOW, panel },
      {
        session: { get: shown },
        connection: { connected: () => true, key: () => pageKey('k') },
        settings: { get: () => ({ focusMode: true, messageTimes: false, iframeBrowser: false, dictation: null, holdToTalk: false, holdToTalkKey: 'Ctrl+Space', language: null, scheme: null, background: null, appearance: null }) },
        list: { shownHeader: () => ({ harnesses: [{ id: 'claude', label: 'Claude', icon: '' }, { id: 'codex', label: 'Codex', icon: '' }] }) as never },
        asked: { get: () => asked, owner: () => null, besides: () => new Map(), shown: () => asked, cards: { pick: vi.fn(), step: vi.fn(), send: vi.fn(), dismissAll: vi.fn(), reopen: vi.fn(), comment: vi.fn(), dictated: vi.fn(), key: vi.fn() }, pressPromptKey: vi.fn(), requestValue: vi.fn(), answerRequest: vi.fn(), answerPermission: vi.fn(async () => null), answerServerRequest: vi.fn(async () => null) },
        console: { shows: () => false, open: vi.fn() },
        composer: { giveBack: vi.fn(), keyOf: String, pending: () => [], drafts: { drafting: () => false }, modelLabel: (harness, id) => `${harness} ${id}` },
        cards: { goto: vi.fn(), gotoMessage: vi.fn() },
        earlier: { read: vi.fn(async () => false) },
        calls: { read: vi.fn(async () => null) },
        documents: { openArtifact: vi.fn(), artifacts: () => [] },
        dictation: { view: () => null, start: vi.fn(), stop: vi.fn(), typeOver: vi.fn() },
        sessions: { open: vi.fn() },
      },
    );
    const draws = vi.fn();

    pages.push(page);
    view.subscribe(draws);
    return { panel, view, draws };
  };

  it('keeps a fold the operator opened or closed without asking for a draw, since the fold already shows it', () => {
    const { panel, view, draws } = build();
    const fold = panel.appendChild(document.createElement('details'));

    fold.dataset['fold'] = 'note:r1';
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
    expect([...view.data().open]).toEqual(['note:r1']);
    fold.open = false;
    fold.dispatchEvent(new Event('toggle'));
    expect([...view.data().open]).toEqual([]);
    expect(draws).not.toHaveBeenCalled();
  });

  it("says where the session shown started for a handoff's divider: its harness and model, and the work item's session before it, the same object while they stay", () => {
    const sessions = [
      { sessionId: 's2', title: 'Child', state: 'idle' as const, startedAt: 30, harness: 'claude', parentId: 's3' },
      { sessionId: 's1', title: 'Fix it', state: 'ended' as const, startedAt: 20, harness: 'claude' },
      { sessionId: 's0', title: 'Older', state: 'ended' as const, startedAt: 10, harness: 'codex' },
    ];
    let shown: ReturnType<SessionSlice['get']> = { ...NO_SESSION, scope: { ...scope, sessionId: 's3', workItem: { ...scope.workItem, sessionId: 's3', sessions } }, session: session({ id: 's3', harness: 'codex', model: { model: 'gpt-a', effort: null, speed: null, requested: null, switches: null, readOnly: null } }) };
    const { view } = build(() => shown);
    const first = view.data().continued;

    expect(first).toEqual({ harness: 'Codex', model: 'codex gpt-a', from: { workItemId: 1, sessionId: 's1', name: 'Claude session' } });
    expect(view.data().continued).toBe(first);
    // An earlier session shown links to the one before it.
    shown = { ...shown, scope: { ...shown.scope!, sessionId: 's1', earlier: true }, session: session({ id: 's1', harness: 'claude' }) };
    expect(view.data().continued).toEqual({ harness: 'Claude', model: null, from: { workItemId: 1, sessionId: 's0', name: 'Codex session' } });
  });

  it("counts the timeline's times from the page's clock", () => {
    expect(build().view.data().now).toBe(NOW);
  });

  it('opens a folded reply and folds it again, asking for a draw each time', () => {
    const { view, draws } = build();

    view.openReply('r2');
    expect([...view.data().open]).toEqual(['more:r2']);
    expect(draws).toHaveBeenCalledTimes(1);
    view.closeReply('r2');
    expect([...view.data().open]).toEqual([]);
    expect(draws).toHaveBeenCalledTimes(2);
  });
});
