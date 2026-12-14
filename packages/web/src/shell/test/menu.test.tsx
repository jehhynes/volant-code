import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { Menu } from '../menu.js';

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
});
