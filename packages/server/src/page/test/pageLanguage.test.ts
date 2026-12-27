import { PAGE_ASSETS } from '@volant/web';
import { expect, it } from 'vitest';
import { withLanguage } from '../pageLanguage.js';

it('names the language chosen in the page, and a build from source', () => {
  const page = { mime: 'text/html', body: PAGE_ASSETS['index.html']!.body };

  expect(withLanguage(page, 'system', false)!.body).toContain('<meta name="volant-language" content="system">');
  expect(withLanguage(page, 'en-XA', true)!.body).toContain('<meta name="volant-language" content="en-XA" data-preview>');
  expect(withLanguage(null, 'en', false)).toBeNull();
});
