import { describe, expect, it } from 'vitest';
import { mount } from '../../shell/island.js';
import { trusted } from '../trusted.js';
import { Markup, renderMarkdown } from '../markdown.js';

describe('trusted markup', () => {
  it("draws the renderer's markup as nodes, keeping attributes, presence-only ones set, and drops an event handler a link resolver names", () => {
    const host = document.createElement('div');
    const markup = renderMarkdown('- [x] done\n\n[plan](plan.md)', undefined, () => ({ attributes: { class: 'path-link', 'data-x': '1', onclick: 'alert(1)' } }));

    mount(host, <div class="body">{trusted(markup)}</div>);
    const box = host.querySelector<HTMLInputElement>('input.task-list-item-checkbox')!;
    const link = host.querySelector('a')!;

    expect([box.disabled, box.checked]).toEqual([true, true]);
    expect([link.className, link.dataset['x'], link.textContent]).toEqual(['path-link', '1', 'plan']);
    expect(link.hasAttribute('onclick')).toBe(false);
  });

  it('refuses markup the renderer did not make', () => {
    const forged = { html: '<img src=x onerror=alert(1)>' } as unknown as Markup;

    expect(() => trusted(forged)).toThrow(TypeError);
    expect(() => trusted(Object.create(Markup.prototype) as Markup)).toThrow(TypeError);
    // @ts-expect-error The constructor is private, and refuses a call without markdown.ts's own symbol.
    expect(() => new Markup(Symbol('markup'), '<b>x</b>')).toThrow('Only the Markdown renderer makes markup.');
    // @ts-expect-error A string is not markup.
    const cast = '<b>x</b>' as Markup;
    // @ts-expect-error Nor is an object of another shape.
    const literal: Markup = {};

    expect(() => trusted(cast)).toThrow(TypeError);
    expect(() => trusted(literal)).toThrow(TypeError);
    // Nor can a module replace the reader `trusted` goes through.
    expect(() => {
      (Markup as unknown as { html: (one: unknown) => string }).html = () => '<img src=x>';
    }).toThrow(TypeError);
  });

  it("keeps a skipped body's links and controls out of the Tab order, and leaves them alone otherwise", () => {
    const markup = renderMarkdown('[web](https://example.com) [here](#top) [file](notes.md)\n\n<details>\n<summary>More</summary>\n\nbody\n</details>\n\n```\ncode\n```');
    const stops = (skipped: boolean): Array<string | null> => {
      const host = document.createElement('div');

      mount(host, <div>{trusted(markup, skipped)}</div>);
      return [...host.querySelectorAll('a, summary, button')].map((one) => one.getAttribute('tabindex'));
    };

    expect(stops(true)).toEqual(['-1', '-1', '-1', '-1', '-1']);
    expect(stops(false)).toEqual([null, '0', '0', null, null]);
  });

  it('keeps the nodes a redraw of the same HTML does not change, so a selection in them stays', () => {
    const host = document.createElement('div');

    mount(host, <div>{trusted(renderMarkdown('One\n\nTwo'))}</div>);
    const second = host.querySelectorAll('p')[1]!;

    mount(host, <div>{trusted(renderMarkdown('One, changed\n\nTwo'))}</div>);
    expect(host.querySelectorAll('p')[1]).toBe(second);
    expect(host.textContent).toBe('One, changed\nTwo\n');
    expect(trusted(renderMarkdown(''))).toBeNull();
  });

  it('never turns one keyed node into another, so a Mermaid block of a changed source is drawn afresh', () => {
    const host = document.createElement('div');

    mount(host, <div>{trusted(renderMarkdown('```mermaid\ngraph A\n```'))}</div>);
    const first = host.querySelector('pre')!;

    mount(host, <div>{trusted(renderMarkdown('```mermaid\ngraph B\n```'))}</div>);
    expect(host.querySelector('pre')).not.toBe(first);
    expect(host.querySelector('pre')!.textContent).toBe('graph B\n');
  });
});
