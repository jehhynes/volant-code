// The permission mode's part of the Model and harness selector: its flyout's rows for a start's choice, a running session's change and a
// handoff's mode in another harness.
import type { PlainKey } from '@volant/shared/language/texts';
import type { ModelPreference } from '@volant/shared/models';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { t } from '../language/pageTexts.js';
import type { PermissionChoice, PermissionSection } from '../models/modelPicker.js';

/** The key of each mode's name: the three every harness offers, then the retired ones a session started before keeps until it ends. */
const labels: Readonly<Record<string, PlainKey>> = {
  acceptEdits: 'conversation.mode.acceptEdits.label',
  auto: 'conversation.mode.auto.label',
  bypassPermissions: 'conversation.mode.bypass.label',
  default: 'conversation.mode.default.label',
  manual: 'conversation.mode.manual.label',
  plan: 'conversation.mode.plan.label',
  'accept-edits': 'conversation.mode.acceptEdits.label',
  dontAsk: 'conversation.mode.dontAsk.label',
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
  const key = labels[mode];

  return key === undefined ? mode : t(key);
}

/** A mode as the flyout lists it. */
function choiceOf(mode: string): PermissionChoice {
  return { value: mode, label: permissionLabel(mode), icon: icons[mode] ?? 'lock', ...(mode === 'bypassPermissions' ? { bypass: true } : {}) };
}

/** The first of `presets` that `harness` lists; null where it lists none. */
export function listedMode(harness: HarnessDescriptor | undefined, presets: ReadonlyArray<string | null | undefined>): string | null {
  const modes = harness?.permissions?.modes ?? [];

  return presets.find((one): one is string => one != null && modes.includes(one)) ?? null;
}

/**
 * The mode a draft starts in and shows: the one it keeps, else `carried`, as the mode of the session it carries on from, else the harness's in
 * Settings; null where the harness lists no modes. Every harness offers the same three, so a kept mode holds across harnesses.
 */
export function draftMode(harness: HarnessDescriptor | undefined, choice: ModelPreference, carried: string | null = null): string | null {
  return listedMode(harness, [choice.permission?.mode, carried, harness?.permissions?.default]);
}

/** A draft's choice after `next`, keeping `mode`, the one it shows: only a pick in the flyout changes a draft's mode. */
export function keepPermissionMode(next: ModelPreference, harness: string, mode: string | null): ModelPreference {
  const { permission: _shown, ...model } = next;

  return mode === null ? model : { ...model, permission: { harness: next.harness ?? harness, mode } };
}

/** A harness's permission rows with `chosen` checked, as a start's or a handoff's; none where it lists no modes. */
export function harnessPermission(harness: HarnessDescriptor | undefined, chosen: string | null, pick: (mode: string) => void): PermissionSection | undefined {
  const modes = harness?.permissions?.modes ?? [];

  return harness === undefined || modes.length === 0 ? undefined : { harness: harness.id, choices: modes.map(choiceOf), chosen, pick };
}

/** A start's permission rows for `harness`, the harness the choice runs in, `mode` chosen (`draftMode`); a pick sets the choice's mode. */
export function startPermission(harness: HarnessDescriptor | undefined, choice: ModelPreference, mode: string | null, onChange: (next: ModelPreference) => void): PermissionSection | undefined {
  return harnessPermission(harness, mode, (picked) => onChange({ ...choice, permission: { harness: harness!.id, mode: picked } }));
}

/**
 * A session's permission rows; none where its harness reports no mode. A mode it runs in that is not offered, as a retired one, is listed
 * first, so it shows as current. `held` is a mode waiting for Send, which shows as chosen; `pick` takes each mode, the one that runs too.
 */
export function sessionPermission(
  session: Pick<SessionView, 'permissionMode' | 'harness'>,
  held: string | null,
  pick: (mode: string) => void,
): PermissionSection | undefined {
  const view = session.permissionMode;
  if (!view || session.harness === undefined) return undefined;

  const modes = view.current === null || view.choices.includes(view.current) ? view.choices : [view.current, ...view.choices];

  return {
    harness: session.harness,
    choices: modes.map(choiceOf),
    chosen: held ?? view.current,
    ...(view.refusal === null ? {} : { blocked: view.refusal }),
    pick: (mode) => {
      if (view.refusal === null) pick(mode);
    },
  };
}
