// Holds transient "Reading …" placeholders for READ_DELAY_MS, so fast answers never flash text or move layout.
import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';

export const READ_DELAY_MS = 300;
/** How long a message is on its way before the page says "Sending…", so an ordinary send shows nothing. */
export const SENDING_DELAY_MS = 1_000;

/**
 * True once `reading` has stayed true for `delayMs` under the same `key`, and false at once when `reading` ends or `key` changes.
 */
export function useReadDelay(reading: boolean, key: unknown = null, delayMs = READ_DELAY_MS): boolean {
  const [shown, setShown] = useState<{ readonly key: unknown; readonly on: boolean }>({ key, on: false });

  useEffect(() => {
    if (!reading) {
      setShown((now) => (now.on ? { key, on: false } : now));
      return undefined;
    }

    setShown((now) => (now.key === key && !now.on ? now : { key, on: false }));

    const timer = setTimeout(() => setShown({ key, on: true }), delayMs);

    return () => clearTimeout(timer);
  }, [reading, key, delayMs]);

  return reading && shown.key === key && shown.on;
}

/**
 * Draws a "Reading …" placeholder only after staying mounted for {@link READ_DELAY_MS}; `tag` defaults to `'p'`, or `null` for bare children.
 */
export function DelayedRead({
  tag = 'p',
  class: className,
  style,
  children,
}: {
  tag?: 'p' | 'span' | null;
  class?: string;
  style?: string;
  children: ComponentChildren;
}): VNode | null {
  const shown = useReadDelay(true, typeof children === 'string' ? children : null);

  if (!shown) return null;
  if (tag === null) return <>{children}</>;
  if (tag === 'span') return <span class={className} style={style}>{children}</span>;
  return <p class={className} style={style}>{children}</p>;
}
