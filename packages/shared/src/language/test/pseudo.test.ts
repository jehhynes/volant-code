import { expect, it } from 'vitest';
import { pseudoText } from '../pseudo.js';

it('accents the letters, keeps the values, the link tags and the code, and is in brackets and at least 40% longer', () => {
  const text = pseudoText('Showing {{count}} lines.');

  expect(text).toMatch(/^\[Šĥöŵîñĝ \{\{count\}\} ļîñéš\. .*\]$/);
  expect(pseudoText('Open <code>chrome://extensions</code> or <a>the page</a>.')).toMatch(/^\[Öþéñ <code>chrome:\/\/extensions<\/code> öŕ <a>ţĥé þåĝé<\/a>\./);
  expect(text.length).toBeGreaterThanOrEqual('Showing {{count}} lines.'.length * 1.4);
});
