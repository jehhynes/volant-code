import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { cardHandlers, markdownHandlers, message, NOTHING, reply, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';
import type { ItemView } from '@volant/shared/routes/conversationRoutes';

const items: ItemView[] = [
  message('m1', 1, { text: '[from parent Claude session s9]\n\nReview the **retry** queue.\n\n- Then reply.', fromSession: 's9', sender: { name: 'Claude s941', workItemId: 1 } }),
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
  // What this session did: a child is named as the dropdown names it, another by its harness and ID.
  reply('n1', 9.1, { kind: 'note', opening: 'Started a Codex session, c1:\nFind the slow query.\nRead only.' }),
  reply('n2', 9.2, { kind: 'note', opening: 'Sent a message to the Codex session s2 · Review the plan:\nIs it final?' }),
  reply('n3', 9.3, { kind: 'note', opening: 'Stopped the Codex session c1.' }),
  // The operator's own messages that start with those lines, with no sender stored, stay the operator's.
  message('m10', 10, { text: '[from Volant Code]\nQuoted.' }),
  message('m11', 11, { text: '[from Codex session s-9 on laptop · Port]\nQuoted.' }),
];

const draw = (host: HTMLElement, open: string[] = []) => {
  const actions = timelineHandlers();

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope: { ...scope, workItem: { ...scope.workItem!, sessions: [{ sessionId: 'c1', title: 'Finder (security)', state: 'idle', startedAt: 0, harness: 'codex', parentId: 's' }] } }, session: session(), items, ...timelineUi(), open: new Set(open), asker: 'Claude', drafting: false, now: Date.now() }, actions, cardHandlers())}
    </MarkdownLinksContext.Provider>,
    host,
  );
  return actions;
};

describe('a message from another session in the timeline', () => {
  it('draws one folded line for each message and note between agents, with its direction, who and first line, and leaves the operator its own bubbles', () => {
    const host = document.body.appendChild(document.createElement('div'));

    draw(host);
    const lines = [...host.querySelectorAll('li.from-session')];

    expect(lines.map((line) => [/chat-(\w+)/.exec(line.querySelector('.from-icon')!.className)![1], `${line.querySelector('.from-who')!.textContent}${line.querySelector('.from-outcome')?.textContent ?? ''}`, line.querySelector('.from-gist')?.textContent ?? null, line.querySelector('.from-outcome.failed') !== null, line.querySelector('details')?.open ?? null])).toEqual([
      ['import', 'Message from parent Claude s941', '· Review the **retry** queue.', false, false],
      ['import', 'Finder (security) finished', '· No findings.', false, false],
      ['import', 'Codex c2 failed', '· usage limit reached', true, false],
      ['import', 'Codex c3 stopped', '· stopped by the operator', false, false],
      ['import', 'Message from Claude s12', '· Fix flaky upload test · The fixture is shared.', false, false],
      ['import', 'Message from parent Claude s0', '· Gone.', false, false],
      ['import', 'Message from Codex s-9 on laptop', '· Port the importer · Run the Linux tests.', false, false],
      ['import', 'Message from Volant Code', '· Your message to laptop:s-51 was sent.', false, false],
      ['export', 'Started Finder (security)', '· Find the slow query.', false, false],
      ['export', 'Messaged Codex s2', '· Review the plan · Is it final?', false, false],
      // Nothing to open.
      ['export', 'Stopped Finder (security)', null, false, null],
    ]);
    expect([...host.querySelectorAll('li.message')].map((one) => one.getAttribute('data-id'))).toEqual(['m7', 'm10', 'm11']);
    // The line itself holds no link.
    expect(host.querySelector('.from-line :is(a, button)')).toBeNull();
    render(null, host);
    host.remove();
  });

  it("opens to the whole text as Markdown, with Copy and Open, which only a session still stored has", async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const actions = draw(host, ['from:m1', 'from:m6', 'from:n1']);
    const line = host.querySelector('li[data-id="m1"]')!;

    expect((line.querySelector('details') as HTMLDetailsElement).open).toBe(true);
    expect(line.querySelector('details')!.getAttribute('data-fold')).toBe('from:m1');
    expect(line.querySelector('.from-text')!.innerHTML).toMatch(/Review the <strong>retry<\/strong> queue\.[\s\S]*<li>Then reply\.<\/li>/);
    expect(host.querySelector('li[data-id="n1"] .from-text')!.textContent!.trim()).toMatch(/^Find the slow query\.\s+Read only\.$/);
    expect(host.querySelector('li[data-id="m6"] .from-open')).toBeNull();
    expect(line.querySelector('.from-open')!.textContent).toBe('Open Claude s941');
    line.querySelector<HTMLElement>('.from-open')!.click();
    host.querySelector<HTMLElement>('li[data-id="n1"] .from-open')!.click();
    expect(vi.mocked(actions.openSession).mock.calls).toEqual([[1, 's9'], [1, 'c1']]);
    line.querySelector<HTMLElement>('.from-actions .copy')!.click();
    await vi.waitFor(() => expect(vi.mocked(actions.copyText).mock.calls).toEqual([['Review the **retry** queue.\n\n- Then reply.']]));
    render(null, host);
    host.remove();
  });
});
