// The New session form's harness choice: the harnesses whose CLI the server finds, and each one's models.
import { harnessDescriptor, harnessValues, startMode } from '@volant/domain/harnesses/harness';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Registry } from '@volant/shared/registry';
import { HARNESS_LIST, HARNESS_LIST_AT_OLDER_PATH } from '@volant/shared/routes/newSessionRoutes';
import type { ModelChoice } from '@volant/shared/routes/newSessionRoutes';
import type { Config } from '../settings/config.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** Why New session lists no harness: none of the registered harnesses' CLIs is found, as "Neither Claude nor Codex is installed.". */
export function noneInstalled(labels: readonly string[]): string {
  if (labels.length <= 1) {
    return labels.length === 0 ? 'No harness is registered.' : `${labels[0]} is not installed.`;
  }

  return labels.length === 2 ? `Neither ${labels[0]} nor ${labels[1]} is installed.` : `None of ${labels.slice(0, -1).join(', ')} or ${labels.at(-1)} is installed.`;
}

/** An installed harness as a new session may start in it: its ID and declaration, its configured model ('' for its CLI's default) and its model choices. */
export interface InstalledHarness {
  id: string;
  kind: HarnessKind;
  configured: string;
  choices: ModelChoice[];
}

/**
 * The harnesses a new session can start in, those whose CLI the server finds, in registration order, and their models: the configured model,
 * then the form's choices. Each harness is also given the other models settings.json names that may be its own, the triage model and those of
 * the task playbooks run in it, unless another registered harness owns the model.
 */
export async function installedHarnesses(harnesses: Pick<Registry<HarnessKind>, 'all'>, config: () => Config): Promise<InstalledHarness[]> {
  const { settings, playbooks } = config();
  const registered = harnesses.all();
  const found = await Promise.all(registered.map(([id, kind]) => kind.available(harnessValues(settings.harnesses, id))));
  const installed = registered.filter((_, index) => found[index]);
  const named = (id: string) =>
    [settings.triage.model, ...[...playbooks.values()].flatMap((one) => (one.kind === 'task' && (one.harness ?? settings.models.default.harness) === id ? [one.model ?? ''] : []))].filter(
      (model) => !registered.some(([other, kind]) => other !== id && kind.ownsModel(model.trim())),
    );
  const models = await Promise.all(installed.map(([id, kind]) => kind.models(harnessValues(settings.harnesses, id), named(id))));

  return installed.map(([id, kind], index) => ({ id, kind, configured: models[index]!.configured, choices: models[index]!.choices }));
}

/**
 * The New session form's harnesses and models (`installedHarnesses`), and why none is offered when no harness's CLI is found, at its path and
 * at the path a page of an earlier build asks.
 */
export function harnessListRoutes(harnesses: Pick<Registry<HarnessKind>, 'all'>, config: () => Config): RouteHandler[] {
  return [HARNESS_LIST, HARNESS_LIST_AT_OLDER_PATH].map((route) => handleRoute(route, async () => {
    const installed = await installedHarnesses(harnesses, config);

    return {
      status: 200,
      body: {
        defaultHarness: config().settings.models.default.harness,
        harnesses: installed.map(({ id, kind }) => harnessDescriptor([id, kind])),
        models: Object.fromEntries(installed.map(({ id, configured }) => [id, configured])),
        modelChoices: Object.fromEntries(installed.map(({ id, choices }) => [id, choices])),
        // The Mode select starts at the mode the harness's setting gives a new session.
        modes: Object.fromEntries(installed.map(({ id, kind }) => [id, kind.modes.run === 'switch' ? { default: startMode(kind.modes, harnessValues(config().settings.harnesses, id), kind.settings, null) } : null])),
        ...(installed.length === 0 ? { error: noneInstalled(harnesses.all().map(([, { label }]) => label)) } : {}),
      },
    };
  }));
}
