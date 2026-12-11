// The Mode select of New session and New session in this work item…, for a provider whose sessions run in one mode at a time.
import type { SessionMode } from '@volant/shared/sessionMode';

/** The modes as the select names them, in its order. */
export const MODE_LABELS: ReadonlyArray<{ value: SessionMode; label: string; title: string }> = [
  { value: 'terminal', label: 'Terminal', title: 'The session runs in its terminal app, which its Console tab shows.' },
  { value: 'structured', label: 'Structured', title: "The session runs through its CLI's structured protocol, which has no console; Open in terminal switches it." },
];

/** The mode a form sends: none while the operator kept the provider's default, else the one chosen. */
export function chosenMode(mode: SessionMode | '', offered: { default: SessionMode } | null | undefined): SessionMode | undefined {
  return offered == null || mode === '' || mode === offered.default ? undefined : mode;
}

/** The select, starting at the provider's default (`offered.default`) until the operator chooses another mode; nothing for a provider that does not switch. */
export function ModeSelect({ offered, mode, disabled = false, setMode }: { offered: { default: SessionMode } | null | undefined; mode: SessionMode | ''; disabled?: boolean; setMode(mode: SessionMode): void }) {
  if (offered == null) {
    return null;
  }

  const chosen = mode === '' ? offered.default : mode;

  return (
    <select class="dialog-select mode-select" data-field="mode" aria-label="Mode" disabled={disabled} onChange={(event) => setMode(event.currentTarget.value as SessionMode)}>
      {MODE_LABELS.map((one) => (
        <option value={one.value} selected={one.value === chosen} title={one.title}>
          {one.label}
        </option>
      ))}
    </select>
  );
}
