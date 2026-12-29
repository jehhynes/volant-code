import type { ContrastPair } from '../color.js';
import { describe, expect, it } from 'vitest';
import { adaptTheme, placeColors } from '../adapter.js';
import { contrast, contrastFailures, evaluate, hexColor, hexOf } from '../color.js';
import { coverage, mergeThemes, parseThemeFile } from '../themeFile.js';
import { readThemeMap } from '../themeMap.js';

// A theme.css in small: mapped, derived and page-own variables, a prose note, and a variable with two keys.
const THEME_CSS = `/* The head. */
:root {
  --vc-accent: #2F5EEA; /* button.background */
  --vc-foreground: light-dark(#202020, #BFBFBF); /* foreground, menu.foreground */
  --vc-content: light-dark(#FFFFFF, #121314); /* editor.background */
  --vc-chrome: light-dark(#FAFAFD, #191A1B); /* sideBar.background */
  --vc-hover: light-dark(#00000014, #FFFFFF14); /* list.hoverBackground */
  --vc-selection: light-dark(#00000025, #FFFFFF22); /* list.activeSelectionBackground */
  --vc-link: light-dark(var(--vc-accent), oklch(from var(--vc-accent) calc(l + 0.18) c h)); /* the accent's: prose */
  --vc-terminal-red: #CD3131; /* terminal.ansiRed */
  --vc-tint: 14%;
}
/* The page's own colors. */
:root {
  --vc-status-warning: light-dark(#A37A00, #F2CC0C);
  --vc-status-error: light-dark(#8F0A14, #F14C4C);
  --vc-status-turn: light-dark(#005FB8, #3794FF);
}`;
const TOKENS_CSS = ':root {\n  --vc-font: system-ui, sans-serif;\n  --vc-font-size: 13px;\n  --vc-space: 4px;\n  --vc-roundness: 4px;\n}';
const map = readThemeMap(THEME_CSS, TOKENS_CSS);

describe('the theme map', () => {
  it('reads each color variable with its keys, halves and kind, and the layout bases tokens.css sets', () => {
    expect(map.colors.map(({ name, keys, kind }) => [name, keys, kind])).toEqual([
      ['--vc-accent', ['button.background'], 'mapped'],
      ['--vc-foreground', ['foreground', 'menu.foreground'], 'mapped'],
      ['--vc-content', ['editor.background'], 'mapped'],
      ['--vc-chrome', ['sideBar.background'], 'mapped'],
      ['--vc-hover', ['list.hoverBackground'], 'mapped'],
      ['--vc-selection', ['list.activeSelectionBackground'], 'mapped'],
      ['--vc-link', [], 'derived'],
      ['--vc-terminal-red', ['terminal.ansiRed'], 'mapped'],
      ['--vc-status-warning', [], 'own'],
      ['--vc-status-error', [], 'own'],
      ['--vc-status-turn', [], 'own'],
    ]);
    expect(map.colors.find((one) => one.name === '--vc-link')).toMatchObject({ light: 'var(--vc-accent)', dark: 'oklch(from var(--vc-accent) calc(l + 0.18) c h)' });
    expect(map.layout).toMatchObject({ '--vc-font': 'system-ui, sans-serif', '--vc-font-size': '13px', '--vc-hairline': '' });
  });
});

describe('a theme file', () => {
  const file = (lines: string) => parseThemeFile(`/* Mine. */\n:root {\n  color-scheme: dark;\n${lines}\n}\n`, map);

  it('takes its colors and layout bases, and its scheme', () => {
    const parsed = file('  --vc-foreground: #f8f8f2; /* foreground */\n  /* --vc-content: #000000; */\n  --vc-terminal-red: #c4265e;\n  --vc-font-size: 14px;\n  --vc-font: "Fira Sans", sans-serif;');

    expect(parsed).toMatchObject({ scheme: 'dark', problems: [], error: null });
    expect([...parsed.values]).toEqual([['--vc-foreground', '#f8f8f2'], ['--vc-terminal-red', '#c4265e'], ['--vc-font-size', '14px'], ['--vc-font', '"Fira Sans", sans-serif']]);
    expect(coverage(map, parsed.values)).toEqual({ set: 2, total: 7 });
  });

  it('rejects a declaration without its ; at the line it is on', () => {
    const parsed = file('  --vc-chrome: #1e1f1c; /* sideBar.background */\n  --vc-hover: #414339  /* list.hoverBackground */\n  --vc-content: #272822;');

    expect(parsed.error).toEqual({ line: 5, message: '--vc-hover has no ; at its end.' });
    expect(parsed.values.size).toBe(0);
  });

  it('rejects text outside one :root block, an unclosed comment or block, and a file that names no scheme', () => {
    expect(parseThemeFile('body { color: red; }', map).error?.message).toBe('Only comments may come before :root {.');
    expect(parseThemeFile(':root { color-scheme: dark; }\n:root { }', map).error).toEqual({ line: 2, message: 'Only comments may come after the :root block.' });
    expect(parseThemeFile('/* open\n:root { color-scheme: dark; }', map).error?.message).toBe('A comment is not closed with */.');
    expect(parseThemeFile(':root {\n  color-scheme: dark;\n', map).error?.message).toBe('The :root block is not closed with }.');
    expect(parseThemeFile(':root { --vc-foreground: #fff; }', map).error?.message).toMatch(/^The file does not set a color scheme/);
  });

  it('skips and lists an unknown variable, a value that is not a color, a console color that is not hex, any other property and a bad layout value', () => {
    const parsed = file('  --vc-forground: #fff;\n  --vc-chrome: 12px;\n  --vc-terminal-red: rgb(1 2 3);\n  color: red;\n  --vc-space: 1em;\n  --vc-target: 50px;\n  --vc-hover: rgb(bogus);\n  --vc-selection: color-mix(in srgb, var(--vc-chrome) calc(var(--vc-tint) * 2), transparent);\n  --vc-content: #272822;');

    expect(parsed.error).toBeNull();
    expect([...parsed.values]).toEqual([['--vc-selection', 'color-mix(in srgb, var(--vc-chrome) calc(var(--vc-tint) * 2), transparent)'], ['--vc-content', '#272822']]);
    expect(parsed.problems.map(({ line, message }) => `${line}: ${message.split(' ')[0]}`)).toEqual(['4: --vc-forground', '5: --vc-chrome', '6: --vc-terminal-red', '7: color', '8: --vc-space', '9: --vc-target', '10: --vc-hover']);
  });
});

describe('the merged stylesheet', () => {
  it("writes a variable either theme sets as light-dark(), theme.css's value on the side that leaves it out, and a layout base once, the dark theme's first", () => {
    const light = new Map([['--vc-chrome', '#eeeeee'], ['--vc-font-size', '12px']]);
    const dark = new Map([['--vc-foreground', '#f8f8f2'], ['--vc-chrome', '#1e1f1c'], ['--vc-font-size', '14px'], ['--vc-space', '5px']]);

    expect(mergeThemes(map, light, dark)).toBe(':root {\n  --vc-foreground: light-dark(#202020, #f8f8f2);\n  --vc-chrome: light-dark(#eeeeee, #1e1f1c);\n  --vc-font-size: 14px;\n  --vc-space: 5px;\n}\n');
    expect(mergeThemes(map, light, null)).toBe(':root {\n  --vc-chrome: light-dark(#eeeeee, #191A1B);\n  --vc-font-size: 12px;\n}\n');
    expect(mergeThemes(map, null, null)).toBe('');
  });
});

describe('colors', () => {
  const lookup = (values: Record<string, string>) => (name: string) => values[name];

  it('evaluates hex, rgb(), hsl(), oklch(), color-mix() and the relative colors theme.css writes', () => {
    const hex = (text: string, values: Record<string, string> = {}) => hexOf(evaluate(text, lookup(values))!);

    expect(hex('#abc')).toBe('#aabbcc');
    expect(hex('rgba(0, 0, 0, 0.5)')).toBe('#00000080');
    expect(hex('rgb(255 0 0 / 50%)')).toBe('#ff000080');
    expect(hex('hsl(120 100% 25%)')).toBe('#008000');
    expect(hex('oklch(0.628 0.2577 29.23)')).toBe('#ff0000');
    expect(hex('color-mix(in srgb, #ffffff 50%, #000000)')).toBe('#808080');
    expect(hex('color-mix(in srgb, var(--a) calc(var(--t) * 18 / 14), transparent)', { '--a': '#2F5EEA', '--t': '14%' })).toBe('#2f5eea2e');
    expect(hex('rgb(from var(--a) r g b / calc(179 / 255))', { '--a': '#7AA2FF' })).toBe('#7aa2ffb3');
    // theme.css's own offset: #2F5EEA's lighter step is #7AA2FF.
    expect(hex('oklch(from var(--a) calc(l + 0.1843) calc(c * 0.6568) calc(h + 0.089))', { '--a': '#2F5EEA' })).toBe('#7aa2ff');
    expect(evaluate('var(--missing)', lookup({}))).toBeNull();
    expect(evaluate('12px', lookup({}))).toBeNull();
  });

  it('lists the pairs under their minimum, a translucent background laid over what it lies on', () => {
    const values = { '--vc-foreground': '#777777', '--vc-chrome': '#ffffff', '--vc-content': '#ffffff' };
    const pairs: ContrastPair[] = [
      { label: 'settings.contrast.code.label', text: '--vc-foreground', background: '--vc-chrome', min: 4.5 },
      { label: 'settings.contrast.badge.label', text: '--vc-foreground', background: '--vc-chrome', min: 3 },
      { label: 'settings.contrast.menuRow.label', text: '--vc-unknown', background: '--vc-chrome', min: 3 },
    ];
    const failures = contrastFailures(lookup(values), 'light', pairs);

    expect(failures.map(({ pair, ratio }) => [pair.label, ratio.toFixed(2)])).toEqual([['settings.contrast.code.label', '4.48']]);
  });
});

describe('the adapter', () => {
  const theme = {
    name: 'mono',
    displayName: 'Mono Dark',
    type: 'dark',
    colors: { 'editor.background': '#272822', 'sideBar.background': '#1e1f1c', 'menu.foreground': '#f8f8f2', 'list.activeSelectionBackground': '#75715e', 'terminal.ansiRed': '#c4265e', 'button.background': 'not a color' },
    tokenColors: [{ scope: 'comment', settings: { foreground: '#75715e' } }],
  };
  const adapted = adaptTheme(theme, map, 'mono-dark', 'a test');

  it('writes the first key the theme sets, and comments out a gap at 2026 Dark\'s color', () => {
    expect(adapted).toMatchObject({ scheme: 'dark', label: 'Mono Dark', coverage: { set: 5, total: 7 } });
    expect(adapted.css).toContain('  --vc-foreground: #f8f8f2; /* menu.foreground */\n');
    expect(adapted.css).toContain('  --vc-terminal-red: #c4265e; /* terminal.ansiRed */\n');
    expect(adapted.css).toContain("  /* --vc-accent: #2F5EEA; */ /* button.background: not set; 2026 Dark's */\n");
    expect(adapted.css).toContain("  /* --vc-hover: #FFFFFF14; */ /* list.hoverBackground: not set; 2026 Dark's */\n");
    expect(adapted.css).toContain('  /* --vc-font-size: 13px; */ /* the same in both schemes */\n');
    expect(adapted.css).not.toContain('--vc-link');
    expect(adapted.css).toMatch(/^\/\*\n \* Mono Dark \(dark\), from a test\.\n \* 5 of 7 colors set;/);
  });

  it('places the status colors for 3:1 on its side bar, editor and rows, and the file it writes checks clean', () => {
    const parsed = parseThemeFile(adapted.css, map);
    const surfaces = ['#272822', '#1e1f1c', '#75715e'].map((hex) => hexColor(hex)!);

    expect(parsed).toMatchObject({ scheme: 'dark', problems: [], error: null });
    for (const name of ['--vc-status-warning', '--vc-status-error', '--vc-status-turn']) {
      for (const surface of surfaces) {
        expect(contrast(hexColor(parsed.values.get(name)!)!, surface), `${name} on ${hexOf(surface)}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('keeps colors that already show, and moves the others together', () => {
    const [amber, red] = [hexColor('#F2CC0C')!, hexColor('#F14C4C')!];

    expect(placeColors([amber, red], [hexColor('#121314')!])).toEqual([amber, red]);
    expect(placeColors([amber, red], [hexColor('#ffffff')!]).every((color) => contrast(color, hexColor('#ffffff')!) >= 3)).toBe(true);
  });

  it("writes the token file with the theme's tokenColors and its editor's colors", () => {
    expect(JSON.parse(adapted.tokens)).toEqual({ name: 'mono-dark', type: 'dark', colors: { 'editor.background': '#272822' }, tokenColors: theme.tokenColors });
  });
});
