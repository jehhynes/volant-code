import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

/** Whether text in `host` is cut, as `cut` measures it after each draw and each resize of `host`; `cut` gives null to keep the last answer. */
export function useCut(host: RefObject<HTMLElement | null>, cut: (host: HTMLElement) => boolean | null): boolean {
  const [now, setNow] = useState(false);
  const measure = useRef(() => {});

  measure.current = () => host.current !== null && setNow((before) => cut(host.current!) ?? before);
  useLayoutEffect(() => measure.current());
  useEffect(() => {
    if (host.current === null || typeof ResizeObserver !== 'function') return undefined;

    const observer = new ResizeObserver(() => measure.current());

    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  return now;
}
