import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { cardHandlers, markdownHandlers, message, NOTHING, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';

const items: MessageView[] = [
  message('m1', 1, { text: '[from parent Claude session s9]\n\nReview the retry queue.\nThen reply.', fromSession: 's9', sender: { name: 'Claude s941', workItemId: 1 } }),
  message('m2', 2, { text: '[from child Codex session c1] finished:\nNo findings.', fromSession: 'c1', sender: { name: 'Finder (security)', workItemId: 1 } }),
  message('m3', 3, { text: '[from child Codex session c2] failed: usage limit reached', fromSession: 'c2', sender: { name: 'Codex c2', workItemId: 1 } }),
  message('m4', 4, { text: '[from child Codex session c3] stopped by the operator', fromSession: 'c3', sender: { name: 'Codex c3', workItemId: 1 } }),
  message('m5', 5, { text: '[from Claude session s12 · Fix flaky upload test]\nThe fixture is shared.', fromSession: 's12', sender: { name: 'Claude s12', workItemId: 7 } }),
  // The sender session is no longer stored: its line still names it, with nothing to open.
  message('m6', 6, { text: '[from parent Claude session s0]\nGone.' }),
  message('m7', 7, { text: 'Skip the UI files.' }),
  // A paired environment's session and Volant Code: named, with nothing here to open.
  message('m8', 8, { text: '[from Codex session s-9 on laptop · Port the importer]\nRun the Linux tests.', sender: { name: 'Codex s-9 on laptop' } }),
  message('m9', 9, { text: '[from Volant Code]\nYour message to laptop:s-51 was sent.', sender: { name: 'Volant Code' } }),
  // The operator's own messages that start with those lines, with no sender stored, stay the operator's.
  message('m10', 10, { text: '[from Volant Code]\nQuoted.' }),
  message('m11', 11, { text: '[from Codex session s-9 on laptop · Port]\nQuoted.' }),
];

const draw = (host: HTMLElement, open: string[] = []) => {
  const actions = timelineHandlers();

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope, session: session(), items, ...timelineUi(), open: new Set(open), asker: 'Claude', drafting: false, now: Date.now() }, actions, cardHandlers())}
    </MarkdownLinksContext.Provider>,
    host,
  );
  return actions;
};

describe('a message from another session in the timeline', () => {
  it('draws one folded line naming the sender, with its icon and first line, and leaves the operator its own bubbles', () => {
    const host = document.body.appendChild(document.createElement('div'));

    draw(host);
    const lines = [...host.querySelectorAll('li.from-session')];

    expect(lines.map((line) => [[...line.querySelector('.from-icon')!.classList].filter((one) => one !== 'codicon' && one !== 'from-icon').join(' '), line.querySelector('.from-who')!.textContent, line.querySelector('.from-gist')?.textContent ?? null, (line.querySelector('details') as HTMLDetailsElement).open])).toEqual([
      ['codicon-chat-import', 'From parent Claude s941', '— Review the retry queue.', false],
      ['codicon-chat-import finished', 'Finder (security) finished', '— No findings.', false],
      ['codicon-chat-import failed', 'Codex c2 failed', '— usage limit reached', false],
      ['codicon-chat-import stopped', 'Codex c3 stopped', '— stopped by the operator', false],
      ['codicon-chat-import', 'From Claude s12 · Fix flaky upload test', '— The fixture is shared.', false],
      ['codicon-chat-import', 'From parent Claude s0', '— Gone.', false],
      ['codicon-chat-import', 'From Codex s-9 on laptop · Port the importer', '— Run the Linux tests.', false],
      ['codicon-chat-import', 'From Volant Code', '— Your message to laptop:s-51 was sent.', false],
    ]);
    expect([...host.querySelectorAll('li.message')].map((one) => one.getAttribute('data-id'))).toEqual(['m7', 'm10', 'm11']);
    expect(host.querySelector('li[data-id="m6"] button.from-name')).toBeNull();
    expect(host.querySelectorAll('li[data-id="m8"] button.from-name, li[data-id="m9"] button.from-name')).toHaveLength(0);
    render(null, host);
    host.remove();
  });

  it("opens to the text after the sender's line, with Open and Copy, and opens the sender's session from its name", async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const actions = draw(host, ['from:m1']);
    const line = host.querySelector('li[data-id="m1"]')!;

    expect((line.querySelector('details') as HTMLDetailsElement).open).toBe(true);
    expect(line.querySelector('details')!.getAttribute('data-fold')).toBe('from:m1');
    expect(line.querySelector('.from-text')!.textContent).toBe('Review the retry queue.\nThen reply.');
    expect(line.querySelector('.from-open')!.textContent).toBe('Open Claude s941');
    line.querySelector<HTMLElement>('.from-open')!.click();
    host.querySelector<HTMLElement>('li[data-id="m5"] button.from-name')!.click();
    expect(vi.mocked(actions.openSession).mock.calls).toEqual([[1, 's9'], [7, 's12']]);
    // A press on the name leaves the line as it was.
    expect((host.querySelector('li[data-id="m5"] details') as HTMLDetailsElement).open).toBe(false);
    line.querySelector<HTMLElement>('.from-actions .copy')!.click();
    await vi.waitFor(() => expect(vi.mocked(actions.copyText).mock.calls).toEqual([['Review the retry queue.\nThen reply.']]));
    render(null, host);
    host.remove();
  });
});
