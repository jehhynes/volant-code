import type { HarnessModel, HarnessModels, ModelChoice, ModelPreference, ModelRef, RunningModel, ShownModel, ShownRule, SwitchFields, SwitchRequest } from '@volant/shared/models';
import type { ModelSwitch } from '../contract/conversation.js';

/**
 * What a session in `harness` launches with: the model, effort and speed each from the first of `layers` that sets it, after leaving out layers
 * for another harness. `{ follow }` launches its family's newest listed ID, never an alias; `{ id }` launches that ID, listed or not. An effort
 * or speed is kept where the model takes it (`levelOn`), else the model's listed one applies. Refused when no layer names a model, as before
 * Settings' model is filled in, or when no listed model follows the family: never the CLI's own default, which changes whenever a terminal
 * session switches models (operator decision 2026-12-14).
 */
export function resolveChoice(harness: string, layers: readonly (ModelPreference | null | undefined)[], list: Pick<HarnessModels, 'models'> | null): ModelChoice | { error: string } {
  const own = layers.filter((layer): layer is ModelPreference => layer != null && (layer.harness === undefined || layer.harness === harness));
  const requested = own.find((layer) => layer.model !== undefined)?.model;

  if (requested === undefined) {
    return { error: list === null ? 'No model is chosen, and the harness has not listed its models yet. Retry, or choose a model in Settings › Models and harnesses.' : 'No model is chosen. Choose one in Settings › Models and harnesses, then Retry.' };
  }

  const models = list?.models ?? [];
  const launched = launchedId(requested, models);

  if (launched === null) return { error: unlisted(requested) };

  const model = models.find((one) => one.id === launched);
  const level = (kind: 'effort' | 'speed'): string | null => levelOn(kind, own.find((layer) => layer[kind] !== undefined && layer[kind] !== '')?.[kind], model, list);

  return { harness, requested, launched, effort: level('effort'), speed: level('speed') };
}

/** Why a followed family launches nothing: no listed model follows it. */
const unlisted = (ref: ModelRef): string => `No listed model is the newest ${'follow' in ref ? ref.follow : ref.id}. Choose another model, then Retry.`;

/**
 * What `value` runs as on `model`: kept where the model takes it, or, for a model the list does not have, where any of the harness's does, or
 * with no list read, as given; otherwise the model's listed effort, or its listed speed (else the standard one) where it has more than one;
 * null where it takes none.
 */
export function levelOn(kind: 'effort' | 'speed', value: string | undefined, model: HarnessModel | undefined, list: { readonly models: readonly HarnessModel[] } | null): string | null {
  const levels = (one: HarnessModel): readonly string[] => (kind === 'effort' ? one.efforts : one.speeds);

  if (value !== undefined && (list === null || (model === undefined ? list.models.some((one) => levels(one).includes(value)) : levels(model).includes(value)))) return value;
  if (model === undefined) return null;

  return kind === 'effort' ? (model.defaultEffort ?? null) : model.speeds.length < 2 ? null : (model.defaultSpeed ?? model.speeds[0]!);
}

/** The efforts every selector offers as a new choice, where a model lists them (operator decision 2026-12-18). */
const OFFERED_EFFORTS: readonly string[] = ['low', 'medium', 'high'];
/** The efforts above High, which the selectors offer only with Show extreme effort levels (`ui.extremeEffort`). */
const EXTREME_EFFORTS: readonly string[] = ['xhigh', 'max'];

/**
 * The efforts a selector offers on a model that lists `efforts`, in the model's listed order: Low, Medium and High, and with `extreme` the levels
 * above High; any other level, as Minimal or an unfamiliar ID, never. `current`, the effort the field runs at or inherits, stays offered where it
 * is hidden, so it shows as chosen until effort itself is picked. Validation, launch and Claude's terminal effort keep the full scale.
 */
export function offeredEfforts(efforts: readonly string[], extreme: boolean, current: string | null): string[] {
  return efforts.filter((one) => one === current || OFFERED_EFFORTS.includes(one) || (extreme && EXTREME_EFFORTS.includes(one)));
}

/** Why a session takes no change of its model, effort, speed or permission mode during a turn (operator decision 2026-12-18). */
export const TURN_LOCK = 'Locked until this turn ends or you stop it.';

/**
 * Whether a session is in a turn, which no change of its model, effort, speed or permission mode reaches: starting, waiting on the operator, or
 * running other than with background work alone. An idle or ended session, and one whose background work alone runs, takes a change.
 */
export function inTurn(state: string, backgroundOnly: boolean): boolean {
  return state === 'starting' || state === 'waiting' || (state === 'running' && !backgroundOnly);
}

/**
 * What a change of a session's model, effort and speed sends its harness, checked against the harness's list (`label` names the harness): a
 * field that resolves to what runs is left out, so the whole choice may be asked and only what differs switches; then a field the session
 * cannot switch now is refused. An effort or speed is checked against the model it will run on, and null names that model's listed one. A
 * model change keeps the running effort and speed only where the new model takes them, else takes the new model's listed ones; empty where
 * nothing differs.
 */
export function switchTarget(ask: SwitchRequest, running: RunningModel, fields: SwitchFields, list: Pick<HarnessModels, 'models'> | null, label: string): ModelSwitch | { error: string } {
  const names = { model: 'its model', effort: 'effort', speed: 'speed' } as const;
  const models = list?.models ?? [];
  const id = ask.model === undefined ? running.model : launchedId(ask.model, models);

  if (ask.model !== undefined && id === null) return { error: unlisted(ask.model) };

  const entry = models.find((one) => one.id === id);
  // A model that resolves to what runs changes nothing, so a pick of the running settings under another ref restarts nothing.
  const target: ModelSwitch = ask.model === undefined || id === running.model ? {} : { model: { requested: ask.model, id: id! } };

  if (target.model !== undefined && !fields.model) return { error: `${label} cannot switch ${names.model} in this session.` };

  for (const kind of ['effort', 'speed'] as const) {
    const pick = (one: HarnessModel): readonly string[] => (kind === 'effort' ? one.efforts : one.speeds);
    const listed = levelOn(kind, undefined, entry, list);
    // A new model runs at its listed effort or speed where the running one is none, while it lists one, or one it does not take.
    const asked = ask[kind] === undefined && target.model !== undefined && fields[kind] && entry !== undefined && (running[kind] === null ? listed !== null : !pick(entry).includes(running[kind]!)) ? null : ask[kind];

    // A level stays where the model changes, as the new model's session starts at it.
    if (asked === undefined || (target.model === undefined && (asked ?? listed) === running[kind])) continue;
    if (!fields[kind]) return { error: `${label} cannot switch ${names[kind]} in this session.` };
    if (asked !== null && list !== null && !(entry === undefined ? models.some((one) => pick(one).includes(asked)) : pick(entry).includes(asked))) return { error: `${entry?.label ?? id ?? label} takes no ${kind} ${asked}.` };
    target[kind] = asked ?? listed;
  }

  return target;
}

/**
 * The ID a reference launches: a followed family's newest listed ID, as a listed alias's (such as Claude's `opus`), so the harness never
 * resolves it; any other pinned ID as is; null for a family the list has no model of.
 */
export function launchedId(ref: ModelRef, models: readonly HarnessModel[]): string | null {
  const family = 'follow' in ref ? ref.follow : models.find((one) => one.id === ref.id && one.alias === true)?.family;

  return family === undefined && 'id' in ref ? ref.id : (models.find((one) => one.family === family && one.alias !== true)?.id ?? null);
}

/** What picking a listed model stores: following its family while it is the family's newest, else its ID. */
export function pickedRef(model: Pick<HarnessModel, 'id' | 'family'>, models: readonly HarnessModel[]): ModelRef {
  return model.family !== undefined && launchedId({ follow: model.family }, models) === model.id ? { follow: model.family } : { id: model.id };
}

/** The models a selector lists and a handoff may continue on, by their listed IDs: the shown ones, never an alias. */
export function pickable<T extends Pick<ShownModel, 'alias' | 'shown'>>(models: readonly T[]): T[] {
  return models.filter((model) => model.alias !== true && model.shown);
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

/** The ID of each family's newest model that can show at all, decided before any switch, so a switch on one generation never makes another the newest. */
export function familyNewest(models: readonly HarnessModel[]): Set<string> {
  const newest = new Set<string>();
  const families = new Set<string>();

  for (const model of models) {
    if (model.alias === true || model.coding === false || model.hidden || model.family === undefined || families.has(model.family)) continue;
    families.add(model.family);
    newest.add(model.id);
  }

  return newest;
}

/**
 * Whether a model counts as an older generation, hidden until switched on: one its family has a newer model of, or a listed model in no family
 * and from no known model provider, such as an early-access codename, unless the harness marks it its default. A configured endpoint does not
 * exempt it: one that relays the harness's sign-in, as a local proxy set as Codex's `openai_base_url`, lists the sign-in's own models.
 */
export function olderModel(model: HarnessModel, newest: ReadonlySet<string>): boolean {
  return model.family === undefined ? model.from === 'listed' && model.provider === undefined && !model.isDefault : !newest.has(model.id);
}

/**
 * Which of a harness's models the selectors offer, and the rule that decides each, in order: an alias is never listed; a model not for coding or
 * that the harness hides never shows; then the operator's switch on the model, then on its model provider; then a model another company makes
 * served through a configured endpoint is hidden; then only each family's newest shows, and a listed model in no family and from no known
 * model provider is hidden as an older generation is. `ownProvider` is the model provider
 * the harness's own sign-in serves.
 */
export function modelsShown(models: readonly HarnessModel[], switches: ShownSwitches, ownProvider: string | undefined): ShownModel[] {
  const newest = familyNewest(models);

  return models.map((model) => {
    const decided = (shown: boolean, rule: ShownRule): ShownModel => ({ ...model, shown, rule });

    if (model.alias === true) return decided(false, 'alias');
    if (model.coding === false) return decided(false, 'not-coding');
    if (model.hidden) return decided(false, 'harness-hidden');

    const own = switches.models[model.id];

    if (own !== undefined) return decided(own === 'shown', 'you');

    const group = model.provider === undefined ? undefined : switches.providers[model.provider];

    if (group !== undefined) return decided(group === 'shown', 'provider');
    // Another company's model is hidden until switched on, as Claude through Antigravity's own sign-in.
    if (model.via !== null && model.provider !== undefined && model.provider !== ownProvider) return decided(false, model.via === 'endpoint' ? 'endpoint' : 'other-company');

    return olderModel(model, newest) ? decided(false, 'older') : decided(true, 'newest');
  });
}
