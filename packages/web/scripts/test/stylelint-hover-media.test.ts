// @vitest-environment node
import { join } from 'node:path';
import stylelint from 'stylelint';
import { PAGE_ASSETS } from '@volant/web';
import { describe, expect, it } from 'vitest';

const RULE = 'volant/hover-in-hover-media';

/** The rule's warnings on `code`, as `line: text`. */
async function warnings(code: string): Promise<string[]> {
  const { results } = await stylelint.lint({ code, config: { plugins: [join(import.meta.dirname, '../stylelint-hover-media.mjs')], rules: { [RULE]: true } } });

  return results[0]!.warnings.map((warning) => `${warning.line}: ${warning.text}`);
}

it("keeps every :hover style of the built page in @media (hover: hover), but for the scroll pane's touch-adjustment rule, which sets nothing visible", async () => {
  expect(PAGE_ASSETS['page.css']!.body.match(/:hover\b/g)!.length).toBeGreaterThan(50);
  const flagged = (await warnings(PAGE_ASSETS['page.css']!.body)).map((warning) => /Put "([^"]*)"/.exec(warning)![1]!.trim());

  expect(flagged.every((selector) => /^(\.scroll|&) :hover$/.test(selector)), flagged.join('\n')).toBe(true);
});

describe('volant/hover-in-hover-media, which keeps :hover styles off touch screens', () => {
  it('refuses a :hover rule outside @media (hover: hover), flat or nested, in a list or under :not()', async () => {
    const code = ['.a:hover { color: red; }', '.b { &:hover, &.open { color: red; } }', '.c:not(:hover) .d { visibility: hidden; }', '.e:is(.f, :hover) { color: red; }'].join('\n');

    expect(await warnings(code)).toEqual([
      `1: Put ".a:hover" inside @media (hover: hover), so a touch leaves no hover style behind (${RULE})`,
      `2: Put "&:hover, &.open" inside @media (hover: hover), so a touch leaves no hover style behind (${RULE})`,
      `3: Put ".c:not(:hover) .d" inside @media (hover: hover), so a touch leaves no hover style behind (${RULE})`,
      `4: Put ".e:is(.f, :hover)" inside @media (hover: hover), so a touch leaves no hover style behind (${RULE})`,
    ]);
  });

  it('refuses a :hover rule under a @media that also matches a touch screen', async () => {
    const code = ['@media (hover: none), (pointer: coarse) { .a:hover { color: red; } }', '@media (hover: hover), (pointer: coarse) { .b:hover { color: red; } }', '@media not all and (hover: hover) { .c:hover { color: red; } }', '@media (min-width: 600px) { .d:hover { color: red; } }'].join('\n');

    expect((await warnings(code)).map((warning) => warning.split(':')[0])).toEqual(['1', '2', '3', '4']);
  });

  it('accepts a :hover rule inside @media (hover: hover), with or without (pointer: fine), at any depth', async () => {
    const code = ['@media (hover: hover) { .a:hover { color: red; } }', '@media (hover:hover) and (pointer: fine) { .b:hover { color: red; } }', '.c { @media (hover: hover) { &:hover { color: red; } } }', '@media (hover: hover) { @container (min-width: 1px) { .d:hover { color: red; } } }'].join('\n');

    expect(await warnings(code)).toEqual([]);
  });

  it('ignores other pseudo-classes and :hover in comments or attribute values', async () => {
    const code = ['.a:focus-visible, .a:active { color: red; }', '.b:hovering { color: red; }', '.c[title=":hover"] { color: red; }', '.d /* :hover */ { color: red; }'].join('\n');

    expect(await warnings(code)).toEqual([]);
  });
});
