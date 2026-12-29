// What the Model and harness selector lists: a harness's rows, grouped by model provider where they span more than one, and how a pick becomes a
// model choice. Pure, so the component only draws it.
import type { PlainKey } from '@volant/shared/language/texts';
import { t } from '../language/pageTexts.js';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import type { StartDraft } from '@volant/shared/routes/startDraftRoutes';
import type { ModelPreference, ModelProvider, ModelRef, ShownModel } from '@volant/shared/models';
import { modelName, STANDARD_SPEED } from '@volant/shared/models';
import { launchedId, levelOn, pickable, pickedRef } from '@volant/domain/harnesses/models';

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
  /** Why nothing in it can be picked, its models, levels and permission modes, as an ended session's own harness where it cannot resume. */
  readonly blocked?: string;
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

/** The listed model a reference runs on in `models`, as a start launches it (`launchedId`); undefined for none or one the list lacks. */
export function modelOf(ref: ModelRef | undefined, models: readonly ShownModel[]): ShownModel | undefined {
  const id = ref === undefined ? null : launchedId(ref, models);

  return models.find((one) => one.id === id);
}

/**
 * The selector's rows for one harness: its shown models (Models shown), grouped under their model provider only where they span more than one.
 * A harness that cannot be chosen lists nothing.
 */
export function pickerGroups(harness: PickerHarness): PickerGroup[] {
  if (harness.unavailable !== undefined || harness.list === null) return [];

  const { list } = harness;
  const providers = new Map(list.providers.map((one) => [one.id, one.label]));
  const rows = pickable(list.models).map((model) => ({ model, ref: pickedRef(model, list.models) }));
  const order = [...new Set(rows.map((row) => row.model.provider ?? 'other'))];

  if (order.length <= 1) return rows.length === 0 ? [] : [{ provider: null, rows }];

  // Model providers in the order their models first appear; models no module could place last.
  order.sort((one, two) => (one === 'other' ? 1 : two === 'other' ? -1 : 0));
  return order.map((id) => ({ provider: { id, label: id === 'other' ? t('models.otherProvider.label') : (providers.get(id) ?? id) }, rows: rows.filter((row) => (row.model.provider ?? 'other') === id) }));
}

/**
 * The choice after picking `model` in `harness`: the harness and model replaced; the effort and speed kept only where the new model takes them,
 * else left to the model's listed ones.
 */
export function picked(value: ModelPreference, harness: string, ref: ModelRef, model: Pick<ShownModel, 'efforts' | 'speeds'>): ModelPreference {
  const keeps = (level: string | undefined, levels: readonly string[]): level is string => level !== undefined && levels.includes(level);

  return {
    harness,
    model: ref,
    ...(keeps(value.effort, model.efforts) ? { effort: value.effort } : {}),
    ...(keeps(value.speed, model.speeds) ? { speed: value.speed } : {}),
  };
}

/**
 * `choice` as the selector shows it in its harness's `list`, and as a handoff or start sends it so the session runs what was shown: the effort and
 * speed the model runs at (`levelOn`), each absent where it takes none.
 */
export function shownChoice(choice: ModelPreference, list: PickerHarness['list']): ModelPreference {
  const model = modelOf(choice.model, list?.models ?? []);
  const { effort: _effort, speed: _speed, ...rest } = choice;
  const effort = levelOn('effort', choice.effort, model, list);
  const speed = levelOn('speed', choice.speed, model, list);

  return { ...rest, ...(effort === null ? {} : { effort }), ...(speed === null ? {} : { speed }) };
}

/**
 * What a work item's start inherits, as the server's start resolves it (startsStore.ts `startSession`): playbook `name`'s Run as, or with no
 * playbook the work item's own choice, in its harness over that harness's choice in Settings (`choice`), and Settings' choice in every other
 * harness (`bases`). Null before the start draft is read, or for a playbook it does not list.
 */
export function inheritedChoice(
  read: Pick<StartDraft, 'own' | 'playbooks'> | null,
  name: string | null,
  defaults: Readonly<Record<string, ModelPreference>>,
): { choice: ModelPreference; bases: Readonly<Record<string, ModelPreference>> } | null {
  const own = read === null ? null : name === null ? read.own : (read.playbooks.find((one) => one.name === name)?.runAs ?? null);

  if (own == null) return null;

  const harness = own.harness;
  const choice = { ...(harness === undefined ? {} : (defaults[harness] ?? {})), ...own };

  return { choice, bases: harness === undefined ? defaults : { ...defaults, [harness]: choice } };
}

const capital = (text: string): string => (text === '' ? text : text[0]!.toUpperCase() + text.slice(1));

const EFFORT_KEYS: Readonly<Record<string, PlainKey>> = { minimal: 'models.minimal.label', low: 'models.low.label', medium: 'models.medium.label', high: 'models.high.label', xhigh: 'models.extraHigh.label', max: 'models.max.label' };

/** An effort as the selector shows it, such as High or Extra high; one without a name in the language files shows its ID. */
export const effortLabel = (effort: string): string => (Object.hasOwn(EFFORT_KEYS, effort) ? t(EFFORT_KEYS[effort]!) : capital(effort));

/** A speed as the selector shows it: its label where the model names one, such as Fast, Standard for the standard tier. */
export function speedLabel(speed: string, model: Pick<ShownModel, 'speedLabels'> | undefined): string {
  return speed === STANDARD_SPEED ? t('models.standard.label') : (model?.speedLabels?.[speed] ?? capital(speed));
}

/** What a choice shows in its field: its harness, the model's name, and the effort and speed it runs at, such as "Opus 5.5 · High · Fast". */
export interface ChoiceText {
  readonly harness: PickerHarness | undefined;
  readonly model: string;
  /** ["High", "Fast"]: the effort and a speed other than the standard one it runs at (`levelOn`); empty with neither. */
  readonly levels: readonly string[];
  /** Why the chosen model cannot run as listed, such as `Not in "Models shown"`; null when it shows. */
  readonly note: string | null;
}

/** How a model choice reads, in `harnesses`; with `speeds` false, as triage, which keeps none, it names no speed. */
export function choiceText(value: ModelPreference, harnesses: readonly PickerHarness[], speeds = true): ChoiceText {
  const harness = harnesses.find((one) => one.id === value.harness);
  const list = harness?.list ?? null;
  const models = list?.models ?? [];
  const ref = value.model;
  const model = modelOf(ref, models);
  const name = harness?.mark.label ?? value.harness ?? '';
  const label = ref === undefined ? t('models.choose.label') : (model?.label ?? ('follow' in ref ? t('models.newest.label', { family: capital(ref.follow) }) : modelName(ref.id)));
  const effort = ref === undefined ? null : levelOn('effort', value.effort, model, list);
  const speed = ref === undefined || !speeds ? null : levelOn('speed', value.speed, model, list);
  const levels = [effort === null ? null : effortLabel(effort), speed === null || speed === STANDARD_SPEED ? null : speedLabel(speed, model)].filter((one) => one !== null);
  const note =
    harness?.unavailable !== undefined
      ? harness.unavailable
      : list === null
        ? null
        : ref === undefined
          ? t('models.noneChosen.note')
          : model === undefined
            ? t('models.notListed.note', { harness: name })
            : model.shown || ('id' in ref && models.some((one) => one.id === ref.id && one.alias === true))
              ? null
              : t('models.notShown.note');

  return { harness, model: label, levels, note };
}
