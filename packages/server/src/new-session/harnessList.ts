// The New session form's harness choice: the harnesses a manual start may use as detection found them, and each one's models.
import { t } from '@volant/shared/language/serverTexts';
import { EFFORT_KEY, harnessDescriptor, harnessValues, SPEED_KEY, startMode } from '@volant/domain/harnesses/harness';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Registry } from '@volant/shared/registry';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { ModelOption } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessModels, ModelPreference, ModelProvider, ShownModel } from '@volant/shared/models';
import { modelName, modelRefOf } from '@volant/shared/models';
import { preference } from '@volant/domain/transitions/sessionStart';
import { modelsShown, shownSwitches } from '@volant/domain/harnesses/models';
import type { Config } from '../settings/config.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { startAllowed } from '@volant/domain/harnesses/detection';
import type { HarnessDetection } from '../harnesses/detection.js';

/**
 * Why New session lists no harness: "Neither Claude nor Codex is installed." when none is found, else each harness's reason, as "Claude is not
 * installed. Codex is off in Settings.".
 */
export function noneOffered(harnesses: readonly { label: string; reason: string }[]): string {
  const labels = harnesses.map(({ label }) => label);

  if (harnesses.length === 0) {
    return t('session.harness.none.error');
  }

  if (harnesses.some(({ label, reason }) => reason !== t('session.harness.notInstalled.error', { harness: label }))) {
    return harnesses.map(({ reason }) => reason).join(' ');
  }

  if (labels.length === 1) {
    return t('session.harness.notInstalled.error', { harness: labels[0]! });
  }

  return labels.length === 2 ? t('session.harness.neither.error', { first: labels[0]!, second: labels[1]! }) : t('session.harness.noneOf.error', { harnesses: labels.slice(0, -1).join(', '), last: labels.at(-1)! });
}

/** The warning a Signed out harness is offered with, naming its sign-in command. */
export function signInWarning(kind: Pick<HarnessKind, 'label' | 'program'>): string {
  return kind.program.signIn === undefined ? t('session.harness.signedOut.note', { harness: kind.label }) : t('session.harness.signIn.note', { harness: kind.label, command: kind.program.signIn.join(' ') });
}

/**
 * A harness a new session may start in: its ID and declaration, its configured model ('' for none or a followed family), its model choices as
 * the New session form of an earlier page lists them, its model list with Models shown applied, null before detection read one, and its model,
 * effort and speed in Settings.
 */
export interface InstalledHarness {
  id: string;
  kind: HarnessKind;
  configured: string;
  choices: ModelOption[];
  list: { providers: ModelProvider[]; models: ShownModel[] } | null;
  defaults: ModelPreference;
}

/** The ID a model setting names, for the legacy choices: a pinned ID; none for a followed family or none set. */
const idOf = (value: unknown): string => {
  const ref = modelRefOf(value);

  return ref === undefined || !('id' in ref) ? '' : ref.id;
};

/**
 * The legacy Model list's choices from a list with Models shown applied: per family, its alias where the list has one (which follows the family's
 * newest) and otherwise its newest shown ID, then the other shown models.
 */
export function listedChoices(shown: readonly ShownModel[]): ModelOption[] {
  const choices: ModelOption[] = [];
  const families = new Set<string>();

  for (const model of shown) {
    if (!model.shown) continue;

    // The alias launches the family's newest, so it stands for a shown model only when that is the newest of the whole list.
    const newest = model.family === undefined ? undefined : shown.find((one) => one.family === model.family && one.alias !== true);
    const alias = model.family === undefined || families.has(model.family) || newest?.id !== model.id ? undefined : shown.find((one) => one.alias === true && one.family === model.family);

    if (model.family !== undefined) families.add(model.family);
    if (alias !== undefined) choices.push({ id: alias.id, label: `${model.label} (newest)` });
    else choices.push({ id: model.id, label: model.label });
  }

  return choices;
}

/**
 * The harnesses a start may use, those `offered` takes by their status, in registration order, and their models: the shown models of the list
 * detection last read (`lists`), then the configured model and the other models settings.json names that may be the harness's own, the triage
 * model and those of the task playbooks run in it, unless another registered harness owns the model. An alias is offered for each family that
 * has one (`listedChoices`), and otherwise only where settings name it, labeled as its list labels it.
 */
export async function installedHarnesses(harnesses: Pick<Registry<HarnessKind>, 'all'>, config: () => Config, offered: (id: string) => boolean, lists: (id: string) => HarnessModels | null): Promise<InstalledHarness[]> {
  const { settings, playbooks } = config();
  const registered = harnesses.all();
  const installed = registered.filter(([id]) => offered(id));
  const named = (id: string) =>
    [idOf(settings.triage.model), ...[...playbooks.values()].flatMap((one) => (one.kind === 'task' && (one.harness ?? settings.models.default.harness) === id ? [idOf(one.model)] : []))].filter(
      (model) => !registered.some(([other, kind]) => other !== id && kind.ownsModel(model)),
    );

  return installed.map(([id, kind]) => {
    const values = harnessValues(settings.harnesses, id);
    const key = kind.settings.launch.model;
    const configured = idOf(values[key]);
    const listed = lists(id);
    const shown = listed === null ? null : modelsShown(listed.models, shownSwitches(values), kind.ownProvider);
    const choices: ModelOption[] = listedChoices(shown ?? []);

    // A model settings name is offered even when Models shown hides it, but not one the harness hides or that is not for coding.
    for (const model of [configured, ...named(id)]) {
      const known = shown?.find((one) => one.id === model);

      if (model !== '' && !choices.some((one) => one.id === model) && known?.rule !== 'harness-hidden' && known?.rule !== 'not-coding') {
        choices.push({ id: model, label: shown?.find((one) => one.id === model)?.label ?? modelName(model) });
      }
    }

    const text = (field: string): string | null => (typeof values[field] === 'string' && (values[field] as string).trim() !== '' ? (values[field] as string).trim() : null);
    const defaults = preference(modelRefOf(values[key]) ?? null, text(EFFORT_KEY), text(SPEED_KEY), id);

    return { id, kind, configured, choices, list: listed === null || shown === null ? null : { providers: listed.providers, models: shown }, defaults };
  });
}

/** How long the list waits for a harness's detection, under the route's 20 s. */
const FIRST_LIST_MS = 15_000;

/**
 * The New session form's harnesses and models (`installedHarnesses`): those a manual start may use, with a Signed out one's warning, and why each
 * other registered harness is not offered. It waits up to `FIRST_LIST_MS` for each harness still being detected, since a page that asks
 * just after the server starts keeps the answer, and one without the harness's list names its models by ID. A harness that is not Ready is looked at again, so one installed or signed in since shows.
 */
export function harnessListRoutes(harnesses: Pick<Registry<HarnessKind>, 'all'>, config: () => Config, detection: Pick<HarnessDetection, 'status' | 'reason' | 'modelList' | 'settled' | 'recheck'>): RouteHandler[] {
  return [handleRoute(HARNESS_LIST, async () => {
    await Promise.all(harnesses.all().map(([id]) => (detection.status(id) === 'checking' ? detection.settled(id, FIRST_LIST_MS) : detection.recheck(id, FIRST_LIST_MS))));
    // One reading of the statuses, taken before the models are read, so every field of the answer agrees.
    const snapshot = new Map(harnesses.all().map(([id]) => [id, { status: detection.status(id), reason: detection.reason(id) }]));
    const statusOf = (id: string) => snapshot.get(id)!.status;
    const offered = (id: string) => startAllowed(statusOf(id), 'manual');
    const installed = await installedHarnesses(harnesses, config, offered, (id) => detection.modelList(id));
    const warnings = Object.fromEntries(installed.flatMap(({ id, kind }) => (statusOf(id) === 'signed-out' ? [[id, signInWarning(kind)]] : [])));
    const unavailable = Object.fromEntries([...snapshot].flatMap(([id, { reason }]) => (offered(id) ? [] : [[id, reason ?? '']])));

    return {
      status: 200,
      body: {
        sessionFiles: true,
        defaultHarness: config().settings.models.default.harness,
        harnesses: installed.map(({ id, kind }) => {
          const values = harnessValues(config().settings.harnesses, id);
          return {
            ...harnessDescriptor([id, kind]),
            permissions: {
              modes: kind.settings.permissionModes,
              default: String(values[kind.settings.launch.permissionMode] ?? ''),
            },
          };
        }),
        models: Object.fromEntries(installed.map(({ id, configured }) => [id, configured])),
        modelChoices: Object.fromEntries(installed.map(({ id, choices }) => [id, choices])),
        // The Mode select starts at the mode the harness's setting gives a new session.
        modes: Object.fromEntries(installed.map(({ id, kind }) => [id, kind.modes.run === 'switch' ? { default: startMode(kind.modes, harnessValues(config().settings.harnesses, id), kind.settings, null) } : null])),
        warnings,
        unavailable,
        statuses: Object.fromEntries(installed.map(({ id }) => [id, statusOf(id)])),
        defaults: Object.fromEntries(installed.map(({ id, defaults }) => [id, defaults])),
        lists: Object.fromEntries(installed.flatMap(({ id, kind, list }) => (list === null ? [] : [[id, { ...(kind.ownProvider === undefined ? {} : { ownProvider: kind.ownProvider }), ...list }]]))),
        extremeEffort: config().settings.ui.extremeEffort,
        ...(installed.length === 0 ? { error: noneOffered(harnesses.all().map(([id, { label }]) => ({ label, reason: unavailable[id] ?? '' }))) } : {}),
      },
    };
  })];
}
