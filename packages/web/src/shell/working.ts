// Shows on the button pressed that its action still runs: dimmed as while pressed (`data-working`, shell.css), and once it has run for WORKING_MS
// its spinner (`aria-busy`, pwa/index.html).
import { WORKING_MS } from './readDelay.js';

const working = new WeakSet<Element>();

/**
 * Runs `act` for a press of `button`, unless that button's last action still runs. While the promise `act` gives is out, the
 * button has `data-working`, and `aria-busy` past WORKING_MS. Preact leaves the attributes alone on a button it draws without them; give a button a `key` where Preact could draw
 * another action on the same element.
 */
export function showWorking(button: Element | null, act: () => unknown): void {
  if (button !== null && working.has(button)) return;

  const done = act();

  if (button === null || !(done instanceof Promise)) return;

  button.toggleAttribute('data-working', true);

  const timer = setTimeout(() => button.setAttribute('aria-busy', 'true'), WORKING_MS);

  working.add(button);
  void done.finally(() => {
    clearTimeout(timer);
    button.removeAttribute('aria-busy');
    button.removeAttribute('data-working');
    working.delete(button);
  });
}
