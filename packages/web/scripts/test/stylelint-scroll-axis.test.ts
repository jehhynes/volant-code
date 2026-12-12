// @vitest-environment node
import { join } from 'node:path';
import stylelint from 'stylelint';
import { PAGE_ASSETS } from '@volant/web';
import { describe, expect, it } from 'vitest';

const RULE = 'volant/scroll-axis';

/** The rule's warnings on `code`, as `line: text`. */
async function warnings(code: string): Promise<string[]> {
  const { results } = await stylelint.lint({ code, config: { plugins: [join(import.meta.dirname, '../stylelint-scroll-axis.mjs')], rules: { [RULE]: true } } });

  return results[0]!.warnings.map((warning) => `${warning.line}: ${warning.text}`);
}

it('passes the built page, whose boxes that scroll up and down each state their sideways axis', async () => {
  expect(PAGE_ASSETS['page.css']!.body).toMatch(/overflow: hidden auto; overscroll-behavior: contain; touch-action: pan-y pinch-zoom;/);
  expect(await warnings(PAGE_ASSETS['page.css']!.body)).toEqual([]);
});

describe('volant/scroll-axis, which keeps a box that scrolls up and down from scrolling sideways', () => {
  it('refuses overflow-y that scrolls with no overflow-x, flat or nested', async () => {
    const code = ['.a { overflow-y: auto; }', '.b { & .c { overflow-y: scroll; overscroll-behavior: contain; touch-action: pan-y; } }'].join('\n');

    expect(await warnings(code)).toEqual([
      `1: Give ".a" an overflow-x, or list it in the shared rule for boxes that scroll only up and down (shell.css) (${RULE})`,
      `2: Give "& .c" an overflow-x, or list it in the shared rule for boxes that scroll only up and down (shell.css) (${RULE})`,
    ]);
  });

  it('refuses a box that scrolls only up and down without its touch-action or overscroll-behavior', async () => {
    const code = ['.a { overflow: hidden auto; overscroll-behavior: contain; }', '.b { overflow-x: clip; overflow-y: auto; }'].join('\n');

    expect(await warnings(code)).toEqual([
      `1: Give ".a", which scrolls only up and down, touch-action, or list it in the shared rule for such boxes (shell.css) (${RULE})`,
      `2: Give ".b", which scrolls only up and down, touch-action and overscroll-behavior, or list it in the shared rule for such boxes (shell.css) (${RULE})`,
    ]);
  });

  it('resolves each axis as the cascade does: the later declaration wins, unless only the earlier one is !important', async () => {
    const code = [
      '.a { overflow-x: auto; overflow: hidden auto; }',
      '.b { overflow-x: hidden; overflow: auto; }',
      '.c { overflow-x: hidden !important; overflow: auto; }',
      '.d { overflow: hidden auto; overflow-x: auto; }',
    ].join('\n');

    expect((await warnings(code)).map((warning) => warning.split(':')[0])).toEqual(['1', '3']);
  });

  it('accepts a box that scrolls only up and down with all three, one that scrolls both ways, and one that does not scroll up and down', async () => {
    const code = [
      '.a { overflow: hidden auto; overscroll-behavior: contain; touch-action: pan-y pinch-zoom; }',
      '.b { overflow-x: hidden; overflow-y: scroll; overscroll-behavior: none; touch-action: pan-y; }',
      '.c { overflow: auto; }',
      '.d { overflow-x: auto; overflow-y: auto; }',
      '.e { overflow-x: auto; }',
      '.f { overflow: hidden; }',
    ].join('\n');

    expect(await warnings(code)).toEqual([]);
  });
});
