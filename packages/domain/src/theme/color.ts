import type { PlainKey } from '@volant/shared/language/texts';

// The colors the page's theme variables hold, as theme.css and a theme file write them, evaluated to sRGB, and the contrast pairs the page's
// text and marks keep: the build's adapter places the status colors with them, the server lists a theme's failures, theme.test.ts checks 2026's.

/** Red, green and blue from 0 to 255, and alpha from 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** A variable's text by its name, `--vc-…`; undefined for one it does not know. */
export type Lookup = (name: string) => string | undefined;

/** The arguments of the call whose `(` is at `open`, split at its top-level commas, and the index after its `)`; null when it is not closed. */
export function callArguments(text: string, open: number): { parts: string[]; end: number } | null {
  const parts: string[] = [];
  let depth = 0;
  let start = open + 1;

  for (let at = open; at < text.length; at++) {
    const char = text[at];

    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return { parts: [...parts, text.slice(start, at).trim()], end: at + 1 };
    else if (char === ',' && depth === 1) {
      parts.push(text.slice(start, at).trim());
      start = at + 1;
    }
  }

  return null;
}

/** `value`'s two halves: `light-dark(<light>, <dark>)` split at its top-level comma, else the value for both. */
export function lightDark(value: string): [string, string] {
  const text = value.trim();

  if (text.startsWith('light-dark(')) {
    const call = callArguments(text, 'light-dark'.length);

    if (call !== null && call.end === text.length && call.parts.length === 2) return [call.parts[0]!, call.parts[1]!];
  }

  return [text, text];
}

/** The color functions a theme file may use, besides hex, `transparent` and `var(--vc-…)`. */
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'color-mix']);

/** Whether `text` is written as one color: hex, `transparent`, `var(--vc-…)` or one call of a color function. */
export function isColorText(text: string): boolean {
  const value = text.trim();

  if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) || value === 'transparent' || /^var\(--vc-[\w-]+\)$/.test(value)) {
    return true;
  }

  const name = /^([a-z-]+)\(/.exec(value)?.[1];

  return name !== undefined && COLOR_FUNCTIONS.has(name) && callArguments(value, name.length)?.end === value.length;
}

/** The parts of `text` split at top-level spaces. */
function words(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';

  for (const char of text.trim()) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (/\s/.test(char) && depth === 0) {
      if (current !== '') out.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  return current === '' ? out : [...out, current];
}

/**
 * A number written plainly, as a percentage (its number), or as `calc()` of numbers, `+ - * /`, parentheses, `var()`s and the channel names
 * `names` gives; null for anything else.
 */
function numberOf(text: string, lookup: Lookup, names: Readonly<Record<string, number>> = {}, depth = 0): number | null {
  if (depth > 20) return null;
  const expanded = text.replace(/var\((--[\w-]+)\)/g, (_call, name: string) => `(${lookup(name) ?? 'NaN'})`);
  const tokens = expanded.replace(/^calc/, '').match(/-?\d*\.?\d+(?:e-?\d+)?%?|[a-z]+|[-+*/()]/gi) ?? [];
  let at = 0;
  const atom = (): number => {
    const token = tokens[at++];

    if (token === '(') {
      const value = sum();

      at++;
      return value;
    }
    if (token === 'calc') return atom();
    if (token !== undefined && Object.hasOwn(names, token)) return names[token]!;
    return token === undefined ? NaN : Number(token.replace('%', ''));
  };
  const product = (): number => {
    let value = atom();

    while (tokens[at] === '*' || tokens[at] === '/') value = tokens[at++] === '*' ? value * atom() : value / atom();
    return value;
  };
  const sum = (): number => {
    let value = product();

    while (tokens[at] === '+' || tokens[at] === '-') value = tokens[at++] === '+' ? value + product() : value - product();
    return value;
  };
  const value = sum();

  return at === tokens.length && Number.isFinite(value) ? value : null;
}

const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const fromLinear = (value: number): number => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** An sRGB color in OKLCH: lightness 0 to 1, chroma, hue in degrees. */
export function toOklch([r, g, b]: Rgba): [number, number, number] {
  const [lr, lg, lb] = [r, g, b].map((part) => toLinear(part / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const [lightness, a, bb] = [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];

  return [lightness, Math.hypot(a, bb), ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360];
}

/** An OKLCH color in sRGB, each channel clipped to its range. */
export function fromOklch(lightness: number, chroma: number, hue: number, alpha = 1): Rgba {
  const [a, b] = [chroma * Math.cos((hue * Math.PI) / 180), chroma * Math.sin((hue * Math.PI) / 180)];
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const [r, g, bl] = linear.map((part) => fromLinear(clamp(part, 0, 1)) * 255) as [number, number, number];

  return [r, g, bl, alpha];
}

function hslToRgb(hue: number, saturation: number, lightness: number, alpha: number): Rgba {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const channel = (n: number): number => {
    const k = (n + hue / 30) % 12;

    return (lightness - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };

  return [channel(0), channel(8), channel(4), alpha];
}

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`; null for another text. */
export function hexColor(text: string): Rgba | null {
  const digits = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text.trim())?.[1];

  if (digits === undefined) return null;
  const full = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits;
  const [r, g, b, a = 255] = [0, 2, 4, 6].filter((at) => at < full.length).map((at) => parseInt(full.slice(at, at + 2), 16)) as [number, number, number, number?];

  return [r, g, b, a / 255];
}

/** A color as `#rrggbb`, or `#rrggbbaa` while it is translucent. */
export function hexOf([r, g, b, a]: Rgba): string {
  const part = (value: number): string => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0');

  return `#${part(r)}${part(g)}${part(b)}${a < 1 ? part(a * 255) : ''}`;
}

/** The alpha after a relative color's or a modern function's `/`, or `fallback` without one. */
function alphaOf(parts: string[], lookup: Lookup, fallback: number, names: Readonly<Record<string, number>> = {}): number | null {
  const slash = parts.indexOf('/');

  if (slash < 0) return fallback;
  const text = parts[slash + 1] ?? '';
  const value = numberOf(text, lookup, names);

  return value === null ? null : text.endsWith('%') ? value / 100 : value;
}

/**
 * The color `text` computes to, its `var()`s read through `lookup`: hex, `transparent`, `rgb()`, `hsl()`, `oklch()`, `color-mix(in srgb, …)` and
 * the relative colors theme.css writes (`rgb(from <color> r g b / <alpha>)`, `oklch(from <color> <l> <c> <h>)`); null for what it cannot read.
 */
export function evaluate(text: string, lookup: Lookup, depth = 0): Rgba | null {
  const value = text.trim();

  if (depth > 20) return null;
  if (value === 'transparent') return [0, 0, 0, 0];
  const variable = /^var\((--[\w-]+)\)$/.exec(value)?.[1];

  if (variable !== undefined) {
    const named = lookup(variable);

    return named === undefined ? null : evaluate(named, lookup, depth + 1);
  }

  const hex = hexColor(value);
  const name = /^([a-z-]+)\(/.exec(value)?.[1];
  const call = name === undefined ? null : callArguments(value, name.length);

  if (hex !== null || name === undefined || call === null || call.end !== value.length) return hex;
  const inner = (part: string): Rgba | null => evaluate(part, lookup, depth + 1);
  const num = (part: string, names?: Readonly<Record<string, number>>): number | null => numberOf(part, lookup, names);

  if (name === 'color-mix') {
    const [space, first, second] = call.parts;
    const side = (part: string | undefined): { color: Rgba | null; share: number | null } => {
      const [color = '', share] = words(part ?? '');

      return { color: inner(color), share: share === undefined ? null : num(share) };
    };
    const [a, b] = [side(first), side(second)];

    if (space !== 'in srgb' || a.color === null || b.color === null) return null;
    const p = a.share ?? (b.share === null ? 50 : 100 - b.share);
    const q = b.share ?? 100 - p;
    const total = p + q;
    const [pa, qb] = [p / total, q / total];
    const alpha = a.color[3] * pa + b.color[3] * qb;
    const channel = (at: number): number => (alpha === 0 ? 0 : (a.color![at]! * a.color![3] * pa + b.color![at]! * b.color![3] * qb) / alpha);

    return [channel(0), channel(1), channel(2), alpha * Math.min(1, total / 100)];
  }

  const parts = call.parts.length === 1 ? words(call.parts[0]!) : call.parts;

  if (parts[0] === 'from') {
    const origin = inner(parts[1] ?? '');

    if (origin === null) return null;
    const channels = parts.slice(2);

    if (name === 'rgb') {
      const names = { r: origin[0], g: origin[1], b: origin[2], alpha: origin[3] };
      const [r, g, b] = channels.slice(0, 3).map((part) => num(part, names));
      const alpha = alphaOf(channels, lookup, origin[3], names);

      return r === null || g === null || b === null || r === undefined || g === undefined || b === undefined || alpha === null ? null : [r, g, b, alpha];
    }

    if (name === 'oklch') {
      const [l, c, h] = toOklch(origin);
      const names = { l, c, h, alpha: origin[3] };
      const [nl, nc, nh] = channels.slice(0, 3).map((part) => num(part, names));
      const alpha = alphaOf(channels, lookup, origin[3], names);

      return nl === null || nc === null || nh === null || nl === undefined || nc === undefined || nh === undefined || alpha === null ? null : fromOklch(nl, nc, nh, alpha);
    }

    return null;
  }

  const plain = parts.filter((part) => part !== '/');
  const numbers = plain.map((part) => num(part));
  const alphaText = call.parts.length === 1 ? (parts.includes('/') ? parts[parts.indexOf('/') + 1] : undefined) : call.parts[3];
  const alphaNumber = alphaText === undefined ? 1 : num(alphaText);
  const alpha = alphaNumber === null ? null : alphaText?.endsWith('%') === true ? alphaNumber / 100 : alphaNumber;

  if (numbers.slice(0, 3).some((part) => part === null) || numbers.length < 3 || alpha === null) return null;
  const [x, y, z] = numbers as [number, number, number];
  const percent = (at: number): boolean => plain[at]!.endsWith('%');

  if (name === 'rgb' || name === 'rgba') return [percent(0) ? x * 2.55 : x, percent(1) ? y * 2.55 : y, percent(2) ? z * 2.55 : z, alpha];
  if (name === 'hsl' || name === 'hsla') return hslToRgb(x, y / 100, z / 100, alpha);
  if (name === 'oklch') return fromOklch(percent(0) ? x / 100 : x, percent(1) ? (y / 100) * 0.4 : y, z, alpha);
  return null;
}

/** `top` laid over `under`, which is opaque. */
export function over(top: Rgba, under: Rgba): Rgba {
  const [r, g, b] = [0, 1, 2].map((at) => top[at]! * top[3] + under[at]! * (1 - top[3])) as [number, number, number];

  return [r, g, b, 1];
}

/** WCAG 2's relative luminance of an opaque color. */
export function luminance(color: Rgba): number {
  const [r, g, b] = [0, 1, 2].map((at) => toLinear(clamp(color[at]!, 0, 255) / 255)) as [number, number, number];

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2's contrast between two opaque colors. */
export function contrast(one: Rgba, other: Rgba): number {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [number, number];

  return (high + 0.05) / (low + 0.05);
}

/**
 * A text or mark the page keeps readable: `text` on `background`, which lies on `under` (the editor's color when left out) where it is
 * translucent, at `min` or more.
 */
export interface ContrastPair {
  label: PlainKey;
  text: string;
  background: string;
  under?: string;
  min: number;
}

/** The pairs every theme is measured by: text at 4.5:1, the focus ring and the console's cursor at 3:1 (WCAG 1.4.3 and 1.4.11). */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  { label: 'settings.contrast.textSideBar.label', text: '--vc-foreground', background: '--vc-chrome', min: 4.5 },
  { label: 'settings.contrast.textEditor.label', text: '--vc-foreground', background: '--vc-content', min: 4.5 },
  { label: 'settings.contrast.mutedSideBar.label', text: '--vc-muted', background: '--vc-chrome', min: 4.5 },
  { label: 'settings.contrast.mutedEditor.label', text: '--vc-muted', background: '--vc-content', min: 4.5 },
  { label: 'settings.contrast.linkSideBar.label', text: '--vc-link', background: '--vc-chrome', min: 4.5 },
  { label: 'settings.contrast.linkEditor.label', text: '--vc-link', background: '--vc-content', min: 4.5 },
  { label: 'settings.contrast.code.label', text: '--vc-code-foreground', background: '--vc-content', min: 4.5 },
  { label: 'settings.contrast.selectedRow.label', text: '--vc-selection-foreground', background: '--vc-selection', under: '--vc-content', min: 4.5 },
  { label: 'settings.contrast.menuRow.label', text: '--vc-foreground', background: '--vc-menu-selection', under: '--vc-raised', min: 4.5 },
  { label: 'settings.contrast.button.label', text: '--vc-button-foreground', background: '--vc-button', min: 4.5 },
  { label: 'settings.contrast.badge.label', text: '--vc-badge-foreground', background: '--vc-badge', min: 4.5 },
  { label: 'settings.contrast.placeholder.label', text: '--vc-placeholder', background: '--vc-input', min: 4.5 },
  { label: 'settings.contrast.focusSideBar.label', text: '--vc-focus', background: '--vc-chrome', min: 3 },
  { label: 'settings.contrast.focusEditor.label', text: '--vc-focus', background: '--vc-content', min: 3 },
  { label: 'settings.contrast.consoleText.label', text: '--vc-terminal-foreground', background: '--vc-terminal-background', min: 4.5 },
  { label: 'settings.contrast.consoleCursor.label', text: '--vc-terminal-cursor', background: '--vc-terminal-background', min: 3 },
];

/** A pair under its minimum: the pair and its ratio. */
export interface ContrastFailure {
  pair: ContrastPair;
  ratio: number;
}

/**
 * The pairs under their minimum in one scheme, each color read through `lookup` and laid over what it lies on, the scheme's page (white or
 * black) last; a pair with a color it cannot read is left out.
 */
export function contrastFailures(lookup: Lookup, scheme: 'light' | 'dark', pairs: readonly ContrastPair[] = CONTRAST_PAIRS): ContrastFailure[] {
  const page: Rgba = scheme === 'light' ? [255, 255, 255, 1] : [0, 0, 0, 1];
  const read = (name: string): Rgba | null => evaluate(`var(${name})`, lookup);

  return pairs.flatMap((pair) => {
    const [text, background, under] = [read(pair.text), read(pair.background), read(pair.under ?? '--vc-content')];

    if (text === null || background === null || under === null) return [];
    const surface = over(background, over(under, page));
    const ratio = contrast(over(text, surface), surface);

    return ratio < pair.min ? [{ pair, ratio }] : [];
  });
}
