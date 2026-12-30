import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { cardHandlers, markdownHandlers, NOTHING, reply, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';
import type { NativeRequest, SessionView } from '@volant/shared/routes/sessionRoutes';

const ASKS = 'Which port?\n\n1. **Port.** Which port? {#port}\n   - A) 8765 (recommended) — the default.\n   - B) 9000 — free on CI.\n\n[withdraw: old-port]';

const draw = (shown: SessionView, actions = timelineHandlers(), besideValues: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map()): HTMLElement => {
  const host = document.body.appendChild(document.createElement('div'));

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope, session: shown, items: [reply('r1', 1, { opening: ASKS })], ...timelineUi(), besideValues, open: new Set(), asker: 'Claude', drafting: false, now: Date.now() }, actions, cardHandlers())}
    </MarkdownLinksContext.Provider>,
    host,
  );
  return host;
};

describe("a child session's reply in the timeline", () => {
  it('draws its lettered questions as plain text, slug and withdraw line included, since a child asks its parent', () => {
    const text = draw(session({ parent: { id: 's1', name: 'Claude s1' } })).querySelector('.reply')!.textContent!;

    expect(text).toContain('{#port}');
    expect(text).toContain('[withdraw: old-port]');
    expect(text).toContain('A) 8765 (recommended)');
  });

  it("takes a session's slug and withdraw line off, which are for the session", () => {
    const text = draw(session()).querySelector('.reply')!.textContent!;

    expect(text).not.toContain('{#port}');
    expect(text).not.toContain('[withdraw: old-port]');
  });
});

describe('sessions waiting beside the one shown', () => {
  const CARD = { id: 'r1', tool: 'Bash', summary: 'npm test', detail: null, asker: { kind: 'main' as const }, why: null, since: 0, expires: null, decisions: [{ id: 'once', kind: 'allow-once' as const, label: 'Allow once' }], more: true, notNow: null };
  const FORM: NativeRequest = { shape: 'request', id: 'f1', title: 'Codex asks', kind: 'question', questions: [{ id: 'q', question: 'Port?', options: ['8765', '8799'] }], decisions: [] };

  it('titles each one\'s prompts with its name, which opens it, answers that session, and says one waits only with no prompt to answer here', () => {
    const actions = timelineHandlers();

    vi.mocked(actions.answerPermission).mockResolvedValue(null);
    const host = draw(
      session({ waitingSessions: [{ id: 'c1', name: 'Finder', launch: 'l1', permissions: [CARD], requests: [] }, { id: 'c2', name: 'Codex c2', launch: 'l2', permissions: [], requests: [FORM] }, { id: 'c3', name: 'Writer', launch: 'l3', permissions: [], requests: [] }] }),
      actions,
      new Map([['c2', new Map([['f1:q', '8799']])]]),
    );
    const [finder, codex, writer] = [...host.querySelectorAll<HTMLElement>('.waiting-session')] as [HTMLElement, HTMLElement, HTMLElement];

    expect(finder.querySelector('.permission-asker')!.textContent).toBe('Finder asks to use Bash');
    expect(finder.querySelector('.waiting-session-line')).toBeNull();
    finder.querySelector<HTMLButtonElement>('[data-action="open-waiting-session"]')!.click();
    expect(actions.openSession).toHaveBeenLastCalledWith(scope.workItemId, 'c1');
    // Its Console is not this conversation's.
    expect(finder.querySelector('[data-action="open-console"]')).toBeNull();
    finder.querySelector<HTMLButtonElement>('[data-decision="once"]')!.click();
    expect(actions.answerPermission).toHaveBeenCalledWith('r1', 'once', 'c1');
    expect(codex.querySelector('.request-title')!.textContent!.trim()).toBe('Codex c2: Codex asks');
    expect(codex.querySelector('.waiting-session-line')).toBeNull();
    expect(codex.querySelector('[data-value="8799"]')!.getAttribute('aria-checked')).toBe('true');
    codex.querySelector<HTMLButtonElement>('[data-value="8765"]')!.click();
    expect(actions.requestValue).toHaveBeenCalledWith('f1:q', '8765', true, 'c2');
    // Nothing to answer here: a line says so, and its name opens the session.
    expect(writer.textContent).toBe('Writer is waiting for you');
    expect(writer.querySelector('.request')).toBeNull();
    writer.querySelector<HTMLButtonElement>('[data-action="open-waiting-session"]')!.click();
    expect(actions.openSession).toHaveBeenCalledWith(scope.workItemId, 'c3');
  });
});
