import { t } from '@volant/shared/language/serverTexts';
import type { HarnessModel, HarnessModels, ModelProvider } from '@volant/shared/models';
import type { Exec, Launch } from '@volant/domain/contract/harness';
import { executableDirOnPath } from '@volant/core/exec';

/** How long `agy models` may take. */
const MODELS_MS = 30_000;

/** The harness's ID, which its models carry. */
export const ANTIGRAVITY_ID = 'antigravity';

/** The efforts `agy models` names in its IDs, lowest first (AG21). */
const EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;

/** The model providers `agy` serves, placed by their IDs' prefixes. */
const PROVIDERS: readonly (ModelProvider & { pattern: RegExp })[] = [
  { id: 'google', label: 'Google', pattern: /^gemini-/ },
  { id: 'anthropic', label: 'Anthropic', pattern: /^claude-/ },
];

export const GOOGLE = PROVIDERS[0]!.id;

/** One line of `agy models`: an ID and its name, such as `gemini-4-hydrogen-low` and "Gemini 4 Hydrogen (Low)". */
export interface Variant {
  id: string;
  name: string;
}

/** The variants `agy models` printed: one `<id>\t<name>` line each, after its "Fetching available models..." line. */
export function parseVariants(output: string): Variant[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = /^([a-z0-9][a-z0-9.-]*)\t(.+)$/.exec(line.trim());

    return match === null ? [] : [{ id: match[1]!, name: match[2]!.trim() }];
  });
}

/** A variant's logical model and effort: `gemini-4-hydrogen-low` → `gemini-4-hydrogen`, `low`; a variant with no effort is its own model. */
export function splitVariant(id: string): { model: string; effort: string | null } {
  const match = /^(.+)-(low|medium|high|xhigh)$/.exec(id);

  return match === null ? { model: id, effort: null } : { model: match[1]!, effort: match[2]! };
}

/** The variant ID `agy` takes for a logical model and effort: the model with the effort as its suffix, or the model alone without one. */
export function variantOf(model: string, effort: string | null): string {
  return effort === null || effort === '' ? model : `${model}-${effort}`;
}

/** A family and generation: `gemini-4-hydrogen` → gemini-hydrogen 4, `claude-opus-5-5` → claude-opus 5.5; null for another shape. */
export function familyOf(model: string): { family: string; generation: string } | null {
  const gemini = /^gemini-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(model);

  if (gemini !== null) return { family: `gemini-${gemini[2]}`, generation: gemini[1]! };

  const claude = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(model);

  return claude === null ? null : { family: `claude-${claude[1]}`, generation: `${claude[2]}.${claude[3]}` };
}

/**
 * The variants as logical models, one per model with the efforts its variants list, in the order first listed. Orchestrator takes no effort
 * and is hidden; another company's models, which Antigravity serves with its own sign-in, are hidden until their model provider's switch is
 * on. The first Gemini model listed is the one the harness marks.
 */
export function normalize(variants: readonly Variant[]): HarnessModel[] {
  const models = new Map<string, { name: string; efforts: Set<string> }>();

  for (const variant of variants) {
    const { model, effort } = splitVariant(variant.id);
    // A variant's name ends with its effort, as `Gemini 4 Hydrogen (Low)`; Orchestrator's ends with its executor, which stays.
    const entry = models.get(model) ?? { name: effort === null ? variant.name : variant.name.replace(/\s*\([^)]*\)\s*$/, ''), efforts: new Set<string>() };

    if (effort !== null) entry.efforts.add(effort);
    models.set(model, entry);
  }

  let marked = false;

  return [...models].map(([id, entry]) => {
    const provider = PROVIDERS.find((one) => one.pattern.test(id))?.id;
    const efforts = EFFORTS.filter((one) => entry.efforts.has(one));
    const placed = familyOf(id);
    const isDefault = !marked && provider === GOOGLE && placed !== null;

    marked ||= isDefault;

    return {
      harness: ANTIGRAVITY_ID,
      id,
      label: entry.name,
      ...(provider === undefined ? {} : { provider }),
      ...(placed === null ? {} : placed),
      coding: null,
      efforts: [...efforts],
      ...(efforts.includes('medium') ? { defaultEffort: 'medium' } : efforts.length > 0 ? { defaultEffort: efforts[0]! } : {}),
      speeds: [],
      isDefault,
      from: 'listed' as const,
      // Orchestrator's planner and executor choice is a second selector, and it takes no effort.
      hidden: efforts.length === 0,
      via: 'sign-in' as const,
    };
  });
}

/** The logical model and effort `agy` reported it ran, from a hook's or a step's model name; null for a name no listed variant gives. */
export function reverse(name: string, models: readonly HarnessModel[]): { model: string; effort: string | null } | null {
  const split = splitVariant(name);
  const found = models.find((one) => one.id === split.model);

  if (found === undefined) return null;

  return split.effort === null || found.efforts.includes(split.effort) ? split : null;
}

/** A model's context window: 1,048,576 tokens for a Gemini model, as `agy acp` reported it (AG2); null for another, which nothing reported. */
export function agyWindow(model: string | null): number | null {
  return model !== null && /^gemini-/.test(model) ? 1_048_576 : null;
}

/** Antigravity's models from `agy models`, which has no JSON; throws when it fails or lists none. */
export async function antigravityModels(exec: Exec, launch: Launch, at: number): Promise<HarnessModels> {
  // It fetches the list from Google, which can take longer than a version probe.
  const result = await exec(launch.file, [...launch.args, 'models'], { timeoutMs: MODELS_MS, env: executableDirOnPath(launch.program) });
  const variants = result.code === 0 ? parseVariants(result.stdout) : [];

  if (variants.length === 0) {
    throw new Error(result.code === 0 ? t('antigravity.models.none.error') : t('antigravity.models.exited.error', { code: String(result.code) }));
  }

  const models = normalize(variants);
  const used = new Set(models.flatMap((one) => (one.provider === undefined ? [] : [one.provider])));

  return { from: 'listed', at, models, providers: PROVIDERS.filter((one) => used.has(one.id)).map(({ id, label }) => ({ id, label })) };
}
