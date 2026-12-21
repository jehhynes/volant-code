import { render } from 'preact';
import { describe, expect, it } from 'vitest';
import { cardHandlers, markdownHandlers, NOTHING, reply, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';

const ASKS = 'Which port?\n\n1. **Port.** Which port? {#port}\n   - A) 8765 (recommended) — the default.\n   - B) 9000 — free on CI.\n\n[withdraw: old-port]';

const draw = (shown: SessionView): HTMLElement => {
  const host = document.body.appendChild(document.createElement('div'));

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope, session: shown, items: [reply('r1', 1, { opening: ASKS })], ...timelineUi(), open: new Set(), asker: 'Claude', drafting: false, now: Date.now() }, timelineHandlers(), cardHandlers())}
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
