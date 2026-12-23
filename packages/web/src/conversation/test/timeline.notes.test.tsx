import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { cardHandlers, markdownHandlers, NOTHING, reply, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { renderTimeline } from '../timeline.js';

// jsdom lays nothing out, so no line is cut here: a note is a fold only for its later lines or while open. timelineLayout.int.test.ts checks the cut.
const items = [
  reply('n1', 1, { kind: 'note', opening: 'Allowed once from Android · Chrome.' }),
  reply('n2', 2, { kind: 'note', opening: 'Codex is retrying.\nAttempt 2 of 5.' }),
];

const draw = (host: HTMLElement, open: string[] = [], shown = items) =>
  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope, session: session(), items: shown, ...timelineUi(), open: new Set(open), asker: 'Claude', drafting: false, now: Date.now() }, timelineHandlers(), cardHandlers())}
    </MarkdownLinksContext.Provider>,
    host,
  );

describe('a note in the timeline', () => {
  it('draws a note that fits as plain text, and one with more lines as a closed fold of its first line ending in an ellipsis, each under its ID', () => {
    const host = document.body.appendChild(document.createElement('div'));

    draw(host);
    const [short, lines] = [...host.querySelectorAll<HTMLElement>('li.note')];

    expect([short!.dataset['id'], short!.querySelector('summary'), short!.querySelector('.note-text')!.textContent]).toEqual(['n1', null, 'Allowed once from Android · Chrome.']);
    expect([lines!.dataset['id'], lines!.querySelector('details')!.getAttribute('data-fold'), lines!.querySelector('details')!.open, lines!.querySelector('.note-closed')!.textContent, lines!.querySelector('.note-whole')!.textContent]).toEqual(['n2', 'note:n2', false, 'Codex is retrying. …', 'Codex is retrying.\nAttempt 2 of 5.']);
    render(null, host);
    host.remove();
  });

  it('draws output that starts with a Markdown heading as Markdown under that line, and any other lines as written', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    // As Claude Code 2.1.356 prints /context and /usage, shortened.
    const output = [
      reply('context', 1, { kind: 'note', opening: '## Context Usage\n\n**Model:** claude-haiku-5-5  \n**Tokens:** 24k / 400k (6%)\n\n| Category | Tokens |\n|----------|--------|\n| System prompt | 3.3k |' }),
      reply('usage', 2, { kind: 'note', opening: 'You are using your subscription\n\nCurrent session: 12% used\nCurrent week: 34% used' }),
    ];

    draw(host, [], output);
    const [context, usage] = [...host.querySelectorAll<HTMLElement>('li.note')];

    expect([context!.querySelector('summary')!.textContent, context!.querySelector('details')!.open]).toEqual(['Context Usage …', false]);
    expect([context!.querySelector('.note-body strong')!.textContent, [...context!.querySelectorAll('.note-body td')].map((cell) => cell.textContent)]).toEqual(['Model:', ['System prompt', '3.3k']]);
    expect([usage!.querySelector('.note-body'), usage!.querySelector('.note-whole')!.textContent]).toEqual([null, output[1]!.opening]);

    draw(host, ['note:context'], output);
    await vi.waitFor(() => expect(context!.querySelector('summary')!.textContent).toBe('Context Usage'));
    render(null, host);
    host.remove();
  });

  it('draws a note open while its fold is open', () => {
    const host = document.body.appendChild(document.createElement('div'));

    draw(host, ['note:n1', 'note:n2']);
    expect([...host.querySelectorAll('li.note details')].map((one) => [one.getAttribute('data-fold'), (one as HTMLDetailsElement).open])).toEqual([
      ['note:n1', true],
      ['note:n2', true],
    ]);
    render(null, host);
    host.remove();
  });
});
