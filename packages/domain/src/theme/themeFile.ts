// A Volant theme file, `<id>.css`: one scheme's values of the page's theme variables in one `:root { }` block, which the server checks, and the
// stylesheet the server makes of the light and the dark theme chosen.
import { evaluate, isColourText } from './colour.js';
import { LAYOUT_VARIABLES } from './themeMap.js';
import type { ThemeMap } from './themeMap.js';

export type ThemeScheme = 'light' | 'dark';

/** A problem with a file, at its line, from 1. */
export interface ThemeProblem {
  line: number;
  message: string;
}

/**
 * A theme file as checked: its scheme, its values by variable, the lines skipped, and the error that rejects it whole, with no values then.
 */
export interface ThemeFile {
  scheme: ThemeScheme | null;
  values: Map<string, string>;
  problems: ThemeProblem[];
  error: ThemeProblem | null;
}

const FONT = /^[\w\s"',.-]+$/;
const LENGTH = /^\d+(\.\d+)?px$/;

/** Why a declaration's value is refused, or null. */
function refusal(name: string, value: string, colours: ReadonlySet<string>, others: Readonly<Record<string, string>>): string | null {
  if ((LAYOUT_VARIABLES as readonly string[]).includes(name)) {
    return (name.endsWith('font') ? FONT : LENGTH).test(value) ? null : `${name} takes ${name.endsWith('font') ? 'a list of font names' : 'a length in px, such as 4px'}; this line is skipped.`;
  }

  if (!colours.has(name)) return `${name} is not one of the page's theme variables; this line is skipped.`;
  if (name.startsWith('--vc-terminal-')) return /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? null : `${name} takes #rrggbb, which the console reads; this line is skipped.`;
  return isColourText(value) && evaluate(value, (other) => (colours.has(other) ? 'transparent' : others[other])) !== null
    ? null
    : `${name} takes a colour: hex, rgb(), hsl(), oklch(), color-mix(in srgb, …), var(--vc-…) or transparent; this line is skipped.`;
}

/**
 * Checks a theme file. A structural error rejects it whole: anything but comments outside one `:root { }` block, an unclosed comment or block, a
 * declaration without its `;` on its line, or no `color-scheme: light` or `dark`. A line with an unknown variable or a value it does not take is
 * skipped, and the rest applies.
 */
export function parseThemeFile(text: string, map: ThemeMap): ThemeFile {
  const colours = new Set(map.colours.map((variable) => variable.name));
  const values = new Map<string, string>();
  const problems: ThemeProblem[] = [];
  const lineAt = (at: number): number => text.slice(0, at).split('\n').length;
  const reject = (at: number, message: string): ThemeFile => ({ scheme: null, values: new Map(), problems, error: { line: lineAt(at), message } });
  let scheme: ThemeScheme | null = null;
  let block: 'before' | 'in' | 'after' = 'before';
  let at = 0;

  while (at < text.length) {
    if (/\s/.test(text[at]!)) {
      at++;
    } else if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2);

      if (end < 0) return reject(at, 'A comment is not closed with */.');
      at = end + 2;
    } else if (block === 'before' && /^:root\s*\{/.test(text.slice(at))) {
      block = 'in';
      at = text.indexOf('{', at) + 1;
    } else if (block === 'in' && text[at] === '}') {
      block = 'after';
      at++;
    } else if (block === 'in') {
      const declaration = /^([\w-]+)\s*:([^;}\n]*?)(;|\/\*|\n|}|$)/.exec(text.slice(at));

      if (declaration === null || declaration[3] !== ';') {
        return reject(at, `${/^[\w-]+/.exec(text.slice(at))?.[0] ?? 'This line'} has no ; at its end.`);
      }

      const [whole, name, raw] = declaration as unknown as [string, string, string];
      const value = raw.trim();
      const line = lineAt(at);

      if (name === 'color-scheme') {
        if (value === 'light' || value === 'dark') scheme = value;
        else problems.push({ line, message: 'color-scheme takes light or dark; this line is skipped.' });
      } else if (!name.startsWith('--vc-')) {
        problems.push({ line, message: `${name} is not a theme variable: a theme sets only --vc-* variables; this line is skipped.` });
      } else {
        const refused = refusal(name, value, colours, map.others);

        if (refused === null) values.set(name, value);
        else problems.push({ line, message: refused });
      }

      at += whole.length;
    } else {
      return reject(at, block === 'before' ? 'Only comments may come before :root {.' : block === 'after' ? 'Only comments may come after the :root block.' : 'Unexpected text.');
    }
  }

  if (block === 'before') return reject(0, 'The file has no :root { } block.');
  if (block === 'in') return reject(text.length, 'The :root block is not closed with }.');
  if (scheme === null) return reject(0, 'The file names no scheme: add color-scheme: light; or color-scheme: dark; to its :root block.');
  return { scheme, values, problems, error: null };
}

/** A line of a theme file: a variable's value with a note on where it came from, commented out when `off`. */
export interface ThemeLine {
  name: string;
  value: string;
  note: string;
  off?: boolean;
}

/** A theme file's text: its header comment, `color-scheme` and its lines. */
export function writeThemeFile(header: readonly string[], scheme: ThemeScheme, lines: readonly ThemeLine[]): string {
  const body = lines.map(({ name, value, note, off }) => {
    const declaration = `${name}: ${value};`;

    return `  ${off === true ? `/* ${declaration} */` : declaration}${note === '' ? '' : ` /* ${note} */`}`;
  });

  return `/*\n${header.map((line) => ` * ${line}`.trimEnd()).join('\n')}\n */\n:root {\n  color-scheme: ${scheme};\n${body.join('\n')}\n}\n`;
}

/** A scheme's variables for evaluating colours (colour.ts): a theme's `values`, else theme.css's half for the scheme, else its other variables. */
export function themeLookup(map: ThemeMap, scheme: ThemeScheme, values: ReadonlyMap<string, string> = new Map()): (name: string) => string | undefined {
  const halves = new Map(map.colours.map((variable) => [variable.name, variable[scheme]]));

  return (name) => values.get(name) ?? halves.get(name) ?? map.others[name];
}

/** How many of the map's mapped variables a theme's values set, of how many. */
export function coverage(map: ThemeMap, values: ReadonlyMap<string, string>): { set: number; total: number } {
  const mapped = map.colours.filter((variable) => variable.kind === 'mapped');

  return { set: mapped.filter((variable) => values.has(variable.name)).length, total: mapped.length };
}

/**
 * The stylesheet of the light and the dark theme's values: each colour either sets as `light-dark(<light>, <dark>)`, the side that leaves it
 * out taking theme.css's value, and each layout base either sets, the dark theme's where both do, since a layout is the same in both schemes.
 * Empty when neither sets anything.
 */
export function mergeThemes(map: ThemeMap, light: ReadonlyMap<string, string> | null, dark: ReadonlyMap<string, string> | null): string {
  const lines = map.colours.flatMap(({ name, light: lightDefault, dark: darkDefault }) => {
    const [l, d] = [light?.get(name), dark?.get(name)];

    if (l === undefined && d === undefined) return [];
    const [shownLight, shownDark] = [l ?? lightDefault, d ?? darkDefault];

    return [`  ${name}: ${shownLight === shownDark ? shownLight : `light-dark(${shownLight}, ${shownDark})`};`];
  });
  const layout = LAYOUT_VARIABLES.flatMap((name) => {
    const value = dark?.get(name) ?? light?.get(name);

    return value === undefined ? [] : [`  ${name}: ${value};`];
  });

  return lines.length + layout.length === 0 ? '' : `:root {\n${[...lines, ...layout].join('\n')}\n}\n`;
}
