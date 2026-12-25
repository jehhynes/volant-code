import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { stylesheet } from '../../test/css.js';
import { Menu, MenuButton, placeStripCard } from '../menu.js';

describe('Menu', () => {
  it('places the open menu again when rows its own state adds change its content, so it grows to them before it scrolls', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const place = vi.fn();

    act(() =>
      render(
        <Menu class="m" place={place} button={(_, toggle) => <button type="button" onClick={toggle}>Open</button>}>
          {() => <div class="menu" role="menu"></div>}
        </Menu>,
        host,
      ),
    );
    act(() => host.querySelector('button')!.click());

    const before = place.mock.calls.length;

    host.querySelector('.menu')!.append(document.createElement('p'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(place.mock.calls.length).toBe(before + 1);
    render(null, host);
    host.remove();
  });

  it('keeps the focus where it was on a press on what takes no focus, as a label, and lets a button take it', () => {
    const host = document.body.appendChild(document.createElement('div'));

    act(() =>
      render(
        <Menu class="m" button={(_, toggle) => <button type="button" class="opener" onClick={toggle}>Open</button>}>
          {() => (
            <div class="menu" role="menu">
              <span class="label">Effort</span>
              <button type="button" class="level">High</button>
            </div>
          )}
        </Menu>,
        host,
      ),
    );
    act(() => host.querySelector<HTMLButtonElement>('.opener')!.click());

    const press = (selector: string) => host.querySelector(selector)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

    expect([press('.label'), press('.level')]).toEqual([false, true]);
    render(null, host);
    host.remove();
  });
});

describe('placeStripCard', () => {
  /** The card's style in an 800 px viewport, its anchor's bottom at 650 px and its right at 48 px, for a card `height` tall. */
  function placed(height: number): { left: string; bottom: string; maxHeight: string } {
    const anchor = document.createElement('div');
    const card = anchor.appendChild(document.createElement('div'));

    card.className = 'card';
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({ bottom: 650, right: 48 } as DOMRect);
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ height } as DOMRect);
    placeStripCard(anchor, '.card');
    vi.restoreAllMocks();
    return { left: card.style.left, bottom: card.style.bottom, maxHeight: card.style.maxHeight };
  }

  it("keeps the card's bottom at the anchor's while it fits above", () => {
    expect(placed(400)).toEqual({ left: '54px', bottom: '150px', maxHeight: '784px' });
  });

  it('moves a card taller than the room above down into the room under the anchor, before it scrolls', () => {
    expect(placed(700)).toEqual({ left: '54px', bottom: '92px', maxHeight: '784px' });
    // A fractional height rounds the bottom down, so the card's top stays 8 px or more from the viewport's.
    expect(placed(700.4).bottom).toBe('91px');
  });

  it('keeps a card taller than the viewport 8 px from its bottom, where it scrolls', () => {
    expect(placed(1200).bottom).toBe('8px');
  });
});

describe('MenuButton', () => {
  it("draws its chevron pointing down, open or closed, and page.css turns every menu button's chevron up while open with codicon's chevron-up", () => {
    const host = document.body.appendChild(document.createElement('div'));

    act(() =>
      render(
        <>
          <MenuButton look="bar" action="bar" label="Range">{() => <div role="menu"></div>}</MenuButton>
          <MenuButton look="icon" action="icon" name="More" icon="ellipsis">{() => <div role="menu"></div>}</MenuButton>
        </>,
        host,
      ),
    );

    const chevrons = (action: string) => [...host.querySelectorAll(`[data-action="${action}"] > .codicon`)].map((one) => one.className);

    expect([chevrons('bar'), chevrons('icon')]).toEqual([['codicon codicon-chevron-down'], ['codicon codicon-ellipsis']]);
    act(() => host.querySelector<HTMLButtonElement>('[data-action="bar"]')!.click());
    expect([host.querySelector('[data-action="bar"]')!.getAttribute('aria-expanded'), chevrons('bar')]).toEqual(['true', ['codicon codicon-chevron-down']]);
    render(null, host);
    host.remove();

    const up = /\.codicon-chevron-up:before \{ content: "(\\[0-9a-f]+)" \}/.exec(readFileSync(createRequire(import.meta.url).resolve('@vscode/codicons/dist/codicon.css'), 'utf8'))![1];

    expect(PAGE_ASSETS['page.css']!.body).toContain(`:is(button, [role="button"])[aria-haspopup][aria-expanded="true"]:not(.menu-row) > .codicon-chevron-down::before { content: "${up}"; }`);
  });

  it("draws no tap highlight on a menu button, a tab strip's cell button or the phone header's main control, whose fill is inset", () => {
    const css = PAGE_ASSETS['page.css']!.body;

    expect(css).toContain(':is(button, [role="button"])[aria-haspopup], .tab:is(.tab-more-button, .panel-max), :where(html.phone) .header > button.row-main { -webkit-tap-highlight-color: transparent; }');
  });

  it('dims every button pressed, or waiting for its answer, with one rule, the only press style but the scrollbar and the Settings switch row', () => {
    const pressed = [...stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[^]*?\*\//g, '').matchAll(/[^{}]*:active[^{}]*\{[^{}]*\}/g)].map((rule) => rule[0].trim());

    expect(pressed.filter((rule) => !/^(::-webkit-scrollbar-thumb|\.settings-switch-row):active/.test(rule))).toEqual([
      ':is(button, [role="button"], a.menu-row, .mp-row, a.icon, a.dialog-button, .background-choose):active:not(:disabled, .disabled, [aria-disabled="true"], [aria-disabled="true"] *, .held, .cancel), button[data-working]:not(:disabled) { opacity: 0.7 !important; }',
    ]);
  });
});
