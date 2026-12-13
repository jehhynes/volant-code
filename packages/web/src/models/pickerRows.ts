// What the Harness and model selector lists: its rows across harnesses, grouped by model provider where they span more than one, and how a pick
// becomes a model choice. Pure, so the component only draws it.
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import type { ModelPreference, ModelProvider, ModelRef, ShownModel } from '@volant/shared/models';
import { modelName, STANDARD_SPEED } from '@volant/shared/models';

/** A harness the selector may choose: its mark, status, a warning it is offered with, and its model list with Models shown applied. */
export interface PickerHarness {
  readonly id: string;
  readonly mark: Readonly<HarnessDescriptor>;
  readonly status?: HarnessStatus;
  /** Shown under the field while it is chosen, such as a Signed out harness's. */
  readonly warning?: string;
  /** Why it cannot be chosen; a harness with one is listed only for a value that names it. */
  readonly unavailable?: string;
  readonly list: { readonly ownProvider?: string; readonly providers: readonly ModelProvider[]; readonly models: readonly ShownModel[] } | null;
}

/** A harness model on a row: its harness, its entry, and what picking it stores. */
export interface RowModel {
  readonly harness: string;
  readonly model: ShownModel;
  /** `{ follow }` for its family's newest, else `{ id }`. */
  readonly ref: ModelRef;
}

/** One model, as one or more harnesses run it. */
export interface PickerRow {
  /** The module's shared model key, else the harness and ID. */
  readonly key: string;
  readonly label: string;
  readonly provider: string | undefined;
  readonly models: readonly RowModel[];
}

export interface PickerGroup {
  /** Null where the rows span one model provider, so no heading shows; `other` holds models no module could place. */
  readonly provider: { id: string; label: string } | null;
  readonly rows: readonly PickerRow[];
}

/** What Show all adds: the models the operator's switches, the endpoint rule or the generation rule hide, never an alias, a model not for coding or one its harness hides. */
const SHOWN_BY_ALL: ReadonlySet<ShownModel['rule']> = new Set(['you', 'provider', 'endpoint', 'older']);

/** Each family's newest model in a list, by family: the first non-alias entry, since a module lists each family newest first. */
function newestByFamily(models: readonly ShownModel[]): Map<string, string> {
  const newest = new Map<string, string>();

  for (const model of models) {
    if (model.family !== undefined && model.alias !== true && !newest.has(model.family)) newest.set(model.family, model.id);
  }

  return newest;
}

/** What picking `model` stores: following its family while it is that family's newest, else its ID. */
export function refOf(model: Pick<ShownModel, 'id' | 'family'>, models: readonly ShownModel[]): ModelRef {
  return model.family !== undefined && newestByFamily(models).get(model.family) === model.id ? { follow: model.family } : { id: model.id };
}

/** The listed model a reference runs on in `models`: the entry of its ID, its family's newest, or the harness's default. */
export function modelOf(ref: ModelRef | undefined, models: readonly ShownModel[]): ShownModel | undefined {
  if (ref === undefined || ref === 'default') return models.find((one) => one.isDefault);
  if ('id' in ref) {
    const entry = models.find((one) => one.id === ref.id);

    return entry?.alias === true ? models.find((one) => one.family === entry.family && one.alias !== true) : entry;
  }

  const id = newestByFamily(models).get(ref.follow);

  return id === undefined ? undefined : models.find((one) => one.id === id);
}

const words = (query: string): string[] => query.toLocaleLowerCase().split(/\s+/).filter((one) => one !== '');

/**
 * The selector's rows: the shown models of `harnesses` (all models with `all`), each model once with a chip per harness that runs it, joined by
 * the module's shared key; filtered by `query` over the model's label, family, model provider and harness names; grouped under their model
 * provider only where the rows span more than one. Harnesses with a reason they cannot be chosen list nothing.
 */
export function pickerGroups(harnesses: readonly PickerHarness[], { query = '', all = false }: { query?: string; all?: boolean } = {}): PickerGroup[] {
  const rows = new Map<string, { key: string; label: string; provider: string | undefined; models: RowModel[] }>();
  const providers = new Map<string, string>();

  for (const harness of harnesses) {
    if (harness.unavailable !== undefined || harness.list === null) continue;

    for (const provider of harness.list.providers) providers.set(provider.id, provider.label);
    for (const model of harness.list.models) {
      if (model.alias === true || (!model.shown && !(all && SHOWN_BY_ALL.has(model.rule)))) continue;

      const key = model.model ?? `${harness.id}/${model.id}`;
      const row = rows.get(key) ?? { key, label: model.label, provider: model.provider, models: [] };

      row.models.push({ harness: harness.id, model, ref: refOf(model, harness.list.models) });
      rows.set(key, row);
    }
  }

  const sought = words(query);
  const label = (harness: string) => harnesses.find((one) => one.id === harness)?.mark.label ?? harness;
  const matches = (row: PickerRow): boolean => {
    const text = [row.label, row.provider === undefined ? 'other' : (providers.get(row.provider) ?? row.provider), ...row.models.flatMap(({ harness, model }) => [label(harness), model.family ?? '', model.id])].join(' ').toLocaleLowerCase();

    return sought.every((word) => text.includes(word));
  };
  const kept = [...rows.values()].filter(matches);
  const order = [...new Set(kept.map((row) => row.provider ?? 'other'))];

  if (order.length <= 1) return kept.length === 0 ? [] : [{ provider: null, rows: kept }];

  // Model providers in the order their models first appear; models no module could place last.
  order.sort((one, two) => (one === 'other' ? 1 : two === 'other' ? -1 : 0));
  return order.map((id) => ({ provider: { id, label: id === 'other' ? 'Other' : (providers.get(id) ?? id) }, rows: kept.filter((row) => (row.provider ?? 'other') === id) }));
}

/**
 * The harness a press on a row picks: the current one when it runs the model, the only one when one does; null when the row must ask which.
 */
export function rowHarness(row: PickerRow, current: string | undefined): string | null {
  if (current !== undefined && row.models.some((one) => one.harness === current)) return current;

  return row.models.length === 1 ? row.models[0]!.harness : null;
}

/**
 * The choice after picking `model` in `harness`: the harness and model replaced; the effort and speed kept only where the new model takes them,
 * else left to inherit.
 */
export function picked(value: ModelPreference, harness: string, ref: ModelRef, model: Pick<ShownModel, 'efforts' | 'speeds'> | undefined): ModelPreference {
  const keeps = (level: string | undefined, levels: readonly string[] | undefined): level is string => level !== undefined && (levels === undefined || levels.includes(level));

  return {
    harness,
    model: ref,
    ...(keeps(value.effort, model?.efforts) ? { effort: value.effort } : {}),
    ...(keeps(value.speed, model?.speeds) ? { speed: value.speed } : {}),
  };
}

const capital = (text: string): string => (text === '' ? text : text[0]!.toUpperCase() + text.slice(1));

/** An effort as the selector shows it, such as High. */
export const effortLabel = (effort: string): string => capital(effort);

/** A speed as the selector shows it: its label where the model names one, such as Fast, Standard for the standard tier. */
export function speedLabel(speed: string, model: Pick<ShownModel, 'speedLabels'> | undefined): string {
  return speed === STANDARD_SPEED ? 'Standard' : (model?.speedLabels?.[speed] ?? capital(speed));
}

/** What a choice shows in its field: its harness, the model's name, and its effort and speed after it, such as "Opus 5.5 · High · Fast". */
export interface ChoiceText {
  readonly harness: PickerHarness | undefined;
  readonly model: string;
  /** "High · Fast", empty when neither is set. */
  readonly levels: string;
  /** Why the chosen model cannot run as listed, such as "Not in Models shown"; null when it shows. */
  readonly note: string | null;
}

/** How a model choice reads, in `harnesses`, with `fallback` naming the harness when the choice names none. */
export function choiceText(value: ModelPreference, harnesses: readonly PickerHarness[], fallback?: string): ChoiceText {
  const id = value.harness ?? fallback;
  const harness = harnesses.find((one) => one.id === id);
  const models = harness?.list?.models ?? [];
  const ref = value.model;
  const model = modelOf(ref, models);
  const name = harness?.mark.label ?? id ?? '';
  const label =
    ref === undefined || ref === 'default'
      ? ref === 'default' || model === undefined
        ? `${name}'s default`
        : model.label
      : 'follow' in ref
        ? (model?.label ?? `Newest ${capital(ref.follow)}`)
        : (models.find((one) => one.id === ref.id)?.label ?? modelName(ref.id));
  const levels = [value.effort === undefined ? null : effortLabel(value.effort), value.speed === undefined ? null : speedLabel(value.speed, model)].filter((one) => one !== null).join(' · ');
  const note =
    harness?.unavailable !== undefined
      ? harness.unavailable
      : ref === undefined || ref === 'default' || harness?.list == null
        ? null
        : model === undefined
          ? `Not listed by ${name}`
          : 'id' in ref && models.find((one) => one.id === ref.id)?.alias === true
            ? null
            : model.shown
              ? null
              : 'Not in Models shown';

  return { harness, model: label, levels, note };
}
