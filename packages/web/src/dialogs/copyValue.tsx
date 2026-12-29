// A value the operator copies, such as an address, a pairing code or a command, with the page's copy button beside it.
import type { VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import { copyText } from '../shell/clipboard.js';
import { CopyButton } from '../shell/copyButton.js';

/** An address or a command, set apart in a code box; `label` names it in the copy button's tooltip, such as "the address". */
export function CopyValue({ value, label }: { value: string; label: string }): VNode {
  return (
    <span class="copy-value">
      <code class="copy-value-text">{value}</code>
      <CopyButton key={value} class="icon" label={t('app.copy.label', { what: label })} onCopy={() => copyText(value)} />
    </span>
  );
}

/** A one-time pairing code, large, as the other side types it, in Pair a device… and Pair an environment…. */
export function PairCode({ code }: { code: string }): VNode {
  return (
    <p class="pair-code">
      <span class="pair-code-text">{code}</span>
      <CopyButton key={code} class="icon" label={t('app.copy.code.label')} onCopy={() => copyText(code)} />
    </p>
  );
}
