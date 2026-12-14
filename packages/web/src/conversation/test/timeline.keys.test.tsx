import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { cardHandlers, markdownHandlers, NOTHING, reply, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';

// A folded reply's fade is the one keyed control, besides a question card, that holds Markdown output: Enter on it opens the reply.
describe("the timeline's keys around Markdown output", () => {
  it("follows a link in a folded reply's fade on Enter and leaves the reply folded", () => {
    const links = markdownHandlers();
    const actions = timelineHandlers();
    const host = document.body.appendChild(document.createElement('div'));
    const items = [reply('r1', 1, { opening: 'Fixed it.\n\nSee [notes](docs/notes.md) for the steps.\n\nMore.\n\nAnd more.', primaryResponse: 'Fixed it.' }), reply('r2', 2)];

    render(
      <MarkdownLinksContext.Provider value={links}>
        {renderTimeline({ ...NOTHING, connected: true, scope, session: session(), items, foldReplyDetails: true, ...timelineUi(), asker: 'Claude', drafting: false, now: Date.now() }, actions, cardHandlers())}
      </MarkdownLinksContext.Provider>,
      host,
    );

    const fade = host.querySelector<HTMLElement>('li[data-id="r1"] .reply-fade')!;
    const link = fade.querySelector<HTMLElement>('a.path-link')!;

    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(vi.mocked(links.openFile).mock.calls).toEqual([['docs/notes.md']]);
    expect(actions.openReply).not.toHaveBeenCalled();

    // Enter on the fade itself opens the reply.
    fade.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(vi.mocked(actions.openReply).mock.calls).toEqual([['r1']]);
    render(null, host);
    host.remove();
  });

  it('folds an opened reply again with Show less, which details too short to fold never offer', () => {
    const actions = timelineHandlers();
    const host = document.body.appendChild(document.createElement('div'));
    const long = { opening: 'Fixed it.\n\nMore.\n\nAnd more.\n\nAnd still more.', primaryResponse: 'Fixed it.' };
    const items = [reply('r1', 1, long), reply('r3', 2, long), reply('r2', 3)];
    const draw = (open: string[]) =>
      render(
        <MarkdownLinksContext.Provider value={markdownHandlers()}>
          {renderTimeline({ ...NOTHING, connected: true, scope, session: session(), items, foldReplyDetails: true, ...timelineUi(), open: new Set(open), asker: 'Claude', drafting: false, now: Date.now() }, actions, cardHandlers())}
        </MarkdownLinksContext.Provider>,
        host,
      );

    draw(['more:r1', 'short:r3']);
    host.querySelector<HTMLElement>('li[data-id="r1"] .reply-less')!.click();
    expect(vi.mocked(actions.closeReply).mock.calls).toEqual([['r1']]);
    expect(host.querySelector('li[data-id="r3"] .reply-less')).toBeNull();
    expect(host.querySelector('li[data-id="r3"].folded')).toBeNull();
    render(null, host);
    host.remove();
  });
});
