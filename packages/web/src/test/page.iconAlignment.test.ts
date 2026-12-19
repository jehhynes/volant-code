import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { stylesheet } from './css.js';

const css = stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[\s\S]*?\*\//g, '');
/** Every rule of page.css, nested ones written flat, with its selector list (an at-rule's prelude left out) and its declarations. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, prelude, body]) => ({ selectors: prelude!.replace(/^[\s\S]*@[^{]*$/, '').trim().split(/,(?![^()]*\))/).map((one) => one.trim()), body: body! }));
/** A selector whose subject is an icon: a codicon, an SVG or source logo, a file icon, a row's mark or comment, or a harness's mark. */
const ICON = /(?:\.codicon|\bsvg|\.source-logo|\.file-icon|-icon|\.mark|\.comment|\.harness|-mark)(?:[.:[][^ >+~]*)?$/;

describe('an icon beside text', () => {
  it('trims icon+text labels to cap height in one shared rule with symmetric padding so descenders never clip', () => {
    const trimmed = rules.filter(({ body }) => /text-box/.test(body));

    expect(trimmed).toHaveLength(1);
    const shared = trimmed[0]!;

    expect(shared.body).toContain('text-box: trim-both cap alphabetic;');
    expect(shared.body).toContain('padding-block: calc((1lh - 1cap) / 2);');
    const selector = shared.selectors.join(', ');

    for (const required of ['.icon-text', '.group-title', '.band-title', '.row-title', '.row-repo-name', '.row-environment-name', '.tab-label', '.menu-row .title']) {
      expect(selector).toContain(required);
    }
  });

  it('centers every icon by its row or line, never by an offset of its own', () => {
    // No rule moves an icon off the center its row gives it: no baseline offset, nudge or shift.
    const nudged = rules.filter(({ selectors, body }) => selectors.every((one) => ICON.test(one)) && (/vertical-align:|translate|text-box/.test(body) || (/position: relative/.test(body) && /(?:^|[ ;])top:/.test(body)) || /margin-top: (?!calc\(\(1lh - )/.test(body.replace(/margin-top: [^;]+; (?=margin-top: calc\(\(1lh - )/, ''))));

    expect(nudged.map(({ selectors }) => selectors.join(', '))).toEqual([]);
    expect(rules.filter(({ body }) => /position: relative/.test(body) && /(?:^|[ ;])top: -?[0-3](?:\.\d+)?px/.test(body)).map(({ selectors }) => selectors.join(', '))).toEqual([]);
  });

  it('centers the items of a list row\'s lines, texts and icons alike', () => {
    expect(rules.filter(({ selectors, body }) => selectors.some((one) => /\.row-(?:line|details|head)\b/.test(one)) && /align-self: (?!center|stretch)/.test(body)).map(({ selectors }) => selectors.join(', '))).toEqual([]);
  });
});
