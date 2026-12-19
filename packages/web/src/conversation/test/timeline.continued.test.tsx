import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { handoffPrompt } from '@volant/domain/conversation/handoff';
import { cardHandlers, markdownHandlers, message, NOTHING, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';
import type { Continued } from '../timeline.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';

const path = 'D:/w/.wip/handoffs/w1/handoff-2026-12-18-1000.md';

const draw = (host: HTMLElement, items: MessageView[], continued: Continued | null) => {
  const actions = timelineHandlers();

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope, session: session({ harness: 'codex' }), items, ...timelineUi(), open: new Set(), asker: 'Codex', continued, drafting: false, now: Date.now() }, actions, cardHandlers())}
    </MarkdownLinksContext.Provider>,
    host,
  );
  return actions;
};

describe("a handoff's first message in the timeline", () => {
  it('shows as a divider naming the new harness and model, linking to the session before it, then the note alone as the operator’s message', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const actions = draw(host, [message('m1', 1, { text: handoffPrompt(path, null, 'Run the migration tests.') }), message('m2', 2, { text: 'And the docs.' })], { harness: 'Codex', model: 'GPT 6.3 Astra', from: { workItemId: 1, sessionId: 's0', name: 'Claude session' } });
    const divider = host.querySelector('li.continued')!;

    expect([divider.getAttribute('role'), divider.textContent, divider.querySelector('b')?.textContent]).toEqual(['separator', 'Continued from the Claude session · Codex · GPT 6.3 Astra', 'Codex']);
    expect([...host.querySelectorAll('li.message .box')].map((one) => one.textContent)).toEqual(['Run the migration tests.', 'And the docs.']);
    expect(host.textContent).not.toContain('First read');
    // The link's text names what it opens.
    expect(divider.querySelector('[data-action="open-continued"]')!.textContent).toBe('Continued from the Claude session');
    divider.querySelector<HTMLElement>('[data-action="open-continued"]')!.click();
    expect(vi.mocked(actions.openSession).mock.calls).toEqual([[1, 's0']]);
    render(null, host);
    host.remove();
  });

  it('shows the divider alone for a handoff with no note, with no link where no session came before it', () => {
    const host = document.body.appendChild(document.createElement('div'));

    draw(host, [message('m1', 1, { text: handoffPrompt(path, 40, null) })], { harness: 'Codex', model: null, from: null });
    expect([host.querySelector('li.continued')?.textContent, host.querySelectorAll('li.message').length, host.querySelector('[data-action="open-continued"]')]).toEqual(['Continued in a new Codex session', 0, null]);
    render(null, host);
    host.remove();
  });
});
