// @vitest-environment node
import { t } from '../language/pageTexts.js';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS, PAGE_THEMES } from '@volant/web';
import { contrastFailures } from '@volant/domain/theme/color';
import { mergeThemes, parseThemeFile, themeLookup } from '@volant/domain/theme/themeFile';
import { schemeVariables } from './schemes.js';

const require = createRequire(import.meta.url);
const { map, presets } = PAGE_THEMES;

/** Every color key VS Code's 2026 themes and the themes in @shikijs/themes set: the keys VS Code themes use. */
async function knownKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  const dist = dirname(require.resolve('@shikijs/themes'));
  const add = (theme: { colors?: Record<string, unknown> }) => Object.keys(theme.colors ?? {}).forEach((key) => keys.add(key));

  for (const name of ['vc-dark-2026.json', 'vc-light-2026.json']) add(JSON.parse(readFileSync(new URL(`../diff/themes/${name}`, import.meta.url), 'utf8')));
  for (const file of readdirSync(dist).filter((name) => name.endsWith('.mjs') && name !== 'index.mjs')) {
    add(((await import(`@shikijs/themes/${file.slice(0, -'.mjs'.length)}`)) as { default: { colors?: Record<string, unknown> } }).default);
  }

  return keys;
}

describe('the theme map', () => {
  it("maps, derives or marks as the page's own every color variable in theme.css, and names only keys VS Code themes use", async () => {
    expect(map.colors.filter((variable) => variable.kind === null).map((variable) => variable.name)).toEqual([]);
    const known = await knownKeys();

    expect(map.colors.flatMap((variable) => variable.keys).filter((key) => !known.has(key))).toEqual([]);
    expect(map.colors.find((variable) => variable.name === '--vc-accent')?.keys).toEqual(['button.background']);
    expect(map.colors.find((variable) => variable.name === '--vc-on-accent')?.keys).toEqual(['button.foreground']);
    expect(map.colors.find((variable) => variable.name === '--vc-terminal-bright-red')?.keys).toEqual(['terminal.ansiBrightRed']);
    expect(map.colors.find((variable) => variable.name === '--vc-diff-added-line')).toMatchObject({ keys: ['diffEditor.insertedLineBackground'], light: '#9bb955', dark: '#347d39' });
  });

  it("round-trips 2026: its two theme files merged give theme.css's values in each scheme", () => {
    const [light, dark] = (['light', 'dark'] as const).map((scheme) => parseThemeFile(presets[`2026-${scheme}`]!.css, map));

    expect([light!.error, dark!.error, light!.problems, dark!.problems]).toEqual([null, null, [], []]);
    const merged = schemeVariables(mergeThemes(map, light!.values, dark!.values));
    const today = schemeVariables(PAGE_ASSETS['theme.css']!.body);

    for (const scheme of ['light', 'dark'] as const) {
      expect(merged[scheme].size, scheme).toBeGreaterThan(80);
      for (const [name, value] of merged[scheme]) {
        expect(value, `${name} in ${scheme}`).toBe(today[scheme].get(name));
      }
    }
  });
});

/** Each bundled theme's name, scheme, colors set and contrast failures, as measured when it was added; a change in a theme or a pair shows here. */
const RECORDED: Record<string, { label: string; scheme: 'light' | 'dark'; set: number; failures: string[] }> = {
  'github-dark-default': { label: 'GitHub Dark Default', scheme: 'dark', set: 68, failures: ['Placeholder'] },
  'github-light-default': { label: 'GitHub Light Default', scheme: 'light', set: 68, failures: [] },
  'github-dark-high-contrast': { label: 'GitHub Dark High Contrast', scheme: 'dark', set: 68, failures: [] },
  'github-light-high-contrast': { label: 'GitHub Light High Contrast', scheme: 'light', set: 68, failures: [] },
  'catppuccin-mocha': { label: 'Catppuccin Mocha', scheme: 'dark', set: 81, failures: ['Placeholder'] },
  'catppuccin-macchiato': { label: 'Catppuccin Macchiato', scheme: 'dark', set: 81, failures: ['Menu row', 'Placeholder'] },
  'catppuccin-frappe': { label: 'Catppuccin Frappé', scheme: 'dark', set: 81, failures: ['Menu row', 'Placeholder'] },
  'catppuccin-latte': { label: 'Catppuccin Latte', scheme: 'light', set: 81, failures: ['Link on the side bar', 'Link on the editor', 'Menu row', 'Button label', 'Badge label', 'Placeholder', 'Console cursor'] },
  'gruvbox-dark-medium': { label: 'Gruvbox Dark Medium', scheme: 'dark', set: 61, failures: ['Badge label', 'Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor'] },
  'gruvbox-light-medium': { label: 'Gruvbox Light Medium', scheme: 'light', set: 61, failures: ['Selected row', 'Badge label', 'Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor'] },
  'solarized-dark': { label: 'Solarized Dark', scheme: 'dark', set: 35, failures: ['Muted text on the editor', 'Link on the side bar', 'Link on the editor', 'Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor'] },
  'solarized-light': {
    label: 'Solarized Light',
    scheme: 'light',
    set: 35,
    failures: ['Text on the side bar', 'Link on the side bar', 'Link on the editor', 'Code text', 'Selected row', 'Menu row', 'Button label', 'Badge label', 'Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor'],
  },
  nord: { label: 'Nord', scheme: 'dark', set: 69, failures: ['Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor'] },
  dracula: { label: 'Dracula Theme', scheme: 'dark', set: 54, failures: ['Muted text on the side bar', 'Muted text on the editor', 'Link on the side bar', 'Link on the editor', 'Placeholder'] },
  'one-dark-pro': { label: 'One Dark Pro', scheme: 'dark', set: 49, failures: ['Focus ring on the side bar', 'Focus ring on the editor'] },
  'tokyo-night': {
    label: 'Tokyo Night',
    scheme: 'dark',
    set: 75,
    failures: ['Text on the side bar', 'Text on the editor', 'Muted text on the side bar', 'Muted text on the editor', 'Link on the editor', 'Menu row', 'Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor', 'Console text'],
  },
  'rose-pine': { label: 'Rosé Pine', scheme: 'dark', set: 80, failures: ['Focus ring on the side bar', 'Focus ring on the editor'] },
  'rose-pine-dawn': {
    label: 'Rosé Pine Dawn',
    scheme: 'light',
    set: 80,
    failures: ['Muted text on the side bar', 'Muted text on the editor', 'Link on the side bar', 'Link on the editor', 'Button label', 'Badge label', 'Placeholder', 'Focus ring on the side bar', 'Focus ring on the editor', 'Console cursor'],
  },
  monokai: { label: 'Monokai', scheme: 'dark', set: 38, failures: ['Muted text on the side bar', 'Muted text on the editor', 'Selected row', 'Placeholder'] },
};

describe('the bundled themes', () => {
  it('ship 2026 Light and Dark and each recorded theme, which checks clean, with its colors set and its contrast failures as recorded', () => {
    expect(Object.keys(presets)).toEqual(['2026-light', '2026-dark', ...Object.keys(RECORDED)]);

    for (const [id, recorded] of Object.entries(RECORDED)) {
      const preset = presets[id]!;
      const file = parseThemeFile(preset.css, map);
      const failures = contrastFailures(themeLookup(map, preset.scheme, file.values), preset.scheme).map(({ pair }) => t(pair.label));
      const set = map.colors.filter((variable) => variable.kind === 'mapped' && file.values.has(variable.name)).length;

      expect({ label: preset.label, scheme: file.scheme, set, failures, problems: file.problems, error: file.error }, id).toEqual({ ...recorded, problems: [], error: null });
      expect(JSON.parse(preset.tokens!).tokenColors.length, id).toBeGreaterThan(10);
    }
  });

  it("writes Monokai from its own colors: the editor's background, literal console colors, a commented gap and placed status colors", () => {
    const css = presets['monokai']!.css;

    expect(css).toContain('  --vc-content: #272822; /* editor.background */\n');
    expect(css).toContain('  --vc-terminal-background: #272822; /* editor.background */\n');
    expect(css).toContain('  --vc-terminal-bright-red: #f92672; /* terminal.ansiBrightRed */\n');
    expect(css).toContain("  /* --vc-placeholder: #8C8C8C; */ /* input.placeholderForeground: not set; 2026 Dark's */\n");
    expect(css).toMatch(/\n {2}--vc-status-warning: #[0-9a-f]{6}; \/\* the page's own: placed for 3:1/);
    expect(css).toMatch(/^\/\*\n \* Monokai \(dark\), from monokai in @shikijs\/themes 4\.6\.1 \(MIT\)\.\n \* 38 of 86 colors set;/);
  });

  it("writes GitHub Light Default's translucent selection as it is", () => {
    expect(presets['github-light-default']!.css).toMatch(/\n {2}--vc-selection: #[0-9a-f]{8}; \/\* list\.activeSelectionBackground \*\/\n/);
  });
});
