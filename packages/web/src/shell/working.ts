// Shows on the button pressed that its action still runs (pwa/index.html draws a button's `aria-busy`), once it has run for WORKING_MS.
import { WORKING_MS } from './readDelay.js';

const working = new WeakSet<Element>();

/**
 * Runs `act` for a press of `button`, unless that button's last action still runs. While the promise `act` gives is out, past WORKING_MS, the
 * button is `aria-busy`. Preact leaves the attribute alone on a button it draws without one; give a button a `key` where Preact could draw
 * another action on the same element.
 */
export function showWorking(button: Element | null, act: () => unknown): void {
  if (button !== null && working.has(button)) return;

  const done = act();

  if (button === null || !(done instanceof Promise)) return;

  const timer = setTimeout(() => button.setAttribute('aria-busy', 'true'), WORKING_MS);

  working.add(button);
  void done.finally(() => {
    clearTimeout(timer);
    button.removeAttribute('aria-busy');
    working.delete(button);
  });
}
