// Messages an action shows, wherever they render: an alert or a question (`role="alert"`, `role="alertdialog"`) that appears, or changes its
// text, within a moment of a press or a key is scrolled into view in its scroll boxes, nearest, clear of a phone's keyboard and bottom bar
// (their scroll-margin, shell.css), and at once where the operator asks for reduced motion. One watcher for the page, so no place has to.

const MESSAGES = '[role="alert"], [role="alertdialog"]';
/** How long after a press or a key a message that appears counts as its answer. */
const SOON_MS = 3000;

/** The messages a change added or rewrote: each added element that is one or holds one, and the message a changed text sits in. */
function messagesOf(records: readonly MutationRecord[]): Element[] {
  return records.flatMap((record) =>
    (record.type === 'characterData' ? [record.target] : [...record.addedNodes]).flatMap((node) => {
      const element = node instanceof Element ? node : node.parentElement;
      const within = element?.closest(MESSAGES);

      return within != null ? [within] : element === null || !(node instanceof Element) ? [] : [...element.querySelectorAll(MESSAGES)];
    }),
  );
}

/**
 * Watches `win`'s page until `signal` aborts: shows each message an action brings, and keeps `--vc-keyboard` at the on-screen keyboard's height
 * and `--vc-viewport-top` at how far the visible screen lies below the page's top, as while iOS pans it to show a focused field above the
 * keyboard, which the toast at the top follows (toast.css).
 */
export function showMessages(win: Window, signal: AbortSignal): void {
  const doc = win.document;
  let acted = -Infinity;
  const act = (): void => {
    acted = win.performance.now();
  };

  doc.addEventListener('pointerdown', act, { capture: true, signal });
  doc.addEventListener('keydown', act, { capture: true, signal });

  const observer = new MutationObserver((records) => {
    if (win.performance.now() - acted > SOON_MS) return;
    messagesOf(records)
      .at(-1)
      ?.scrollIntoView?.({ block: 'nearest', behavior: win.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true ? 'auto' : 'smooth' });
  });

  observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
  signal.addEventListener('abort', () => observer.disconnect());

  const view = win.visualViewport;

  if (view === null || view === undefined) return;

  const keyboard = (): void => {
    doc.documentElement.style.setProperty('--vc-keyboard', `${Math.max(0, Math.round(win.innerHeight - view.offsetTop - view.height))}px`);
    doc.documentElement.style.setProperty('--vc-viewport-top', `${Math.max(0, Math.round(view.offsetTop))}px`);
  };

  view.addEventListener('resize', keyboard, { signal });
  view.addEventListener('scroll', keyboard, { signal });
  keyboard();
}
