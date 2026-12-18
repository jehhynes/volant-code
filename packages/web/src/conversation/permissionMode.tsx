import { useState } from 'preact/hooks';
import type { ModelPreference } from '@volant/shared/models';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { showToast } from '../shell/toast.js';
import { Confirm } from '../dialogs/confirm.js';
import { ChoiceChip } from './choiceChip.js';

const labels: Record<string, string> = {
  auto: 'Auto',
  default: 'Default',
  manual: 'Manual',
  plan: 'Plan',
  acceptEdits: 'Accept edits',
  'accept-edits': 'Accept edits',
  dontAsk: 'Do not ask',
  bypassPermissions: 'Bypass permissions',
};

function label(mode: string): string {
  return labels[mode] ?? mode;
}

export function keepPermissionMode(previous: ModelPreference, next: ModelPreference, inherited: string | undefined): ModelPreference {
  const { permission } = previous;
  const { permission: _copied, ...model } = next;
  return permission !== undefined && (next.harness ?? inherited) === permission.harness ? { ...model, permission } : model;
}

export function StartPermissionMode({ harness, choice, disabled, onChange, showDefault }: {
  harness: HarnessDescriptor | undefined;
  choice: ModelPreference;
  disabled: boolean;
  onChange(next: ModelPreference): void;
  showDefault?: boolean;
}) {
  const permissions = harness?.permissions;
  if (!harness || !permissions?.modes.length) return null;

  return <ChoiceChip name="Permission mode" icon="shield" action="start-permissions"
    chosen={choice.permission?.mode ?? null} frozen={disabled}
    values={[
      { value: null, label: showDefault && permissions.default ? `Inherit ${label(permissions.default)}` : 'Inherit permissions', note: null },
      ...permissions.modes.map((mode) => ({ value: mode, label: label(mode), note: null })),
    ]}
    onChoose={(mode) => {
      const { permission: _previous, ...rest } = choice;
      onChange(mode === null ? rest : { ...rest, permission: { harness: harness.id, mode } });
    }} />;
}

export function SessionPermissionMode({ session, disabled, change }: {
  session: Pick<SessionView, 'state' | 'background' | 'permissionMode'>;
  disabled: boolean;
  change(mode: string, consent: { restart?: true; endsBackgroundWork?: true; interruptsTurn?: true }): Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const view = session.permissionMode;
  if (!view) return null;

  const background = session.background !== null;
  const turn = session.state === 'running' && !background;
  const apply = (mode: string) => {
    if (busy || disabled || view.refusal !== null) return;
    setPending(null);
    setBusy(true);
    void change(mode, view.restart ? { restart: true, ...(background ? { endsBackgroundWork: true } : {}), ...(turn ? { interruptsTurn: true } : {}) } : {})
      .then((error) => { if (error !== null) showToast(error); })
      .finally(() => setBusy(false));
  };

  return <>
    <ChoiceChip name="Permission mode" icon="shield" action="session-permissions"
      chosen={view.current} placeholder="Mode unknown" frozen={disabled || busy}
      tip={view.refusal ?? `Permission mode: ${view.current === null ? 'unknown' : label(view.current)}${view.nextTurn ? '. Changes apply from the next turn.' : ''}`}
      values={view.choices.map((mode) => ({ value: mode, label: label(mode), note: null, ...(view.refusal ? { disabled: view.refusal } : {}) }))}
      onChoose={(mode) => {
        if (mode === null || mode === view.current) return;
        if (view.restart) setPending(mode);
        else apply(mode);
      }} />
    {pending !== null && view.restart && !disabled && view.refusal === null &&
      <Confirm title="Restart this session?" titleId="permission-restart-title" go="Restart" action="permission-restart" keepAction="permission-restart-cancel"
        danger onKeep={() => setPending(null)} onGo={() => apply(pending)}>
        <p>This {background ? 'ends background work, stops' : turn ? 'interrupts the turn, stops' : 'stops'} the session and resumes it with {label(pending)} permissions.</p>
      </Confirm>}
  </>;
}
