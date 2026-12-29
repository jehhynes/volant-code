// A question before an action: a dialog whose focus starts on Keep, which Escape and the backdrop also run, with the go button after it; while
// the action runs, both buttons wait and nothing closes it.
import type { ComponentChildren, VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import { ModalFrame } from './modalFrame.js';
import { showWorking } from '../shell/working.js';

export interface ConfirmProps {
  title: string;
  titleId: string;
  /** The go button's label, and its `data-action`. */
  go: string;
  action?: string | undefined;
  /** Whether going removes, discards or stops (shell.css, Button classes): the go button is `primary danger`, else `primary`. */
  danger?: boolean | undefined;
  /** While the action runs: Keep and the go button wait, and Escape and the backdrop do nothing. */
  busy?: boolean | undefined;
  /** Why the action failed, under the body. */
  error?: string | null | undefined;
  /** Keep's label, and its `data-action`. */
  keep?: string | undefined;
  keepAction?: string | undefined;
  /** The backdrop's class, as Settings' asks give theirs. */
  backdrop?: string | undefined;
  onGo(): Promise<unknown> | void;
  onKeep(): void;
  children?: ComponentChildren;
}

export function Confirm({ title, titleId, go, action, danger = false, busy = false, error = null, keep = t('common.cancel.label'), keepAction, backdrop, onGo, onKeep, children }: ConfirmProps): VNode {
  const dismiss = busy ? () => {} : onKeep;

  return (
    <ModalFrame
      title={title}
      titleId={titleId}
      dismiss={dismiss}
      escape={dismiss}
      backdrop={backdrop}
      role="alertdialog"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-action={keepAction} data-dismiss disabled={busy} onClick={onKeep}>
            {keep}
          </button>
          <button type="button" class={`dialog-button primary${danger ? ' danger' : ''}`} data-action={action} disabled={busy} onClick={(event) => showWorking(event.currentTarget, onGo)}>
            {go}
          </button>
        </>
      }
    >
      {error === null ? children : [
        children,
        <p class="dialog-error" role="alert">
          {error}
        </p>,
      ]}
    </ModalFrame>
  );
}
