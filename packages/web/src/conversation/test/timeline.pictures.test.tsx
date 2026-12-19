import { render } from 'preact';
import { describe, expect, it } from 'vitest';
import { cardHandlers, markdownHandlers, NOTHING, reply, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { pageKey } from '../../test/pageKeys.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';
import type { ReplyPlace } from '../../files/localLinks.js';

// A reply's pictures are read with the page key the page holds, so a reconnect's new key reaches them.
describe("a reply's pictures", () => {
  it('take the page key the page holds now, not the one the reply was first drawn with', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const items = [reply('r1', 1, { opening: '![shot](D:/w/shot.png)' })];
    const draw = (place: ReplyPlace): string | null => {
      render(
        <MarkdownLinksContext.Provider value={markdownHandlers()}>
          {renderTimeline({ ...NOTHING, connected: true, scope, session: session(), items, ...timelineUi(), place, asker: 'Claude', drafting: false, now: Date.now() }, timelineHandlers(), cardHandlers())}
        </MarkdownLinksContext.Provider>,
        host,
      );
      return host.querySelector('li[data-id="r1"] img')?.getAttribute('src') ?? null;
    };

    expect(draw({ key: pageKey('k1'), sessionId: 's', cwd: 'D:/w' })).toContain('pageKey=k1&');
    expect(draw({ key: pageKey('k2'), sessionId: 's', cwd: 'D:/w' })).toContain('pageKey=k2&');
    render(null, host);
    host.remove();
  });

  it("name their reply, so a later reply reads a picture rewritten since an earlier one drew it, and each keeps its own on a redraw", () => {
    const host = document.body.appendChild(document.createElement('div'));
    const place = { key: pageKey('k1'), sessionId: 's', cwd: 'D:/w' };
    const items = [reply('r1', 1, { opening: '![shot](shot.png)' }), reply('r2', 2, { opening: '![shot](shot.png)' })];
    const draw = (): Array<string | null> => {
      render(
        <MarkdownLinksContext.Provider value={markdownHandlers()}>
          {renderTimeline({ ...NOTHING, connected: true, scope, session: session(), items, ...timelineUi(), place, asker: 'Claude', drafting: false, now: Date.now() }, timelineHandlers(), cardHandlers())}
        </MarkdownLinksContext.Provider>,
        host,
      );
      return ['r1', 'r2'].map((id) => host.querySelector(`li[data-id="${id}"] img`)?.getAttribute('src') ?? null);
    };
    const [one, two] = draw();

    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    expect(two).not.toBe(one);
    expect(draw()).toEqual([one, two]);
    render(null, host);
    host.remove();
  });
});
