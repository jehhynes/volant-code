// The adapter: a VS Code colour theme as a Volant theme file and its token file. Each mapped variable takes the first of its keys the theme sets;
// one it sets none of stays commented out at 2026's colour; the page's own status colours are placed for the theme.
import { contrast, evaluate, fromOklch, hexColour, hexOf, over, toOklch } from './colour.js';
import type { Rgba } from './colour.js';
import { coverage, themeLookup, writeThemeFile } from './themeFile.js';
import type { ThemeLine, ThemeScheme } from './themeFile.js';
import { LAYOUT_VARIABLES, STATUS_VARIABLES } from './themeMap.js';
import type { ThemeMap } from './themeMap.js';

/** A VS Code colour theme's JSON, its includes resolved. */
export interface VsCodeTheme {
  name?: string;
  displayName?: string;
  type?: string;
  colors?: Record<string, unknown>;
  tokenColors?: unknown[];
}

export interface AdaptedTheme {
  scheme: ThemeScheme;
  label: string;
  /** The theme file. */
  css: string;
  /** The token file, `<id>.tokens.json`: a minimal VS Code theme Shiki reads, the theme's `tokenColors` with its editor's colours. */
  tokens: string;
  coverage: { set: number; total: number };
}

/** The keys the token file keeps beside `tokenColors`: the editor's colours, and the git colours the diff viewer marks changes with. */
const TOKEN_COLOURS = ['editor.background', 'editor.foreground', 'gitDecoration.addedResourceForeground', 'gitDecoration.deletedResourceForeground', 'gitDecoration.modifiedResourceForeground'];

/** A theme's colour for `key` as `#rrggbb` or `#rrggbbaa`; null for one it leaves out or does not write as hex. */
function hexAt(colors: Record<string, unknown>, key: string): string | null {
  const value = colors[key];
  const colour = typeof value === 'string' ? hexColour(value) : null;

  return colour === null ? null : hexOf(colour);
}

/** Whether every colour keeps `min` on every surface. */
const keeps = (colours: readonly Rgba[], surfaces: readonly Rgba[], min: number): boolean => colours.every((colour) => surfaces.every((surface) => contrast(colour, surface) >= min));

/**
 * The status colours moved together in OKLCH lightness, keeping their hues and the gaps between them, by the least step that gives each `min`
 * on every surface; as they are when they already do or no step does.
 */
export function placeColours(colours: readonly Rgba[], surfaces: readonly Rgba[], min = 3): Rgba[] {
  if (keeps(colours, surfaces, min)) return [...colours];

  for (let step = 1; step <= 100; step++) {
    for (const direction of [1, -1]) {
      const moved = colours.map((colour) => {
        const [l, c, h] = toOklch(colour);

        return fromOklch(Math.min(1, Math.max(0, l + (direction * step) / 100)), c, h);
      });

      if (keeps(moved, surfaces, min)) return moved;
    }
  }

  return [...colours];
}

/** 2026 Light or 2026 Dark, the built-in theme, as a theme file: theme.css's half for the scheme, every mapped and status colour set. */
export function builtInTheme(map: ThemeMap, scheme: ThemeScheme): string {
  const half = (variable: ThemeMap['colours'][number]): string => (scheme === 'light' ? variable.light : variable.dark);
  const lines: ThemeLine[] = [
    ...map.colours.filter((variable) => variable.kind === 'mapped').map((variable) => ({ name: variable.name, value: half(variable), note: variable.keys.join(', ') })),
    ...map.colours.filter((variable) => (STATUS_VARIABLES as readonly string[]).includes(variable.name)).map((variable) => ({ name: variable.name, value: half(variable), note: "the page's own" })),
    ...LAYOUT_VARIABLES.map((name) => ({ name, value: map.layout[name]!, note: 'the same in both schemes', off: true })),
  ];

  return writeThemeFile([`2026 ${scheme === 'light' ? 'Light' : 'Dark'}, the page's built-in theme: theme.css's ${scheme} values.`, 'Reload the page to show an edit.'], scheme, lines);
}

/** Adapts `theme`, whose source `source` names in the header, against `map`; `id` names its token file. */
export function adaptTheme(theme: VsCodeTheme, map: ThemeMap, id: string, source: string): AdaptedTheme {
  const scheme: ThemeScheme = theme.type === 'light' || theme.type === 'hc-light' ? 'light' : 'dark';
  const label = theme.displayName ?? theme.name ?? id;
  const colors = theme.colors ?? {};
  const schemeName = `2026 ${scheme === 'light' ? 'Light' : 'Dark'}`;
  const values = new Map<string, string>();
  const lines: ThemeLine[] = map.colours
    .filter((variable) => variable.kind === 'mapped')
    .map(({ name, keys, light, dark }) => {
      const key = keys.find((one) => hexAt(colors, one) !== null);

      if (key === undefined) return { name, value: scheme === 'light' ? light : dark, note: `${keys.join(', ')}: not set; ${schemeName}'s`, off: true };
      values.set(name, hexAt(colors, key)!);
      return { name, value: values.get(name)!, note: key };
    });
  const lookup = themeLookup(map, scheme, values);
  const read = (name: string): Rgba | null => evaluate(`var(${name})`, lookup);
  const content = read('--vc-content');
  const surfaces = content === null ? [] : ['--vc-content', '--vc-chrome', '--vc-hover', '--vc-selection'].flatMap((name) => (read(name) === null ? [] : [over(read(name)!, over(content, [0, 0, 0, 1]))]));
  const statuses = STATUS_VARIABLES.map((name) => read(name)).filter((colour): colour is Rgba => colour !== null);
  const placed = placeColours(statuses, surfaces);
  const status: ThemeLine[] = STATUS_VARIABLES.map((name, at) => ({ name, value: hexOf(placed[at]!), note: "the page's own: placed for 3:1 on this theme's side bar, editor and rows" }));
  const layout: ThemeLine[] = LAYOUT_VARIABLES.map((name) => ({ name, value: map.layout[name]!, note: 'the same in both schemes', off: true }));
  const { set, total } = coverage(map, values);
  const header = [
    `${label} (${scheme}), from ${source}.`,
    `${set} of ${total} colours set; a commented-out line keeps ${schemeName}'s colour: uncomment it and change its value to set it.`,
    `Code colours: ${(theme.tokenColors ?? []).length > 0 ? `${id}.tokens.json` : "2026's"}. Fonts and sizes: the last lines, which apply in both schemes; the dark theme's where both set one.`,
    'Reload the page to show an edit.',
  ];
  const tokenColours = Object.fromEntries(TOKEN_COLOURS.flatMap((key) => (hexAt(colors, key) === null ? [] : [[key, hexAt(colors, key)!]])));

  return {
    scheme,
    label,
    css: writeThemeFile(header, scheme, [...lines, ...status, ...layout]),
    tokens: `${JSON.stringify({ name: id, type: scheme, colors: tokenColours, tokenColors: theme.tokenColors ?? [] }, null, 2)}\n`,
    coverage: { set, total },
  };
}
