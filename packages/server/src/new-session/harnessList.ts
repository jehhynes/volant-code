// The New session form's harness choice: the harnesses a manual start may use as detection found them, and each one's models.
import { harnessDescriptor, harnessValues, startMode } from '@volant/domain/harnesses/harness';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Registry } from '@volant/shared/registry';
import { HARNESS_LIST, HARNESS_LIST_AT_OLDER_PATH } from '@volant/shared/routes/newSessionRoutes';
import type { ModelOption } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessModels, ModelProvider, ShownModel } from '@volant/shared/models';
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
    return 'No harness is registered.';
  }

  if (harnesses.some(({ label, reason }) => reason !== `${label} is not installed.`)) {
    return harnesses.map(({ reason }) => reason).join(' ');
  }

  if (labels.length === 1) {
    return `${labels[0]} is not installed.`;
  }

  return labels.length === 2 ? `Neither ${labels[0]} nor ${labels[1]} is installed.` : `None of ${labels.slice(0, -1).join(', ')} or ${labels.at(-1)} is installed.`;
}

/** The warning a Signed out harness is offered with, naming its sign-in command. */
export function signInWarning(kind: Pick<HarnessKind, 'label' | 'program'>): string {
  return `${kind.label} is signed out.${kind.program.signIn === undefined ? '' : ` Sign in with ${kind.program.signIn.join(' ')}.`}`;
}

/**
 * A harness a new session may start in: its ID and declaration, its configured model ('' for its CLI's default), its model choices as the
 * New session form lists them, and its model list with Models shown applied, null before detection read one.
 */
export interface InstalledHarness {
  id: string;
  kind: HarnessKind;
  configured: string;
  choices: ModelOption[];
  list: { providers: ModelProvider[]; models: ShownModel[] } | null;
}

/**
 * The harnesses a start may use, those `offered` takes by their status, in registration order, and their models: the shown models of the list
 * detection last read (`lists`), then the configured model and the other models settings.json names that may be the harness's own, the triage
 * model and those of the task playbooks run in it, unless another registered harness owns the model. An alias is offered only where settings
 * name it, labelled as its list labels it.
 */
export async function installedHarnesses(harnesses: Pick<Registry<HarnessKind>, 'all'>, config: () => Config, offered: (id: string) => boolean, lists: (id: string) => HarnessModels | null): Promise<InstalledHarness[]> {
  const { settings, playbooks } = config();
  const registered = harnesses.all();
  const installed = registered.filter(([id]) => offered(id));
  const named = (id: string) =>
    [settings.triage.model, ...[...playbooks.values()].flatMap((one) => (one.kind === 'task' && (one.harness ?? settings.models.default.harness) === id ? [one.model ?? ''] : []))].filter(
      (model) => !registered.some(([other, kind]) => other !== id && kind.ownsModel(model.trim())),
    );

  return installed.map(([id, kind]) => {
    const values = harnessValues(settings.harnesses, id);
    const key = kind.settings.launch.model;
    const configured = typeof values[key] === 'string' ? (values[key] as string).trim() : '';
    const listed = lists(id);
    const shown = listed === null ? null : modelsShown(listed.models, shownSwitches(values), settings.models.generations, kind.ownProvider);
    const choices: ModelOption[] = (shown ?? []).filter((model) => model.shown).map((model) => ({ id: model.id, label: model.label }));

    for (const model of [configured, ...named(id)].map((one) => one.trim())) {
      if (model !== '' && !choices.some((one) => one.id === model)) {
        choices.push({ id: model, label: shown?.find((one) => one.id === model)?.label ?? model });
      }
    }

    return { id, kind, configured, choices, list: listed === null || shown === null ? null : { providers: listed.providers, models: shown } };
  });
}

/**
 * The New session form's harnesses and models (`installedHarnesses`): those a manual start may use, with a Signed out one's warning, and why each
 * other registered harness is not offered; at its path and at the path a page of an earlier build asks.
 */
export function harnessListRoutes(harnesses: Pick<Registry<HarnessKind>, 'all'>, config: () => Config, detection: Pick<HarnessDetection, 'status' | 'reason' | 'modelList'>): RouteHandler[] {
  return [HARNESS_LIST, HARNESS_LIST_AT_OLDER_PATH].map((route) => handleRoute(route, async () => {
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
        defaultHarness: config().settings.models.default.harness,
        harnesses: installed.map(({ id, kind }) => harnessDescriptor([id, kind])),
        models: Object.fromEntries(installed.map(({ id, configured }) => [id, configured])),
        modelChoices: Object.fromEntries(installed.map(({ id, choices }) => [id, choices])),
        // The Mode select starts at the mode the harness's setting gives a new session.
        modes: Object.fromEntries(installed.map(({ id, kind }) => [id, kind.modes.run === 'switch' ? { default: startMode(kind.modes, harnessValues(config().settings.harnesses, id), kind.settings, null) } : null])),
        warnings,
        unavailable,
        statuses: Object.fromEntries(installed.map(({ id }) => [id, statusOf(id)])),
        lists: Object.fromEntries(installed.flatMap(({ id, kind, list }) => (list === null ? [] : [[id, { ...(kind.ownProvider === undefined ? {} : { ownProvider: kind.ownProvider }), ...list }]]))),
        ...(installed.length === 0 ? { error: noneOffered(harnesses.all().map(([id, { label }]) => ({ label, reason: unavailable[id] ?? '' }))) } : {}),
      },
    };
  }));
}
