// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { tipTitles } from '../check-tips.mjs';

describe('check-tips', () => {
  it("refuses an element's title in JSX, an HTML string or setAttribute, and keeps an iframe's, an option's and a component's", () => {
    const text = [
      '<button title="More" aria-label="More"></button>;',
      '<span data-tip="Full name">Name</span>;',
      '<iframe title="Plugin" src="x"></iframe>;',
      '<option value="a" title="D:/a">a</option>;',
      '<ModalFrame title="Settings">x</ModalFrame>;',
      'const html = `<a class="path-link" title="${href}">`;',
      "const tip = '<span title=\"x\"></span>';",
      "button.setAttribute('title', 'Copied');",
      "button.setAttribute('data-tip', 'Copied');",
      '// a title="x" in a comment is not an attribute',
    ].join('\n');

    expect(tipTitles('a.tsx', text)).toEqual([1, 6, 7, 8]);
  });
});
