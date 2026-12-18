// The permission mode's part of the Model and harness selector: its flyout's rows for a start's choice, a running session's change and a
// handoff's mode in another harness.
import type { ModelPreference } from '@volant/shared/models';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { PermissionChoice, PermissionSection } from '../models/modelPicker.js';

/** Each mode's name: the three every harness offers, then the retired ones a session started before keeps until it ends. */
const labels: Record<string, string> = {
  acceptEdits: 'Accept edits',
  auto: 'Auto',
  bypassPermissions: 'Bypass permissions',
  default: 'Default',
  manual: 'Manual',
  plan: 'Plan',
  'accept-edits': 'Accept edits',
  dontAsk: 'Do not ask',
};

/** Each mode's codicon in the permission flyout and on its button; any other mode takes the lock. */
const icons: Record<string, string> = {
  auto: 'sparkle',
  plan: 'checklist',
  acceptEdits: 'edit',
  'accept-edits': 'edit',
  dontAsk: 'circle-slash',
  bypassPermissions: 'shield',
};

export function permissionLabel(mode: string): string {
  return labels[mode] ?? mode;
}

/** A mode as the flyout lists it. */
function choiceOf(mode: string): PermissionChoice {
  return { value: mode, label: permissionLabel(mode), icon: icons[mode] ?? 'lock', ...(mode === 'bypassPermissions' ? { bypass: true } : {}) };
}

/** The mode's name where it skips every prompt, for the closed chip's warning shield; null for any other mode. */
function bypasses(mode: string | null): string | null {
  return mode === 'bypassPermissions' ? permissionLabel(mode) : null;
}

export function keepPermissionMode(previous: ModelPreference, next: ModelPreference, inherited: string | undefined): ModelPreference {
  const { permission } = previous;
  const { permission: _copied, ...model } = next;
  return permission !== undefined && (next.harness ?? inherited) === permission.harness ? { ...model, permission } : model;
}

/** A start's permission rows for `harness`, the harness the choice runs in; none where it lists no modes. */
export function startPermission(harness: HarnessDescriptor | undefined, choice: ModelPreference, onChange: (next: ModelPreference) => void): PermissionSection | undefined {
  const permissions = harness?.permissions;
  if (!harness || !permissions?.modes.length) return undefined;

  const chosen = choice.permission?.mode ?? null;
  const inherit = permissions.default ? `Inherit ${permissionLabel(permissions.default)}` : 'Inherit permissions';

  return {
    harness: harness.id,
    choices: [{ value: null, label: inherit, icon: 'settings-gear' }, ...permissions.modes.map(choiceOf)],
    chosen,
    bypass: bypasses(chosen ?? permissions.default ?? null),
    pick: (mode) => {
      const { permission: _previous, ...rest } = choice;
      onChange(mode === null ? rest : { ...rest, permission: { harness: harness.id, mode } });
    },
  };
}

/**
 * A running session's permission rows; none where its harness reports no mode. A mode it runs in that is not offered, as a retired one, is listed
 * first, so it shows as current. `held` is a mode held until Send restarts the session in it, which shows as chosen; `pick` takes each other
 * mode, leaving to the host whether it applies at once or waits.
 */
export function sessionPermission(
  session: Pick<SessionView, 'permissionMode' | 'harness'>,
  busy: boolean,
  held: string | null,
  pick: (mode: string) => void,
): PermissionSection | undefined {
  const view = session.permissionMode;
  if (!view || session.harness === undefined) return undefined;

  const chosen = held ?? view.current;
  const modes = view.current === null || view.choices.includes(view.current) ? view.choices : [view.current, ...view.choices];

  return {
    harness: session.harness,
    choices: modes.map(choiceOf),
    chosen,
    bypass: bypasses(chosen),
    busy,
    ...(view.refusal === null ? {} : { blocked: view.refusal }),
    ...(view.nextTurn ? { note: 'Changes apply from the next turn.' } : {}),
    pick: (mode) => {
      if (mode !== null && !busy && view.refusal === null) pick(mode);
    },
  };
}

/**
 * Another harness's permission rows, for a handoff there: its declared modes, the first of `presets` it lists chosen; none where it declares no
 * modes.
 */
export function targetPermission(harness: HarnessDescriptor, presets: ReadonlyArray<string | undefined>, pick: (mode: string) => void): PermissionSection | undefined {
  const modes = harness.permissions?.modes ?? [];
  if (modes.length === 0) return undefined;

  const chosen = presets.find((one): one is string => one !== undefined && modes.includes(one)) ?? null;

  return {
    harness: harness.id,
    choices: modes.map(choiceOf),
    chosen,
    bypass: bypasses(chosen),
    pick: (mode) => {
      if (mode !== null) pick(mode);
    },
  };
}
