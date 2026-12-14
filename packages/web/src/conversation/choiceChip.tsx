// A composer draft's chip that chooses one value: a menu of radio rows on a desktop, a sheet on a phone (startDraft.tsx, newSessionChips.tsx).
import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';

/** One value of a draft's chip: what it sets, its label, its note, and why it cannot be chosen, if it cannot. */
export interface ChipValue {
  readonly value: string | null;
  readonly label: string;
  readonly note: string | null;
  readonly disabled?: string;
  /** What it does, as its row's tooltip. */
  readonly title?: string;
  /** Whether a separator goes before it, as before New session's schedules. */
  readonly separated?: boolean;
  /** Its own icon, as an environment's, drawn before its label and on the chip while it is chosen. */
  readonly icon?: VNode;
}

/**
 * A composer draft's chip that chooses one of `values`, as the start draft's Environment and Playbook and Continue's target: a menu of radio rows, a sheet on a phone, whose chips scroll sideways and would clip a
 * menu. A row with `disabled` shows its reason and cannot be chosen.
 */
export function ChoiceChip(props: { name: string; icon: string; action: string; values: readonly ChipValue[]; chosen: string | null; frozen: boolean; onChoose(value: string | null): void; placeholder?: string }) {
  const { name, icon, action, values, chosen, frozen, onChoose, placeholder } = props;
  const shownLabel = values.find((one) => one.value === chosen)?.label ?? chosen ?? placeholder ?? '';
  const shownIcon = values.find((one) => one.value === chosen)?.icon ?? <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>;
  const [sheet, setSheet] = useState(false);
  const rows = (close: () => void) =>
    values.map((one) => [
      one.separated === true ? <div class="menu-separator" role="separator"></div> : null,
      <button
        type="button"
        class="menu-row"
        role="menuitemradio"
        aria-checked={one.value === chosen}
        data-value={one.value ?? ''}
        disabled={one.disabled !== undefined}
        title={one.disabled ?? one.title}
        onClick={() => {
          close();
          onChoose(one.value);
        }}
      >
        <span class="menu-gutter" aria-hidden="true">{one.value === chosen ? <span class="codicon codicon-check"></span> : null}</span>
        {one.icon ?? null}
        <span class="title">{one.label}</span>
        {one.note === null && one.disabled === undefined ? null : <span class="menu-note">{one.disabled ?? one.note}</span>}
      </button>,
    ]);

  if (isPhone()) {
    return (
      <>
        <button type="button" class="bar-dropdown start-chip" aria-label={name} aria-haspopup="dialog" aria-expanded={sheet} disabled={frozen} data-action={action} title={`${name}: ${shownLabel}`} onClick={() => setSheet(true)}>
          {shownIcon}
          <span class="start-chip-text">{shownLabel}</span>
          <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
        </button>
        {sheet ? (
          <ModalFrame title={name} titleId={`${action}-title`} dismiss={() => setSheet(false)} escape={() => setSheet(false)} wide="start-choice-sheet" close>
            <div class="start-choice-menu" role="menu" aria-label={name}>
              {rows(() => setSheet(false))}
            </div>
          </ModalFrame>
        ) : null}
      </>
    );
  }

  return (
    <Menu
      as="span"
      class="menu-anchor start-choice"
      button={(open, toggle) => (
        <button type="button" class={`bar-dropdown start-chip${open ? ' open' : ''}`} aria-label={name} aria-haspopup="menu" aria-expanded={open} disabled={frozen} data-action={action} title={`${name}: ${shownLabel}`} onClick={(event) => toggle(event)}>
          {shownIcon}
          <span class="start-chip-text">{shownLabel}</span>
          <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>
        </button>
      )}
    >
      {(close) => (
        <div class="menu glass start-choice-menu" role="menu" aria-label={name}>
          {rows(() => close(true))}
        </div>
      )}
    </Menu>
  );
}

