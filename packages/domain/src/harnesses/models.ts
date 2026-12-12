import type { Generations, HarnessModel, HarnessModels, ModelChoice, ModelPreference, ModelRef, ShownModel, ShownRule } from '@volant/shared/models';

/**
 * What a session in `harness` launches with: the model, effort and speed each from the first of `layers` that sets it, after leaving out layers
 * for another harness. `{ follow }` launches its family's alias where the list has one, else the family's newest listed ID, else the harness's
 * default; `{ id }` launches that ID, listed or not. An effort or speed is kept when the launched model lists it, or, for a model the list does
 * not have, when any model of the harness does; with no list read, as given; otherwise the model's own default (null) applies. An explicit
 * `standard` speed stays, distinct from none, since a model may default to another tier.
 */
export function resolveChoice(harness: string, layers: readonly (ModelPreference | null | undefined)[], list: Pick<HarnessModels, 'models'> | null): ModelChoice {
  const own = layers.filter((layer): layer is ModelPreference => layer != null && (layer.harness === undefined || layer.harness === harness));
  const requested: ModelRef = own.find((layer) => layer.model !== undefined)?.model ?? 'default';
  const models = list?.models ?? [];
  const launched = launchedId(requested, models);
  const model = runsOn(requested, launched, models);
  const known = (pick: (one: HarnessModel) => readonly string[], value: string | undefined): string | null => {
    if (value === undefined || value === '') return null;
    // No list read yet, as for a manual start while its harness is first checked: the value is kept unchecked rather than lost.
    if (list === null) return value;

    return (model === undefined ? models.some((one) => pick(one).includes(value)) : pick(model).includes(value)) ? value : null;
  };
  const effort = known((one) => one.efforts, own.find((layer) => layer.effort !== undefined && layer.effort !== '')?.effort);
  const speed = known((one) => one.speeds, own.find((layer) => layer.speed !== undefined && layer.speed !== '')?.speed);

  return { harness, requested, launched, effort, speed };
}

/**
 * The listed model a choice runs on, whose efforts and speeds it may take: the launched ID's entry, the followed family's newest ID for its
 * alias, or the harness's default for none; undefined when the list does not say.
 */
function runsOn(requested: ModelRef, launched: string | null, models: readonly HarnessModel[]): HarnessModel | undefined {
  if (launched === null) return models.find((one) => one.isDefault);

  const entry = models.find((one) => one.id === launched);

  return entry?.alias === true ? models.find((one) => one.family === entry.family && one.alias !== true) : entry;
}

/** The ID a reference launches; null for the harness's default. */
export function launchedId(ref: ModelRef, models: readonly HarnessModel[]): string | null {
  if (ref === 'default') return null;
  if ('id' in ref) return ref.id;

  const family = models.filter((one) => one.family === ref.follow);

  return (family.find((one) => one.alias === true) ?? family.find((one) => one.alias !== true))?.id ?? null;
}

/** A harness's `models` and `providers` switches, by model ID and by model provider ID. */
export interface ShownSwitches {
  models: Readonly<Record<string, string>>;
  providers: Readonly<Record<string, string>>;
}

/** The switches in a harness's values, keeping only `shown` and `hidden`. */
export function shownSwitches(values: Readonly<Record<string, unknown>>): ShownSwitches {
  const pick = (value: unknown): Record<string, string> =>
    typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).filter(([, one]) => one === 'shown' || one === 'hidden')) as Record<string, string> : {};

  return { models: pick(values['models']), providers: pick(values['providers']) };
}

/**
 * Which of a harness's models the selectors offer, and the rule that decides each, in order: an alias is never listed; a model not for coding or
 * that the harness hides never shows; then the operator's switch on the model, then on its model provider; then a model another company makes
 * served through a configured endpoint is hidden; then `generations`: each family's newest, or every one. `ownProvider` is the model provider
 * the harness's own sign-in serves.
 */
export function modelsShown(models: readonly HarnessModel[], switches: ShownSwitches, generations: Generations, ownProvider: string | undefined): ShownModel[] {
  // Each family's newest that can show at all, decided before any switch, so a switch on one generation never makes another the newest.
  const newest = new Set<string>();
  const families = new Set<string>();

  for (const model of models) {
    if (model.alias === true || model.coding === false || model.hidden || model.family === undefined || families.has(model.family)) continue;
    families.add(model.family);
    newest.add(model.id);
  }

  return models.map((model) => {
    const decided = (shown: boolean, rule: ShownRule): ShownModel => ({ ...model, shown, rule });

    if (model.alias === true) return decided(false, 'alias');
    if (model.coding === false) return decided(false, 'not-coding');
    if (model.hidden) return decided(false, 'harness-hidden');

    const own = switches.models[model.id];

    if (own !== undefined) return decided(own === 'shown', 'you');

    const group = model.provider === undefined ? undefined : switches.providers[model.provider];

    if (group !== undefined) return decided(group === 'shown', 'provider');
    if (model.via === 'endpoint' && model.provider !== undefined && model.provider !== ownProvider) return decided(false, 'endpoint');
    if (generations === 'every') return decided(true, 'every');

    return model.family === undefined || newest.has(model.id) ? decided(true, 'newest') : decided(false, 'older');
  });
}
