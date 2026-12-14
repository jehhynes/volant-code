// A question before an action: a dialog whose focus starts on Keep, which Escape and the backdrop also run, with the go button after it.
import type { ComponentChildren, VNode } from 'preact';
import { ModalFrame } from './modalFrame.js';

export interface ConfirmProps {
  title: string;
  titleId: string;
  /** The go button's label, and its `data-action`. */
  go: string;
  action?: string | undefined;
  /** Whether going removes, discards or stops (product.md's Design rules): the go button is `primary danger`, else `primary`. */
  danger?: boolean | undefined;
  /** While the action runs: the go button waits. */
  busy?: boolean | undefined;
  /** Why the action failed, under the body. */
  error?: string | null | undefined;
  /** Keep's label, and its `data-action`. */
  keep?: string | undefined;
  keepAction?: string | undefined;
  /** The backdrop's class, as Settings' asks give theirs. */
  backdrop?: string | undefined;
  onGo(): void;
  onKeep(): void;
  children?: ComponentChildren;
}

export function Confirm({ title, titleId, go, action, danger = false, busy = false, error = null, keep = 'Cancel', keepAction, backdrop, onGo, onKeep, children }: ConfirmProps): VNode {
  return (
    <ModalFrame
      title={title}
      titleId={titleId}
      dismiss={onKeep}
      escape={onKeep}
      backdrop={backdrop}
      role="alertdialog"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-action={keepAction} data-dismiss onClick={onKeep}>
            {keep}
          </button>
          <button type="button" class={`dialog-button primary${danger ? ' danger' : ''}`} data-action={action} disabled={busy} onClick={onGo}>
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
