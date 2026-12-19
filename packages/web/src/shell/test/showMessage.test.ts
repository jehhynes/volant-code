import { afterEach, describe, expect, it } from 'vitest';
import { showMessages } from '../showMessage.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('showMessages', () => {
  const ended = new AbortController();

  afterEach(() => {
    document.body.replaceChildren();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('scrolls an alert or a question that an action brings into view, and leaves one that comes by itself', async () => {
    const shown: string[] = [];

    // jsdom draws nothing, so it has no scrollIntoView of its own.
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: function (this: Element) { shown.push(this.textContent ?? ''); } });
    showMessages(window, ended.signal);

    // Before any press: a message the page shows by itself stays where it renders.
    document.body.insertAdjacentHTML('beforeend', '<p role="alert">Offline</p>');
    await flush();
    expect(shown).toEqual([]);

    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    document.body.insertAdjacentHTML('beforeend', '<div><div role="alertdialog">Stop and resume?</div></div>');
    await flush();
    // A message whose text changes is shown again, whether its text node is replaced or rewritten in place, as Preact does.
    document.querySelector('[role="alert"]')!.textContent = 'Not saved';
    await flush();
    (document.querySelector('[role="alert"]')!.firstChild as Text).data = 'Still not saved';
    await flush();
    expect(shown).toEqual(['Stop and resume?', 'Not saved', 'Still not saved']);
    ended.abort();
  });

  it("keeps the keyboard's height and how far the visible screen is panned down, as iOS pans it above the keyboard", () => {
    const view = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 });
    const page = { document, innerHeight: 800, performance, matchMedia: window.matchMedia, visualViewport: view } as unknown as Window;
    const signal = new AbortController();
    const vars = () => [document.documentElement.style.getPropertyValue('--vc-keyboard'), document.documentElement.style.getPropertyValue('--vc-viewport-top')];

    showMessages(page, signal.signal);
    expect(vars()).toEqual(['0px', '0px']);
    Object.assign(view, { offsetTop: 120, height: 380 });
    view.dispatchEvent(new Event('scroll'));
    expect(vars()).toEqual(['300px', '120px']);
    signal.abort();
  });
});
