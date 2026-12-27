import { ENGLISH, PSEUDO } from '@volant/shared/language/language';
import { english } from '@volant/shared/language/texts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hiddenLanguage, loadLanguage, pageLanguage, startLanguage, t } from '../pageTexts.js';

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
