// A setting's help behind an info icon beside its label. Hovering the icon with a mouse shows the help in a popover drawn and placed as the
// page's tooltip (tip.ts), and pressing it (a tap on a touch screen, Enter or Space from the keyboard) keeps it open; Escape, a press outside,
// or the focus leaving closes it.
import type { ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { placeTip } from '../shell/tip.js';

/**
 * The info icon and its popover. `id` is the help's own, which the setting's control and the icon both name in `aria-describedby`, so a screen
 * reader reads the help with either while the popover is closed. A press on the icon or the popover is marked handled, so it acts on nothing
 * around them. The popover follows the icon as the page scrolls.
 */
export function HelpTip({ id, label, children }: { id: string; label: string; children: ComponentChildren }): VNode {
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLSpanElement>(null);
  const open = pressed || hovered;
  const close = (): void => {
    setPressed(false);
    setHovered(false);
  };

  useLayoutEffect(() => {
    if (!open) {
      return;
    }

    const place = (): void => placeTip(popover.current!, wrap.current!.firstElementChild!);

    place();

    const press = (event: Event): void => {
      if (!(event.target instanceof Node && wrap.current?.contains(event.target) === true)) {
        close();
      }
    };
    // Escape closes the popover alone: marked handled, so Settings does not also close.
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    };

    document.addEventListener('pointerdown', press, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  return (
    <span
      class="settings-help-tip"
      ref={wrap}
      onClick={(event) => event.preventDefault()}
      onPointerEnter={(event) => event.pointerType === 'mouse' && setHovered(true)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && setHovered(false)}
      onFocusOut={(event) => {
        if (!(event.relatedTarget instanceof Node && wrap.current?.contains(event.relatedTarget) === true)) {
          close();
        }
      }}
    >
      <button
        type="button"
        class="settings-help-button"
        aria-label={t('settings.about.label', { label })}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={id}
        onClick={() => {
          // A press while the mouse shows it keeps it open; a press on one kept open closes it.
          if (pressed) {
            close();
          } else {
            setPressed(true);
          }
        }}
      >
        <span class="codicon codicon-info" aria-hidden="true"></span>
      </button>
      <span class="settings-help settings-help-popover tip" ref={popover} id={id} role="tooltip" hidden={!open}>
        {children}
      </span>
    </span>
  );
}
