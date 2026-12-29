import { t } from '@volant/shared/language/serverTexts';
import type { HarnessModel, HarnessModels, ModelProvider } from '@volant/shared/models';
import { modelName } from '@volant/shared/models';
import type { AppServer } from './app-server/appServer.js';

/** The model providers Codex's list can hold, placed by their IDs' prefixes. */
const PROVIDERS: readonly (ModelProvider & { pattern: RegExp })[] = [
  { id: 'openai', label: 'OpenAI', pattern: /^(gpt-|chatgpt-|codex(?:-|$)|o\d(?:-|$))/ },
  { id: 'google', label: 'Google', pattern: /^gemini-/ },
  { id: 'anthropic', label: 'Anthropic', pattern: /^claude-/ },
];

/** Hosts of OpenAI's own sign-in; a default provider with another base URL serves Codex through a configured endpoint. */
const OWN_HOSTS = ['api.openai.com', 'chatgpt.com'];

type Json = Record<string, unknown>;

const object = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A model ID's family and generation: `gpt-6.2-sol` → gpt-sol 6.2, `gpt-5.5` → gpt 5.5, `gemini-4-neon` → gemini-neon 4; null for another shape. */
export function codexFamily(id: string): { family: string; generation: string } | null {
  const match = /^(gpt|gemini)-(\d+(?:\.\d+)*)(?:-([a-z]+))?$/.exec(id.toLowerCase());

  return match === null ? null : { family: match[3] === undefined ? match[1]! : `${match[1]}-${match[3]}`, generation: match[2]! };
}

const compareGenerations = (a: string, b: string): number => {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];

  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (y[i] ?? 0) - (x[i] ?? 0);

    if (diff !== 0) return diff;
  }

  return 0;
};

/** Whether Codex's default model provider is its own sign-in or a configured endpoint, from `modelProvider/list`; null when it does not say. */
export function codexVia(answer: unknown): 'sign-in' | 'endpoint' | null {
  const { data, defaultProviderId } = object(answer);
  const provider = (Array.isArray(data) ? data.map(object) : []).find((one) => one['id'] === defaultProviderId);

  if (provider === undefined) return null;

  if (provider['id'] !== 'openai') return 'endpoint';

  const base = text(provider['baseUrl']);

  if (base === null) return 'sign-in';

  try {
    const host = new URL(base).hostname;

    return OWN_HOSTS.some((own) => host === own || host.endsWith(`.${own}`)) ? 'sign-in' : 'endpoint';
  } catch {
    return 'endpoint';
  }
}

/** A `model/list` entry as a harness model; null without an ID. */
export function codexModel(entry: unknown, via: 'sign-in' | 'endpoint' | null): HarnessModel | null {
  const model = object(entry);
  const id = text(model['model']) ?? text(model['id']);

  if (id === null) return null;

  const efforts = (Array.isArray(model['supportedReasoningEfforts']) ? model['supportedReasoningEfforts'].map(object) : []).flatMap((one) => (text(one['reasoningEffort']) === null ? [] : [one['reasoningEffort'] as string]));
  const tiers = (Array.isArray(model['serviceTiers']) ? model['serviceTiers'].map(object) : []).flatMap((one) => (text(one['id']) === null ? [] : [{ id: one['id'] as string, name: text(one['name']) ?? (one['id'] as string) }]));
  const provider = PROVIDERS.find((one) => one.pattern.test(id.toLowerCase()));
  // A model Codex names a successor for belongs to its successor's family, as an older generation.
  const own = codexFamily(id);
  const successor = text(model['upgrade']) === null ? null : codexFamily(model['upgrade'] as string);
  const placed = own === null ? null : successor === null ? own : { family: successor.family, generation: own.generation };
  const defaultEffort = text(model['defaultReasoningEffort']);
  const defaultSpeed = text(model['defaultServiceTier']);

  return {
    harness: 'codex',
    id,
    label: text(model['displayName']) ?? modelName(id),
    ...(provider === undefined ? {} : { provider: provider.id }),
    ...(placed === null ? {} : placed),
    coding: text(model['modelSpecialty']) === null ? null : false,
    efforts,
    ...(defaultEffort !== null && efforts.includes(defaultEffort) ? { defaultEffort } : {}),
    speeds: tiers.length === 0 ? [] : ['standard', ...tiers.map((one) => one.id)],
    ...(tiers.length === 0 ? {} : { speedLabels: { standard: t('models.standard.label'), ...Object.fromEntries(tiers.map((one) => [one.id, one.name])) } }),
    ...(defaultSpeed === null ? {} : { defaultSpeed }),
    isDefault: model['isDefault'] === true,
    from: 'listed',
    hidden: model['hidden'] === true,
    via,
  };
}

/** Orders a list with each family's models newest first, where the first of the family stood; models without a family keep their place. */
export function newestFirst(models: readonly HarnessModel[]): HarnessModel[] {
  const families = new Map<string, HarnessModel[]>();

  for (const model of models) {
    if (model.family !== undefined) families.set(model.family, [...(families.get(model.family) ?? []), model]);
  }

  const placed = new Set<string>();

  return models.flatMap((model) => {
    if (model.family === undefined) return [model];
    if (placed.has(model.family)) return [];

    placed.add(model.family);
    return [...families.get(model.family)!].sort((a, b) => compareGenerations(a.generation ?? '0', b.generation ?? '0'));
  });
}

/** Codex's models from the app-server's `model/list`, hidden ones included, and whether its default provider is a configured endpoint; throws when the list fails. */
export async function codexModels(appServer: Pick<AppServer, 'request'>, at: number): Promise<HarnessModels> {
  const via = codexVia(await appServer.request('modelProvider/list', {}).catch(() => null));
  const models: HarnessModel[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < 5; page++) {
    const answer = object(await appServer.request('model/list', { includeHidden: true, ...(cursor === null ? {} : { cursor }) }));

    for (const entry of Array.isArray(answer['data']) ? answer['data'] : []) {
      const model = codexModel(entry, via);

      if (model !== null && !models.some((one) => one.id === model.id)) models.push(model);
    }

    cursor = text(answer['nextCursor']);

    if (cursor === null) break;
  }

  const used = new Set(models.flatMap((one) => (one.provider === undefined ? [] : [one.provider])));

  return { from: 'listed', at, models: newestFirst(models), providers: PROVIDERS.filter((one) => used.has(one.id)).map(({ id, label }) => ({ id, label })) };
}
