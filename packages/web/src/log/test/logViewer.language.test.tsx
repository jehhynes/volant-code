import { ENGLISH_MESSAGES } from '@volant/shared/language/messages';
import { PSEUDO } from '@volant/shared/language/language';
import { pseudoText } from '@volant/shared/language/pseudo';
import { createTexts, english } from '@volant/shared/language/texts';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startLanguage } from '../../language/pageTexts.js';
import { LogViewer } from '../logViewer.js';

const TEXT = '2026-11-26T10:00:03.000Z error server: boom\n2026-11-26T10:00:04.000Z info  server: listening\n';
/** What the log itself holds, which no language file does: its lines, their days, and its areas in the filters. */
const DATA = '.server-log-line, .server-log-day, [data-area="server"], #server-log-sheet-area option:not(:first-child)';

let host: HTMLElement;

const answer = (body: Record<string, unknown>, ok = true) => ({ ok, json: async () => body }) as Response;
const log = (extra: Record<string, unknown> = {}) => answer({ text: TEXT, more: true, limited: false, missing: false, file: 'f1', size: TEXT.length, ...extra });

/** The texts and names shown that hold a word outside every message's brackets: text the language files do not hold. */
function untranslated(): string[] {
  const shown: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

  while (walker.nextNode()) if (walker.currentNode.parentElement!.closest(DATA) === null) shown.push(walker.currentNode.textContent!);
  for (const element of document.body.querySelectorAll('*')) {
    if (element.closest(DATA) === null) for (const name of ['aria-label', 'data-tip', 'placeholder', 'title', 'alt']) shown.push(element.getAttribute(name) ?? '');
  }

  return shown.filter((text) => {
    let rest = text;

    // A message can hold another as a value.
    while (/\[[^[\]]*\]/.test(rest)) rest = rest.replace(/\[[^[\]]*\]/g, '');
    return /\p{L}{2}/u.test(rest);
  });
}

const draw = async (read: unknown, phone: boolean): Promise<void> => {
  await act(() => render(<LogViewer fetch={read as typeof fetch} phone={phone} />, host));
  await act(async () => { await Promise.resolve(); });
};
const press = async (selector: string): Promise<void> => { await act(() => document.querySelector<HTMLElement>(selector)!.click()); };

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.replaceChildren(host);
  startLanguage(createTexts(PSEUDO, Object.fromEntries(Object.entries(ENGLISH_MESSAGES).map(([key, text]) => [key, pseudoText(text)])), 'en-US'));
});

afterEach(() => {
  act(() => render(null, host));
  startLanguage(english);
  vi.useRealTimers();
});

describe('the log viewer in another language', () => {
  it('finds a text that no language file holds', () => {
    host.innerHTML = '<button aria-label="Close">[Þåûšé] · 2</button>';
    expect(untranslated()).toEqual(['Close']);
  });

  it('shows every text and name from the language files, in its bar and each menu', async () => {
    await draw(vi.fn().mockResolvedValue(log()), false);
    expect(host.textContent).toContain('[');
    expect(untranslated()).toEqual([]);

    for (const menu of ['.server-log-source', '.server-log-filters', '.server-log-more']) {
      await press(menu);
      expect(host.querySelector('[role^=menuitem]'), menu).not.toBeNull();
      expect(untranslated(), menu).toEqual([]);
      await press(menu);
    }

    await press('.server-log-pause');
    expect(untranslated()).toEqual([]);
  });

  it('shows every text and name from the language files on a phone, in its filters too', async () => {
    await draw(vi.fn().mockResolvedValue(log()), true);
    await press('.server-log-filters');
    expect(document.querySelector('.server-log-sheet')).not.toBeNull();
    expect(untranslated()).toEqual([]);
  });

  it("shows the server's refusal in the page's language, and its English for a key this build does not have", async () => {
    await draw(vi.fn().mockResolvedValue(answer({ error: 'The server log could not be read.', message: { key: 'log.unreadable.error' } }, false)), false);
    expect(host.querySelector('.server-log-failing')!.textContent).toContain(pseudoText('The server log could not be read.'));
    expect(untranslated()).toEqual([]);

    act(() => render(null, host));
    await draw(vi.fn().mockResolvedValue(answer({ error: 'The disk is full.', message: { key: 'log.diskFull.error' } }, false)), false);
    expect(host.querySelector('.server-log-failing')!.textContent).toContain('The disk is full.');
  });
});
