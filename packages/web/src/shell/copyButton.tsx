// The page's icon copy button: a copy icon that turns into a check mark for a moment once the clipboard takes the text, or a warning when the
// browser refuses it, which a toast says too, since a touch shows no tooltip.
import type { VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { COPIED_MS } from './clipboard.js';
import { showToast } from './toast.js';

/**
 * Copies with `onCopy`, which resolves true once the clipboard took the text; then shows Copied and a check mark for `COPIED_MS`, a repeat
 * press restarting the wait, or for a refused copy a warning that says so. `label` is its tooltip, `name` its accessible name where that says more.
 */
export function CopyButton({ onCopy, label, name = label, class: classes, data = {} }: { onCopy: () => Promise<boolean> | void; label: string; name?: string; class: string; data?: Record<string, string> }): VNode {
  const [copied, setCopied] = useState<'copied' | 'refused' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;

      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, []);

  const click = (): void => {
    void Promise.resolve()
      .then<boolean | void>(onCopy)
      .then(
        (ok) => {
          if (ok === undefined || !mounted.current) {
            return;
          }

          if (timer.current !== null) {
            clearTimeout(timer.current);
          }

          setCopied(ok === false ? 'refused' : 'copied');
          if (ok === false) showToast(t('app.copy.refused.error'));
          timer.current = setTimeout(() => {
            timer.current = null;

            if (mounted.current) {
              setCopied(null);
            }
          }, COPIED_MS);
        },
        () => {},
      );
  };

  const said = copied === 'copied' ? t('app.copy.copied.status') : copied === 'refused' ? t('app.copy.refused.error') : null;

  return (
    <button class={`${classes}${copied === null ? '' : ` ${copied}`}`} type="button" {...data} data-tip={said ?? label} aria-label={said ?? name} onClick={click}>
      <span class={`codicon ${copied === 'copied' ? 'codicon-check' : copied === 'refused' ? 'codicon-warning' : 'codicon-copy'}`} aria-hidden="true"></span>
    </button>
  );
}
