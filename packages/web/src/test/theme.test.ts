import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { schemeColours, schemeVariables } from './schemes.js';
import { stylesheet } from './css.js';
import { BACKGROUND_FIELDS } from '@volant/domain/settings/sections';

/** The theme copy's variables as 2026 Dark and 2026 Light compute them. */
const blocks = (): { dark: Map<string, string>; light: Map<string, string> } => schemeColours(PAGE_ASSETS['theme.css']!.body);

/** A #rgb, #rrggbb or #rrggbbaa colour's relative luminance over `under`, by WCAG 2. */
function luminance(colour: string, under = '#ffffff'): number {
  const channels = (hex: string) => {
    const digits = hex.slice(1).length === 3 ? [...hex.slice(1)].map((digit) => digit + digit).join('') : hex.slice(1);

    return [0, 2, 4, 6].map((at) => (digits.length > at ? parseInt(digits.slice(at, at + 2), 16) : 255));
  };
  const [r, g, b, a] = channels(colour);
  const base = channels(under);
  const linear = (value: number, index: number) => {
    const blended = ((value * a!) / 255 + base[index]! * (1 - a! / 255)) / 255;

    return blended <= 0.03928 ? blended / 12.92 : ((blended + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * linear(r!, 0) + 0.7152 * linear(g!, 1) + 0.0722 * linear(b!, 2);
}

/** A #rrggbb colour as Viénot, Brettel and Mollon (1999) simulate it for protanopia or deuteranopia, or as it is, in CIELAB (D65). */
function lab(colour: string, vision: 'normal' | 'protanopia' | 'deuteranopia' = 'normal'): [number, number, number] {
  const simulate = {
    normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    protanopia: [[0.11238, 0.88762, 0], [0.11238, 0.88762, 0], [0.00401, -0.00401, 1]],
    deuteranopia: [[0.29275, 0.70725, 0], [0.29275, 0.70725, 0], [-0.02234, 0.02234, 1]],
  }[vision];
  const linear = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  const [r, g, b] = simulate.map((row) => Math.min(1, Math.max(0, row[0]! * linear[0]! + row[1]! * linear[1]! + row[2]! * linear[2]!)));
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [x, y, z] = [(0.4124 * r! + 0.3576 * g! + 0.1805 * b!) / 0.95047, 0.2126 * r! + 0.7152 * g! + 0.0722 * b!, (0.0193 * r! + 0.1192 * g! + 0.9505 * b!) / 1.08883];

  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** A #rrggbb colour's hue in degrees. */
function hue(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  const high = Math.max(r!, g!, b!);
  const range = high - Math.min(r!, g!, b!);
  const sector = high === r ? ((g! - b!) / range + 6) % 6 : high === g ? (b! - r!) / range + 2 : (r! - g!) / range + 4;

  return sector * 60;
}

/** A colour with alpha laid over an opaque `under`, as #rrggbb. */
function over(colour: string, under: string): string {
  const digits = (hex: string) => (hex.slice(1).length === 3 ? [...hex.slice(1)].map((digit) => digit + digit).join('') : hex.slice(1));
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(colour);
  const top = rgba === null ? digits(colour) : [1, 2, 3].map((at) => Number(rgba[at]).toString(16).padStart(2, '0')).join('') + Math.round(Number(rgba[4]) * 255).toString(16).padStart(2, '0');
  const base = digits(under);
  const alpha = top.length === 8 ? parseInt(top.slice(6, 8), 16) / 255 : 1;

  return `#${[0, 2, 4].map((at) => Math.round(parseInt(top.slice(at, at + 2), 16) * alpha + parseInt(base.slice(at, at + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
}

/** Text's contrast on a background, either of which may be translucent: the background over `under`, the text over that. */
function contrast(text: string, background: string, under = '#ffffff'): number {
  const surface = over(background, under);
  const [high, low] = [luminance(over(text, surface)), luminance(surface)].sort((x, y) => y - x);

  return (high! + 0.05) / (low! + 0.05);
}

describe('the theme copy', () => {
  it('gives every colour variable a value for each scheme, by light-dark() where the two differ', () => {
    const { dark, light } = blocks();
    const colours = [...dark.keys()].filter((name) => !/font/.test(name));

    expect(colours.length).toBeGreaterThan(60);
    expect(colours.filter((name) => dark.get(name) === '' || light.get(name) === '')).toEqual([]);
    expect([light.get('--vc-chrome'), dark.get('--vc-chrome')]).toEqual(['#FAFAFD', '#191A1B']);
    expect([light.get('--vc-foreground'), dark.get('--vc-foreground')]).toEqual(['#202020', '#BFBFBF']);
    expect(PAGE_ASSETS['theme.css']!.body).toContain('--vc-chrome: light-dark(#FAFAFD, #191A1B);');
  });

  it('derives the accent family from --vc-accent, at the cobalt colours it had as literals', () => {
    const { dark, light } = blocks();
    const family = ['--vc-button', '--vc-button-emphasis-border', '--vc-badge', '--vc-button-hover', '--vc-link', '--vc-link-hover', '--vc-focus', '--vc-tab-accent', '--vc-progress', '--vc-menu-selection', '--vc-message-blue', '--vc-selected', '--vc-highlight', '--vc-active'];

    expect(Object.fromEntries(family.map((name) => [name, [light.get(name), dark.get(name)]]))).toEqual({
      '--vc-button': ['#2F5EEA', '#2F5EEA'],
      '--vc-button-emphasis-border': ['#2F5EEA', '#2F5EEA'],
      '--vc-badge': ['#2F5EEA', '#2F5EEA'],
      '--vc-button-hover': ['#2A56DB', '#3566F0'],
      '--vc-link': ['#2F5EEA', '#7AA2FF'],
      '--vc-link-hover': ['#2F5EEA', '#96B6FF'],
      '--vc-focus': ['#2F5EEA', '#7AA2FFB3'],
      '--vc-tab-accent': ['#000000', '#7AA2FF'],
      '--vc-progress': ['#2F5EEA', '#878889'],
      '--vc-menu-selection': ['#2F5EEA1A', '#3B6CF626'],
      '--vc-message-blue': ['#2F5EEA', '#3B6CF6'],
      '--vc-selected': ['#2F5EEA', '#7AA2FFB3'],
      '--vc-highlight': ['#2F5EEA', '#7AA2FFB3'],
      '--vc-active': ['#2F5EEA', '#7AA2FFB3'],
    });
    // One colour changes the family: a green accent leaves no cobalt.
    const green = schemeColours(PAGE_ASSETS['theme.css']!.body + ':root { --vc-accent: #1A7F37; }');

    for (const scheme of [green.light, green.dark]) {
      expect(family.filter((name) => /^#(2F5EEA|7AA2FF|96B6FF|3B6CF6|2A56DB|3566F0)/.test(scheme.get(name)!))).toEqual([]);
    }
  });

  it('switches with the operating system by color-scheme, with no media query of its own in any stylesheet', () => {
    const css = PAGE_ASSETS['theme.css']!.body;

    expect(css).toMatch(/^:root \{[^}]*color-scheme: light dark;/m);
    expect(css + stylesheet(PAGE_ASSETS['page.css']!.body)).not.toContain('@media (prefers-color-scheme');
  });

  it('keeps text and marks readable on the side bar and the editor in both schemes', () => {
    for (const [scheme, colours] of Object.entries(blocks())) {
      for (const surface of ['--vc-chrome', '--vc-content']) {
        for (const text of ['--vc-foreground', '--vc-muted', '--vc-error', '--vc-warning', '--vc-link', '--vc-success', '--vc-failed']) {
          expect(contrast(colours.get(text)!, colours.get(surface)!), `${text} on ${surface} in ${scheme}`).toBeGreaterThanOrEqual(4.5);
        }
      }

      expect(contrast(colours.get('--vc-button-foreground')!, colours.get('--vc-button')!), `button in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--vc-badge-foreground')!, colours.get('--vc-badge')!), `review badge in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--vc-placeholder')!, colours.get('--vc-input')!), `placeholder in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      // 2026's selections are translucent, so each is read over what it lies on: the list over the editor's colour, a menu over its own.
      expect(contrast(colours.get('--vc-selection-foreground')!, colours.get('--vc-selection')!, colours.get('--vc-content')), `selected row in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--vc-foreground')!, colours.get('--vc-menu-selection')!, colours.get('--vc-raised')), `menu row in ${scheme}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('draws the default button quiet, keeps its label readable in every state, and keeps the emphasis and danger looks', () => {
    /** A `color-mix(in srgb, #rrggbb N%, transparent)`, the share given as N% or calc(N% * a / b), as #rrggbbaa; another colour as it is. */
    const flat = (value: string): string => {
      const mix = /^color-mix\(in srgb, (#[0-9A-Fa-f]{6}) (?:([\d.]+)%|calc\(([\d.]+)% \* ([\d.]+) \/ ([\d.]+)\)), transparent\)$/.exec(value);

      if (mix === null) return value;
      const share = mix[2] !== undefined ? Number(mix[2]) : (Number(mix[3]) * Number(mix[4])) / Number(mix[5]);

      return `${mix[1]}${Math.round((share / 100) * 255).toString(16).padStart(2, '0')}`;
    };

    for (const [scheme, colours] of Object.entries(blocks())) {
      const get = (name: string): string => flat(colours.get(name)!);

      expect(get('--vc-button-secondary'), scheme).toBe('transparent');
      expect(get('--vc-button-emphasis-border'), scheme).toBe(get('--vc-button'));
      for (const surface of ['--vc-content', '--vc-chrome', '--vc-raised'].map(get)) {
        const border = over(get('--vc-button-border'), surface);
        const [r, g, b] = [1, 3, 5].map((at) => parseInt(border.slice(at, at + 2), 16));

        // Grey: no hue of its own, and visible on the surface without matching a label's weight.
        expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!), `${scheme} border on ${surface}`).toBeLessThanOrEqual(2);
        expect(contrast(border, surface), `${scheme} border on ${surface}`).toBeGreaterThan(1.5);
        for (const [state, fill] of [['rest', surface], ['hover', get('--vc-button-secondary-hover')], ['pressed', get('--vc-selection')]] as const) {
          expect(contrast(get('--vc-button-secondary-foreground'), fill, surface), `${scheme} label at ${state} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast(get('--vc-error'), get('--vc-error-background'), surface), `${scheme} danger label on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(get('--vc-focus'), surface), `${scheme} focus ring on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }

    // The modifiers set only variables, at no specificity, so each base rule draws them and its own states still win.
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);

    for (const modifier of ['.emphasis', '.danger', '.emphasis.danger']) {
      const rules = [...css.matchAll(/(?:^|\n|\{ )([^{}\n]*)\{([^{}]*)\}/g)].filter((rule) => rule[1]!.includes(`:where(${modifier})`));

      expect(rules.length, modifier).toBeGreaterThan(0);
      for (const rule of rules) {
        expect(rule[1]!.trim(), modifier).toMatch(/^(?::where\([^()]*(?:\([^()]*\)[^()]*)*\))+$/);
        expect(rule[2]!.split(';').filter((one) => one.trim() !== '' && !one.trim().startsWith('--')), modifier).toEqual([]);
      }
    }
    // A danger button turns red when hovered, focused or pressed: its border, its label and, but for focus, its fill.
    const danger = (state: string) => /\{([^{}]*)\}/.exec(css.slice(css.indexOf(`:where(.danger):where(${state})`)))![1]!;

    expect(css).toMatch(/@media \(hover: hover\) \{\s*:where\(\.danger\):where\(:hover:not\(:disabled\)\)/);
    for (const state of [':hover:not(:disabled)', ':focus-visible', ':active:not(:disabled)']) {
      expect(danger(state), state).toContain('--vc-button-border: var(--vc-error);');
      expect(danger(state), state).toContain('--vc-button-secondary-foreground: var(--vc-error);');
    }
    expect(danger(':hover:not(:disabled)')).toContain('--vc-button-secondary-hover: var(--vc-error-background);');
    expect(danger(':active:not(:disabled)')).toContain('--vc-button-secondary: var(--vc-error-background);');
  });

  it('keeps muted text readable on each translucent pane over a bright or a dark background image at the default Dim, in both schemes', () => {
    const dim = BACKGROUND_FIELDS.find((field) => field.key === 'dim')!.default as number;
    // A typical image's light and dark areas once blurred, a bright sky and a night scene, and the extremes, a white and a black image.
    const images = { bright: '#c8c8c8', dark: '#282828', white: '#ffffff', black: '#000000' };
    const hover = /@media \(hover: hover\) \{ html\.page-background \.row:hover \{ --vc-row-muted: color-mix\(in srgb, var\(--vc-muted\) (\d+)%, var\(--vc-foreground\)\); \}/.exec(stylesheet(PAGE_ASSETS['page.css']!.body));
    /** Two #rrggbb colours mixed in sRGB, `share` of the first. */
    const mix = (first: string, second: string, share: number): string =>
      `#${[1, 3, 5].map((at) => Math.round(parseInt(first.slice(at, at + 2), 16) * share + parseInt(second.slice(at, at + 2), 16) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;

    expect(hover).not.toBeNull();
    /** A `color-mix(in srgb, #rrggbb N%, transparent)` as #rrggbbaa. */
    const translucent = (value: string): string => {
      const mix = /^color-mix\(in srgb, (#[0-9A-Fa-f]{6}) (\d+)%, transparent\)$/.exec(value);

      expect(mix, value).not.toBeNull();
      return `${mix![1]}${Math.round((Number(mix![2]) / 100) * 255).toString(16).padStart(2, '0')}`;
    };

    for (const [scheme, colours] of Object.entries(blocks())) {
      const overlay = colours.get('--vc-page-background-overlay')!;

      expect(overlay, scheme).toBe(colours.get('--vc-content'));

      for (const [image, sample] of Object.entries(images)) {
        const dimmed = over(translucent(`color-mix(in srgb, ${overlay} ${dim}%, transparent)`), sample);

        for (const pane of ['--vc-bar-translucent', '--vc-content-translucent', '--vc-chat-translucent']) {
          for (const text of ['--vc-foreground', '--vc-muted']) {
            expect(contrast(colours.get(text)!, translucent(colours.get(pane)!), dimmed), `${text} on ${pane} over a ${image} image in ${scheme}`).toBeGreaterThanOrEqual(4.5);
          }
        }

        // A hovered work row: the list's hover fill over its pane, under the row's metadata grey. Only the list's rows are covered.
        const rowMuted = mix(colours.get('--vc-muted')!, colours.get('--vc-foreground')!, Number(hover![1]) / 100);

        expect(contrast(rowMuted, colours.get('--vc-hover')!, over(translucent(colours.get('--vc-content-translucent')!), dimmed)), `hovered row's muted text over a ${image} image in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('makes every glass menu opaque over the background image', () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[\s\S]*?\*\//g, '');
    const glass = /\n([^{}\n]+)\{ --glass-fill: var\(--vc-raised\);/.exec(css)![1]!.split(',').map((one) => one.trim());
    const opaque = /html\.page-background :is\(([^)]*)\) \{ background: var\(--glass-fill\); \}/.exec(css)![1]!.split(',').map((one) => one.trim());

    expect(glass).toContain('.glass');
    expect(opaque).toEqual(glass);
  });

  it('paints each pane once over the background image: its bars, pinned tree and tables are clear, and only while an image is set', () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[\s\S]*?\*\//g, '');
    const clear = /\nhtml\.page-background :is\(([^)]*\.header[^)]*)\) \{ background: transparent; \}/.exec(css)![1]!.split(',').map((one) => one.trim());

    expect(clear).toEqual(expect.arrayContaining(['.header', '.list-header', '.settings-head', '.wt-list-head', '.tm-table-wrap']));
    expect(css).toContain('html.page-background .diff-view.tree-pinned > .changes-tree { background: transparent; }');
    // The flyout tree lies over the diffs, and Server's sticky header over its rows, so both keep their fills.
    expect(css).not.toMatch(/page-background[^{]*tree-open/);
    expect(css).toMatch(/\.tm-table thead th \{[^}]*background: var\(--vc-bar-background\)/);
    // The hovered row's lighter grey is for the image only; without one the hover is unchanged.
    expect([...css.matchAll(/(?:\n|@media \(hover: hover\) \{ )([^{}\n]*\.row:hover[^{}\n]*)\{[^}]*--vc-row-muted/g)].map((rule) => rule[1]!.trim())).toEqual(['html.page-background .row:hover']);
  });

  it("makes light's bars and list more opaque than its conversation over the background image, and a dark scheme's panes more than a light one's", () => {
    const alpha = (value: string) => Number(/ (\d+)%, transparent\)$/.exec(value)![1]);
    const { dark, light } = blocks();
    const [bar, content, chat] = ['--vc-bar-translucent', '--vc-content-translucent', '--vc-chat-translucent'].map((name) => alpha(light.get(name)!));

    // Dark's conversation is as opaque as its bars, since its grey text needs 88% for 4.5:1 over a white image.
    expect(bar).toBeGreaterThan(chat!);
    expect(content).toBeGreaterThan(chat!);

    for (const name of ['--vc-bar-translucent', '--vc-content-translucent', '--vc-chat-translucent']) {
      expect(alpha(dark.get(name)!), name).toBeGreaterThan(alpha(light.get(name)!));
    }
  });

  it("draws the console's terminal on the editor's background, with readable text, selection and cursor, in both schemes", () => {
    for (const [scheme, colours] of Object.entries(blocks())) {
      const background = colours.get('--vc-terminal-background')!;

      expect(background, scheme).toBe(colours.get('--vc-content'));
      expect(contrast(colours.get('--vc-terminal-foreground')!, background), `text in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--vc-terminal-foreground')!, colours.get('--vc-terminal-selection')!, background), `selected text in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--vc-terminal-cursor')!, background), `cursor in ${scheme}`).toBeGreaterThanOrEqual(3);
    }

    // VS Code's light terminal palette: its white is a mid grey, so white text stays visible on a light background.
    expect(blocks().light.get('--vc-terminal-white')).toBe('#555555');
  });

  it('gives row stripes status colours that show on every row background and stay apart in hue, lightness and with protanopia or deuteranopia', () => {
    const page = stylesheet(PAGE_ASSETS['page.css']!.body);
    const status = (colours: Map<string, string>) => new Map([...colours].filter(([name]) => name.startsWith('--vc-status-')).map(([name, value]) => [name.slice('--vc-status-'.length), value]));
    const pageColours = schemeVariables(PAGE_ASSETS['theme.css']!.body + page);
    const { dark, light } = blocks();
    const schemes = {
      // The list lies on the editor's colour; its hover and selection are translucent over it.
      dark: { status: status(dark), backgrounds: [dark.get('--vc-content')!, dark.get('--vc-hover')!, dark.get('--vc-selection')!].map((one) => over(one, dark.get('--vc-content')!)) },
      light: { status: status(light), backgrounds: [light.get('--vc-content')!, light.get('--vc-hover')!, pageColours.light.get('--vc-row-selected')!].map((one) => over(one, light.get('--vc-content')!)) },
    };

    // The dark selected row is the list's selection colour; the light one is the page's own.
    expect([pageColours.dark.get('--vc-row-selected'), pageColours.light.get('--vc-row-selected')]).toEqual(['var(--vc-selection)', '#E4E6F1']);

    for (const [scheme, { status: colours, backgrounds }] of Object.entries(schemes)) {
      expect([...colours.keys()].sort(), scheme).toEqual(['error', 'turn', 'warning']);
      const [warning, error, turn] = [colours.get('warning')!, colours.get('error')!, colours.get('turn')!];

      for (const [name, colour] of colours) {
        for (const background of backgrounds) {
          expect(contrast(colour, background), `${name} on ${background} in ${scheme}`).toBeGreaterThanOrEqual(3);
        }
      }

      // Amber, red and blue.
      expect(hue(warning), `warning in ${scheme}`).toBeGreaterThanOrEqual(40);
      expect(hue(warning), `warning in ${scheme}`).toBeLessThanOrEqual(55);
      expect(Math.min(hue(error), 360 - hue(error)), `error in ${scheme}`).toBeLessThanOrEqual(10);
      expect(hue(turn), `turn in ${scheme}`).toBeGreaterThanOrEqual(200);
      expect(hue(turn), `turn in ${scheme}`).toBeLessThanOrEqual(220);
      // Warning is clearly lighter than error, so the two differ where their hues do not.
      expect(lab(warning)[0] - lab(error)[0], `lightness in ${scheme}`).toBeGreaterThanOrEqual(20);

      for (const vision of ['protanopia', 'deuteranopia'] as const) {
        for (const [a, b] of [[warning, error], [warning, turn], [error, turn]] as const) {
          const [p, q] = [lab(a, vision), lab(b, vision)];

          expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), `${a} and ${b} with ${vision} in ${scheme}`).toBeGreaterThanOrEqual(25);
        }
      }
    }

    for (const tone of ['warning', 'error', 'turn']) {
      expect(page).toContain(`.row.stripe-${tone}::before { background: var(--vc-status-${tone}); }`);
    }

    // Returned is a muted icon (and count when > 1) at the line's right end, as the comment beside it, with no pill box; warning text keeps the readable editorWarning colour.
    expect(page).toContain('.row-line .row-line-end { flex: none; margin-left: auto;');
    expect(page).toContain('.row-line .returned { flex: none; display: inline-flex; align-items: center; gap: 2px; height: 18px; font-size: 12px; line-height: 16px; color: var(--vc-row-muted); }');
    expect(page).toContain('.row-details .row-detail.warning { color: var(--vc-warning); }');

    // A row's waiting questions: the needs-you dot the pinned work items' dots share, on the harness's mark's corner as the priority dot sits
    // on the source icon, ringed in the row's background, and kept out of a dimmed row's opacity.
    expect(page).toContain('.icon-strip-badge.attention, .needs-you { background: var(--vc-attention-badge); color: var(--vc-attention-badge-foreground); }');
    expect(page).toContain('.row-details .questions > .question-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; box-shadow: 0 0 0 1.5px var(--vc-content); }');
    expect(page).toContain('.row-details .questions > .row-harness + .question-dot { position: absolute; top: -1px; right: -3px; }');
    expect(page).toContain('.row-line.row-details { overflow: visible; }');
    // A dimmed row's ended session's harness mark keeps its own fade under the row's, with or without questions.
    expect(page).toContain('.row.dim .row-harness.idle { opacity: 0.3; }');
    // On a touch screen, an invisible 44 px target in the row's bottom right corner, which line 2's end keeps clear of.
    expect(page).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\s*\.row:has\(> \.row-details > \.questions\) > \.row-line:not\(\.row-details\) \{ padding-right: 36px; \}/);
    expect(page).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\s*\.row-details \.questions::after \{ content: ''; position: absolute; right: -8px; bottom: -8px; width: 44px; height: 44px; \}/);
    expect(page).not.toMatch(/\.question-dot[^{]*\{[^}]*(background|color): (?!CanvasText)/);
    expect(page).toContain('.row.dim > :not(.row-details), .row.dim > .row-details > :not(.questions), .row.dim .questions > .row-harness { opacity: 0.6; }');
    // Warning text (a warning detail) is 3:1 or more on every row background.
    for (const [scheme, { backgrounds }] of Object.entries(schemes)) {
      const warning = (scheme === 'dark' ? dark : light).get('--vc-warning')!;

      for (const background of backgrounds) {
        expect(contrast(warning, background), `editorWarning on ${background} in ${scheme}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("draws the page's own colours, its surfaces and the composer's light fill from variables that follow the scheme", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const { dark, light } = schemeVariables(PAGE_ASSETS['theme.css']!.body + css);

    for (const name of ['--vc-source-off', '--vc-composer-background']) {
      expect(light.get(name), name).not.toBe(dark.get(name));
    }
    // The surfaces take the side bar's colour, which follows the scheme, so light needs none of its own.
    expect(css).toMatch(/(^|\n):root \{[^}]*--vc-chat-background: var\(--vc-chrome\);/);
    expect(css).toMatch(/(^|\n):root \{[^}]*--vc-bar-background: var\(--vc-chrome\);/);
    expect([light.get('--vc-chat-background'), light.get('--vc-bar-background')]).toEqual(['var(--vc-chrome)', 'var(--vc-chrome)']);

    expect(css).not.toMatch(/#f0f6fc;\s*\}|#a371f7 18%/);
    // A link's colour comes with its view for each scheme.
    expect(css).toContain('.link-color { --link-color: light-dark(var(--link-light), var(--link-dark)); }');
    // So does a source kind's logo colour, from its declaration.
    expect(css).toContain('.source-color { --source-color: light-dark(var(--source-light), var(--source-dark)); }');
    expect(css).toMatch(/\.main \{[^}]*background: var\(--vc-chat-background\)/);
    expect(css).toMatch(/\.row\.selected \{[^}]*background: var\(--vc-row-selected\)/);
    expect(css).toMatch(/\.header \{[^}]*background: var\(--vc-bar-background\)/);
    // The tab strip is a shade of the surface under it, in both schemes, and the chosen tab is that surface.
    expect(css).toMatch(/\.tabs \{[^}]*background: var\(--vc-tab-strip\)/);
    expect([dark.get('--vc-tab-strip'), light.get('--vc-tab-strip')]).toEqual(['color-mix(in srgb, var(--vc-tab-surface), var(--vc-shade) var(--vc-tab-strip-shade-dark))', 'color-mix(in srgb, var(--vc-tab-surface), var(--vc-shade) var(--vc-tab-strip-shade-light))']);
    expect([dark.get('--vc-tab-strip-shade-dark'), light.get('--vc-tab-strip-shade-light')]).toEqual(['25%', '3.5%']);
    expect(dark.get('--vc-shade')).toBe('#000');
    expect(css).toMatch(/\.tab\.selected \{[^}]*background: var\(--vc-tab-surface\)/);
    // The line between tabs has its own colour in light, where the panel border is lost on the strip.
    expect([dark.get('--vc-tab-divider'), light.get('--vc-tab-divider')]).toEqual(['var(--vc-border)', '#CBCCD1']);
    expect(css).toMatch(/\.tab \{[^}]*border-right: 1px solid var\(--vc-tab-divider\);/);
    // The column's strip starts at its top with no band above, its tabs at their own height, the chosen tab's top edge one pixel down, in the accent.
    expect(css).toMatch(/\.detail-head \{[^}]*align-items: flex-start;[^}]*padding-top: 1px;/);
    expect(css).not.toMatch(/\.detail-head \{[^}]*min-height/);
    expect(css).not.toMatch(/\.detail-head \.tab \{/);
    expect(css).toMatch(/\.tab \{[^}]*height: 35px;[^}]*border-top: 1px solid transparent;/);
    expect(css).toMatch(/\.tab\.selected \{[^}]*border-top-color: var\(--vc-tab-accent\);/);
    // The tabs are one group: only More and the maximize button sit apart, at the strip's end, with no border of their own, so the last tab's
    // right border is the one line before them whether or not they touch it; no tab is pushed there or borders its left.
    expect(css).toMatch(/\.tab-more \{[^}]*margin-left: auto;/);
    expect(css).toMatch(/\.tab-more > \.tab \{[^}]*border-right: none;/);
    expect(css).not.toMatch(/tab-more[^{]*\{[^}]*border-left/);
    expect(css).toMatch(/\.tab\.panel-max \{[^}]*margin-left: auto;[^}]*border-right: none;/);
    expect(css).not.toMatch(/\.tab\.panel-max \{[^}]*border-left/);
    expect(css).toContain('.tab-more + .tab.panel-max { margin-left: 0; }');
    expect(css).not.toMatch(/\.tab\.push|\.tab:is\(\[data-tab="console"\]|\.tab\.(?:changes-tab|diff-tab\.selected) \{[^}]*(?:border-left|margin-left)/);
    // The console's typing border is drawn inside its own box, dimmed, on all four sides, above xterm.js's layers.
    expect(css).toMatch(/\.console \{[^}]*position: relative;[^}]*isolation: isolate;/);
    expect(css).toMatch(/\.console\.typing::after \{[^}]*inset: 0;[^}]*z-index: var\(--vc-z-terminal-ring\);[^}]*border: 1px solid color-mix\(in srgb, var\(--vc-focus\) 45%, transparent\);/);
    expect(css).not.toMatch(/\.console\.typing \{[^}]*outline/);
  });

  it("tints our messages' bubble with the icon's cobalt, readable in both schemes", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const { dark, light } = blocks();

    // light-dark() follows theme.css's color-scheme, which follows the operating system's setting.
    expect(css).toContain('--vc-message-bubble: color-mix(in srgb, var(--vc-message-blue) 15%, transparent);');
    expect([light.get('--vc-message-blue'), dark.get('--vc-message-blue')]).toEqual(['#2F5EEA', '#3B6CF6']);
    expect(PAGE_ASSETS['theme.css']!.body).toMatch(/:root \{[^}]*color-scheme: light dark;/);
    // 15% of the blue over the conversation's side bar colour, under the foreground.
    expect(contrast(dark.get('--vc-foreground')!, '#3b6cf626', dark.get('--vc-chrome')!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light.get('--vc-foreground')!, '#2f5eea26', light.get('--vc-chrome')!)).toBeGreaterThanOrEqual(4.5);
  });

  it("makes content the scheme's deepest colour, the editor's, and the conversation and bars the side bar's, as VS Code's 2026 themes do", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const { dark: darkColours, light: lightColours } = blocks();

    expect(css).toMatch(/(^|\n):root \{[^}]*--vc-chat-background: var\(--vc-chrome\);/);
    expect(css).toMatch(/(^|\n):root \{[^}]*--vc-bar-background: var\(--vc-chrome\);/);
    expect(css).toContain('.detail { --vc-tab-surface: var(--vc-content); }');
    expect(css).toMatch(/#root\.wide > \.detail \{[^}]*background: var\(--vc-content\)/);
    expect(css).toMatch(/\.side \{[^}]*background: var\(--vc-content\)/);
    expect(css).toMatch(/\.main \{[^}]*background: var\(--vc-chat-background\)/);
    // 2026 Dark and 2026 Light.
    expect([darkColours.get('--vc-content'), darkColours.get('--vc-chrome')]).toEqual(['#121314', '#191A1B']);
    expect([lightColours.get('--vc-content'), lightColours.get('--vc-chrome')]).toEqual(['#FFFFFF', '#FAFAFD']);
  });

  it("gives light its 2026 Light surfaces: content white, the conversation and its bars grey, and a selected row of its own that shows and stays readable", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const { light } = schemeVariables(PAGE_ASSETS['theme.css']!.body + css);
    const { light: colours } = blocks();
    const white = colours.get('--vc-content')!;
    const selected = light.get('--vc-row-selected')!;

    // The conversation and its bars keep the side bar's colour, the scheme's grey.
    expect(css).toMatch(/(^|\n):root \{[^}]*--vc-chat-background: var\(--vc-chrome\);/);
    expect(css).toMatch(/(^|\n):root \{[^}]*--vc-bar-background: var\(--vc-chrome\);/);
    expect([light.get('--vc-chat-background'), light.get('--vc-bar-background')]).toEqual(['var(--vc-chrome)', 'var(--vc-chrome)']);
    expect(white).toBe('#FFFFFF');
    expect(contrast(selected, white)).toBeGreaterThan(1.2);

    for (const text of ['--vc-foreground', '--vc-selection-foreground']) {
      expect(contrast(colours.get(text)!, selected), text).toBeGreaterThanOrEqual(4.5);
    }
  });
});
