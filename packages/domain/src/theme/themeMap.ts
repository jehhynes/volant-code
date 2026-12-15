// The map from VS Code's theme colours to the page's theme variables, read from theme.css's annotations by the build (packages/web/assets.mjs),
// so nothing else lists the keys: each colour variable with the VS Code keys it takes, in order, and its light and dark values.
import { isColourText, lightDark } from './colour.js';

/**
 * How a colour variable gets its value under a theme: `mapped` from the first of its VS Code keys the theme sets, `derived` from other variables
 * (its value uses `var()`), `own` the page's own colour, which no VS Code theme has.
 */
export type VariableKind = 'mapped' | 'derived' | 'own';

export interface ThemeVariable {
  name: string;
  /** The VS Code keys it takes, in order; none for a variable that is not mapped. */
  keys: string[];
  light: string;
  dark: string;
  /** Null for a variable theme.css leaves unclassified, which the theme test refuses. */
  kind: VariableKind | null;
}

export interface ThemeMap {
  colours: ThemeVariable[];
  /** The layout bases a theme file may set too, with tokens.css's values. */
  layout: Record<string, string>;
  /** theme.css's other variables, such as `--vc-tint`, which colours use. */
  others: Record<string, string>;
}

/** The layout bases a theme file may set, which every other size derives from (tokens.css); the same in both schemes. */
export const LAYOUT_VARIABLES = ['--vc-font', '--vc-code-font', '--vc-font-size', '--vc-space', '--vc-roundness', '--vc-hairline'] as const;

/** The page's own status colours, which the adapter places for each theme. */
export const STATUS_VARIABLES = ['--vc-status-warning', '--vc-status-error', '--vc-status-turn'] as const;

/** A VS Code colour key, such as `sideBar.background` or `terminal.ansiBrightRed`. */
export const VS_CODE_KEY = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)*$/;

/** A comment's keys: its text up to a colon, split at commas, when every part is a key; none for prose. */
function keysOf(comment: string): string[] {
  const keys = comment.split(':')[0]!.split(',').map((part) => part.trim());

  return keys.every((key) => VS_CODE_KEY.test(key)) ? keys : [];
}

interface Declaration {
  name: string;
  value: string;
  /** The comment after it on its line. */
  note: string;
  /** The comment before its `:root {` block. */
  heading: string;
}

/** The custom properties of a stylesheet's `:root { }` blocks, each with the comment after it on its line and the comment before its block. */
export function rootDeclarations(css: string): Declaration[] {
  const out: Declaration[] = [];
  let heading = '';

  for (let at = 0; at < css.length; ) {
    if (css.startsWith('/*', at)) {
      const end = css.indexOf('*/', at + 2);

      heading = css.slice(at + 2, end).replace(/^\s*\*\s?/gm, '').trim();
      at = end + 2;
    } else if (css.startsWith(':root', at) && /^:root\s*\{/.test(css.slice(at))) {
      const close = css.indexOf('}', at);
      const body = css.slice(css.indexOf('{', at) + 1, close);

      for (const match of body.matchAll(/(--[\w-]+)\s*:\s*((?:[^;()]|\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\))*);[ \t]*(?:\/\*((?:(?!\*\/)[^\n])*)\*\/)?/g)) {
        out.push({ name: match[1]!, value: match[2]!.trim(), note: (match[3] ?? '').trim(), heading });
      }

      at = close + 1;
    } else {
      at++;
    }
  }

  return out;
}

/** theme.css's colour variables, each with its keys, halves and kind, and tokens.css's layout bases. */
export function readThemeMap(themeCss: string, tokensCss: string): ThemeMap {
  const declarations = rootDeclarations(themeCss);
  const isColour = (value: string): boolean => lightDark(value).every(isColourText);
  const colours = declarations.flatMap(({ name, value, note, heading }): ThemeVariable[] => {
    const [light, dark] = lightDark(value);

    if (!isColour(value)) return [];
    const keys = keysOf(note);
    const kind: VariableKind | null = keys.length > 0 ? 'mapped' : value.includes('var(') ? 'derived' : heading.startsWith("The page's own") ? 'own' : null;

    return [{ name, keys, light, dark, kind }];
  });
  const tokens = new Map(rootDeclarations(tokensCss).map(({ name, value }) => [name, value]));

  return {
    colours,
    layout: Object.fromEntries(LAYOUT_VARIABLES.map((name) => [name, tokens.get(name) ?? ''])),
    others: Object.fromEntries(declarations.filter(({ value }) => !isColour(value)).map(({ name, value }) => [name, value])),
  };
}
