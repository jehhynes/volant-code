// The frame of the list header's dialogs.
import type { ComponentChildren } from 'preact';
import { ModalFrame } from '../dialogs/modalFrame.js';

/**
 * A dialog of the list's header: its X, its backdrop and Escape run `dismiss`, unless `escape` handles Escape; `focus` names the control that
 * takes the focus as it opens.
 */
export function ListDialogFrame({ title, subtitle, lead, children, buttons, close, dismiss, escape, focus }: { title: string; subtitle?: string | undefined; /** What shows first in the body, as an environment switcher. */ lead?: ComponentChildren; children: ComponentChildren; buttons?: ComponentChildren; close?: boolean | undefined; dismiss: () => void; escape?: (() => void) | undefined; focus?: string | undefined }) {
  return (
    <ModalFrame title={title} subtitle={subtitle} titleId="list-dialog-title" dismiss={dismiss} escape={escape ?? dismiss} buttons={buttons} close={close} focus={focus}>
      {lead}
      {children}
    </ModalFrame>
  );
}
