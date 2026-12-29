// What a dialog that starts a session following an included skill knows of the harnesses: each one's status, and the Model and harness
// selector's choice among the Ready ones. Setup's dialog and Build a plugin… each keep one in their slice.
import type { ModelPreference } from '@volant/shared/models';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessList } from '@volant/shared/routes/newSessionRoutes';
import type { SkillSessionChoice } from '@volant/shared/routes/setupRoutes';
import type { ComponentProps } from 'preact';
import { t } from '../language/pageTexts.js';
import type { EnvironmentClient } from '../connection/environments.js';
import { draftMode, keepPermissionMode, startPermission } from '../conversation/permissionMode.js';
import { harnessChoice } from '../list/newSession.js';
import type { ModelPicker } from '../models/modelPicker.js';

export type SkillClient = Pick<EnvironmentClient, 'callRoute'>;

export interface SkillStart {
  /** The environment's harness list and statuses; null until read. */
  readonly read: { readonly list: Readonly<HarnessList>; readonly states: readonly HarnessState[] } | null;
  /** Why they were not read, or null. */
  readonly failed: string | null;
  /** Whether Check again is on its way. */
  readonly checking: boolean;
  /** The selector's choice; {} to inherit. */
  readonly choice: Readonly<ModelPreference>;
}

export const UNREAD: SkillStart = { read: null, failed: null, checking: false, choice: {} };

/** The harnesses' statuses, detected again with `refresh` of `all`, then the list they give; or why they were not read. */
export async function readHarnesses(client: SkillClient, refresh: 'stale' | 'all'): Promise<Pick<SkillStart, 'read' | 'failed'>> {
  const states = await client.callRoute(HARNESS_STATUS, { refresh });
  const list = 'value' in states ? await client.callRoute(HARNESS_LIST, {}) : states;

  return 'value' in states && 'value' in list
    ? { read: { list: list.value, states: states.value.harnesses }, failed: null }
    : { read: null, failed: String(('failed' in list ? list.failed.body['error'] : undefined) ?? t('app.harnesses.notListed.error')) };
}

/** The Ready harnesses, which alone such a session starts in. */
const readyOf = ({ list }: NonNullable<SkillStart['read']>) => list.harnesses.filter((one) => list.statuses?.[one.id] === 'ready');

export const anyReady = (start: SkillStart): boolean => start.read !== null && readyOf(start.read).length > 0;

/** The harness the session starts in: the one chosen, else the default where it is Ready, else the first Ready one. */
function chosen({ read, choice }: SkillStart): { id: string; mark: ReturnType<typeof readyOf>[number] | undefined; mode: string | null } {
  const ready = read === null ? [] : readyOf(read);
  const id = choice.harness ?? harnessChoice(read?.list.defaultHarness ?? '', read?.list.defaultHarness ?? '', ready, read?.list.statuses ?? {}, {}).harness;
  const mark = ready.find((one) => one.id === id);

  return { id, mark, mode: draftMode(mark, choice) };
}

function withoutMode({ permission: _mode, ...choice }: ModelPreference): ModelPreference {
  return choice;
}

/** The selector's props over the Ready harnesses. */
export function runWith(start: SkillStart, disabled: boolean, change: (choice: ModelPreference) => void): ComponentProps<typeof ModelPicker> {
  const { id, mark, mode } = chosen(start);
  const list = start.read?.list;

  return {
    harnesses: start.read === null ? [] : readyOf(start.read).map((one) => ({ id: one.id, mark: one, list: list?.lists?.[one.id] ?? null })),
    value: start.choice,
    base: id === '' ? null : { ...(list?.defaults?.[id] ?? {}), harness: id },
    bases: list?.defaults ?? {},
    ...(start.read === null ? { reading: t('app.harnesses.reading.status') } : {}),
    speeds: true,
    extremeEffort: list?.extremeEffort === true,
    disabled: disabled || start.read === null,
    // Another harness starts at its own mode in Settings, since it may not offer this one's, as Antigravity may not offer Auto.
    onChange: (next) => change(next.harness !== undefined && next.harness !== id ? withoutMode(next) : keepPermissionMode(next, id, mode)),
    permission: startPermission(mark, start.choice, mode, change),
  };
}

/** The choice as the start command takes it. */
export function sentChoice(start: SkillStart): SkillSessionChoice {
  const { id, mode } = chosen(start);
  const { model, effort, speed } = start.choice;

  return { harness: id, ...(model === undefined ? {} : { modelRef: model }), ...(effort === undefined ? {} : { effort }), ...(speed === undefined ? {} : { speed }), ...(mode === null ? {} : { permissionMode: mode }) };
}
