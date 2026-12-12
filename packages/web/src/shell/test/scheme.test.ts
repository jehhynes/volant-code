import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyScheme, LIGHT_SCHEME, lightScheme } from '../scheme.js';

/** The system's setting, which tells its listeners of a change as a browser's media query list does. */
function systemScheme(light: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: light,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };

  vi.stubGlobal('matchMedia', (text: string) => (text === LIGHT_SCHEME ? query : { matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  return {
    listeners,
    set(next: boolean): void {
      query.matches = next;
      [...listeners].forEach((listener) => listener());
    },
  };
}

describe("the page's colour scheme", () => {
  afterEach(() => {
    applyScheme('system');
    vi.unstubAllGlobals();
  });

  it('keeps a listener added again after its removal when the first registration\'s signal aborts', () => {
    const system = systemScheme(false);
    const scheme = lightScheme();
    const heard = vi.fn();
    const first = new AbortController();

    scheme.addEventListener('change', heard, { signal: first.signal });
    scheme.removeEventListener('change', heard);
    scheme.addEventListener('change', heard);
    first.abort();

    applyScheme('light');
    expect(heard).toHaveBeenCalledTimes(1);
    // Back to the system's dark, then the system turning light.
    applyScheme('system');
    expect(heard).toHaveBeenCalledTimes(2);
    system.set(true);
    expect(heard).toHaveBeenCalledTimes(3);

    scheme.removeEventListener('change', heard);
    expect(system.listeners.size).toBe(0);
  });
});
