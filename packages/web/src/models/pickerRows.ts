// What the Harness and model selector lists: a harness's rows, grouped by model provider where they span more than one, and how a pick becomes a
// model choice. Pure, so the component only draws it.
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
  /** Why it cannot be chosen: its segment shows disabled, with this as its tooltip. */
  readonly unavailable?: string;
  /** Why a model of it cannot be chosen here, by model ID, such as a conversation too large for its window. */
  readonly refuses?: Readonly<Record<string, string>>;
  readonly list: { readonly ownProvider?: string; readonly providers: readonly ModelProvider[]; readonly models: readonly ShownModel[] } | null;
}

/** A model on a row: its entry, and what picking it stores, `{ follow }` for its family's newest, else `{ id }`. */
export interface PickerRow {
  readonly model: ShownModel;
  readonly ref: ModelRef;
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
 * The selector's rows for one harness: its shown models (all models with `all`), filtered by `query` over the model's label, family, ID and
 * model provider, and grouped under their model provider only where they span more than one. A harness that cannot be chosen lists nothing.
 */
export function pickerGroups(harness: PickerHarness, { query = '', all = false }: { query?: string; all?: boolean } = {}): PickerGroup[] {
  if (harness.unavailable !== undefined || harness.list === null) return [];

  const { list } = harness;
  const providers = new Map(list.providers.map((one) => [one.id, one.label]));
  const sought = words(query);
  const rows = list.models
    .filter((model) => model.alias !== true && (model.shown || (all && SHOWN_BY_ALL.has(model.rule))))
    .filter((model) => {
      const text = [model.label, model.provider === undefined ? 'other' : (providers.get(model.provider) ?? model.provider), model.family ?? '', model.id].join(' ').toLocaleLowerCase();

      return sought.every((word) => text.includes(word));
    })
    .map((model) => ({ model, ref: refOf(model, list.models) }));
  const order = [...new Set(rows.map((row) => row.model.provider ?? 'other'))];

  if (order.length <= 1) return rows.length === 0 ? [] : [{ provider: null, rows }];

  // Model providers in the order their models first appear; models no module could place last.
  order.sort((one, two) => (one === 'other' ? 1 : two === 'other' ? -1 : 0));
  return order.map((id) => ({ provider: { id, label: id === 'other' ? 'Other' : (providers.get(id) ?? id) }, rows: rows.filter((row) => (row.model.provider ?? 'other') === id) }));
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
  // A harness's default reads as the model it resolves to, where the list names one.
  const label =
    ref === undefined || ref === 'default'
      ? model === undefined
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
