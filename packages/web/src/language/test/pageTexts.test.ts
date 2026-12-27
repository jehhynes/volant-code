import { ENGLISH, PSEUDO } from '@volant/shared/language/language';
import { english } from '@volant/shared/language/texts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatNumber, hiddenLanguage, loadLanguage, pageLanguage, startLanguage, t, timeAgo, timeAt } from '../pageTexts.js';

const KEY = 'common.languageNeedsReload.note';

/** index.html's meta tag as the server fills it. */
const chosen = (language: string, preview = false): void => {
  document.head.innerHTML = `<meta name="volant-language" content="${language}"${preview ? ' data-preview' : ''}>`;
};
const answers = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

afterEach(() => {
  document.head.innerHTML = '';
  startLanguage(english);
  vi.restoreAllMocks();
});

describe('loadLanguage', () => {
  it('reads the file of the language chosen, whose text the page then shows', async () => {
    chosen(PSEUDO);

    const read = answers({ [KEY]: '[Ŕéļöåð]' });

    startLanguage(await loadLanguage(read as unknown as typeof fetch, ['en-GB']));
    expect(read).toHaveBeenCalledWith(`/page/language-${PSEUDO}.json`, expect.objectContaining({ credentials: 'same-origin' }));
    expect([pageLanguage(), t(KEY)]).toEqual([PSEUDO, '[Ŕéļöåð]']);
  });

  it('reads no file for English, chosen or the browser’s', async () => {
    const read = answers({});

    for (const choice of ['en', 'system']) {
      chosen(choice);
      expect((await loadLanguage(read as unknown as typeof fetch, ['en-GB'])).language).toBe(ENGLISH);
    }

    expect(read).not.toHaveBeenCalled();
  });

  it('starts in English where the file is missing, is no JSON or does not come in time', async () => {
    chosen(PSEUDO);

    const never = vi.fn((_url: unknown, init: RequestInit) => new Promise<Response>((_, refuse) => init.signal!.addEventListener('abort', () => refuse(new Error('aborted')))));
    const late = new AbortController();

    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);

    const waiting = loadLanguage(never as unknown as typeof fetch, []);

    late.abort();
    expect((await waiting).language).toBe(ENGLISH);
    expect((await loadLanguage(answers({}, 404) as unknown as typeof fetch, [])).language).toBe(ENGLISH);
    expect((await loadLanguage((async () => new Response('<html>')) as unknown as typeof fetch, [])).language).toBe(ENGLISH);
  });
});

it('hides the pseudo-language in a release, and no other language', () => {
  chosen('system');
  expect([hiddenLanguage(PSEUDO), hiddenLanguage(ENGLISH)]).toEqual([true, false]);
  chosen('system', true);
  expect(hiddenLanguage(PSEUDO)).toBe(false);
});

it("writes dates and numbers for the browser's region beside English text", async () => {
  chosen('system');

  const at = new Date(2026, 10, 24, 20, 5).getTime();
  const later = new Date(2026, 10, 27).getTime();

  expect([formatNumber(2181), timeAt(at, later)]).toEqual(['2,181', 'Tue, Nov 24, 8:05 PM']);
  startLanguage(await loadLanguage(answers({}) as unknown as typeof fetch, ['fr-FR', 'en-ZA']));
  expect(formatNumber(2181)).toBe('2\u00a0181');
  expect(timeAt(at, later)).toMatch(/24 Nov.*20:05/);
});

it('says how long ago in the largest whole unit', () => {
  const now = new Date(2026, 10, 27, 15, 30).getTime();

  expect([20_000, 60_000, 59 * 60_000, 2 * 3_600_000, 23 * 3_600_000, 25 * 3_600_000, 72 * 3_600_000].map((ago) => timeAgo(now - ago, now))).toEqual(['just now', '1 min ago', '59 min ago', '2 h ago', '23 h ago', '1 d ago', '3 d ago']);
});
