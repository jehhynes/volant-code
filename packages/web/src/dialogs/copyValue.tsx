// A value the operator copies, such as an address, a pairing code or a command: set apart in a code box, with Copy beside it, which says
// Copied for `COPIED_MS`, or that the browser refused the clipboard.
import type { VNode } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import { COPIED_MS, copyText } from '../shell/clipboard.js';

/** `label` names the value in Copy's tooltip, such as "the address". */
export function CopyValue({ value, label }: { value: string; label: string }): VNode {
  // What the last Copy did, for the value it copied, so a new value shows Copy again.
  const [copied, setCopied] = useState<{ value: string; ok: boolean } | null>(null);
  const shown = copied?.value === value ? copied.ok : null;
  const copy = (): void => {
    void copyText(value).then((ok) => setCopied({ value, ok }));
  };

  // Copied goes back to Copy; a refusal stays until the next Copy.
  useLayoutEffect(() => {
    if (copied?.ok !== true) return undefined;

    const timer = setTimeout(() => setCopied(null), COPIED_MS);

    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <span class="copy-value">
      <code class="copy-value-text">{value}</code>
      <button type="button" class="dialog-button" data-tip={`Copy ${label}`} onClick={copy}>
        <span aria-live="polite">{shown === true ? 'Copied' : 'Copy'}</span>
      </button>
      {shown === false ? (
        <span class="copy-value-error" role="alert">
          The browser did not allow the clipboard. Select the text and copy it.
        </span>
      ) : null}
    </span>
  );
}
