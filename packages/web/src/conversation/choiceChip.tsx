// A composer draft's chip that chooses one value: a menu of radio rows on a desktop, a sheet on a phone (startDraft.tsx, newSessionChips.tsx).
import type { VNode } from 'preact';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow } from '../shell/menu.js';

/** One value of a draft's chip: what it sets, its label, its note, and why it cannot be chosen, if it cannot. */
export interface ChipValue {
  readonly value: string | null;
  readonly label: string;
  readonly note: string | null;
  readonly disabled?: string;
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
  return (
    <MenuButton as="span" anchor="menu-anchor start-choice" look="bar" class="start-chip" action={action} disabled={frozen} name={name} title={`${name}: ${shownLabel}`} icon={shownIcon} label={shownLabel} chevron={isPhone() ? 'down' : 'flips'} menu="start-choice-menu" sheet={{ title: name, class: 'start-choice-sheet' }}>
      {(close) =>
        values.map((one) => [
          one.separated === true ? <div class="menu-separator" role="separator"></div> : null,
          <MenuRow
            check="radio"
            checked={one.value === chosen}
            data={{ 'data-value': one.value ?? '' }}
            disabled={one.disabled !== undefined}
            title={one.disabled}
            lead={one.icon}
            label={one.label}
            note={one.disabled ?? one.note ?? undefined}
            onClick={() => {
              close(true);
              onChoose(one.value);
            }}
          />,
        ])
      }
    </MenuButton>
  );
}
