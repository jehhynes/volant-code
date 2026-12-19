// A Model and harness selector in Settings: a `model` field and its companions (harness, effort, speed) drawn as one row, over the harnesses'
// last status read.
import type { Json } from '@volant/shared/routes/settingsRoutes';
import { modelRefOf, storedModelRef } from '@volant/shared/models';
import type { ModelPreference } from '@volant/shared/models';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import { ModelPicker, sourceNote } from '../models/modelPicker.js';
import type { PickerHarness } from '../models/pickerRows.js';
import { Caption, Errors, FieldRow, inputId } from './fieldRows.js';
import type { FieldView } from './fields.js';
import type { Handlers, View } from './settingsView.js';
import { EFFORT_KEY, SPEED_KEY } from '@volant/domain/harnesses/harness';
import { getAt, harnessName, isObject } from './fields.js';
import { modelsShown, shownSwitches } from '@volant/domain/harnesses/models';
import type { EditorState } from './settingsModel.js';
import { playbookChoice } from './pages/playbooks.js';

/** Where a selector's fields are kept: each a dotted settings path, the harness absent where the selector is scoped to one. */
export interface ChoicePaths {
  readonly harness?: string;
  readonly model: string;
  readonly effort?: string;
  readonly speed?: string;
}


/**
 * Every registered harness as Settings' selectors offer it: settings may name a harness that is not installed here, since they can be copied
 * between computers, so each is offered, with its reason as a warning when it cannot run.
 */
export function settingsHarnesses(state: EditorState): PickerHarness[] {
  const states: readonly HarnessState[] = state.harnessStatus.states ?? [];
  const draft = state.value ?? {};

  return state.config.harnesses.map((id) => {
    const found = states.find((one) => one.id === id);
    // A harness that is not Ready says why, Signed out too, as its card does.
    const reason = found === undefined || found.status === 'ready' || found.status === 'checking' ? null : (found.reason ?? null);
    const own = getAt(draft, `harnesses.${id}`);
    // Models shown as the draft's switches give them, as the card's Models list shows them before Save.
    const models = found?.models === undefined ? null : modelsShown(found.models.models, shownSwitches(isObject(own) ? own : {}), found.ownProvider);

    return {
      id,
      mark: { id, label: found?.mark?.label ?? harnessName(state, id), icon: found?.mark?.icon ?? '', ...(found?.mark?.color === undefined ? {} : { color: found.mark.color }) },
      ...(found === undefined ? {} : { status: found.status }),
      ...(reason === null ? {} : { warning: reason }),
      list: found?.models === undefined || models === null ? null : { ...(found.ownProvider === undefined ? {} : { ownProvider: found.ownProvider }), providers: found.models.providers, models },
    };
  });
}

/** The choice the draft holds at `paths`: each field set there, an empty one left out. */
export function draftChoice(value: Json | undefined, paths: ChoicePaths): ModelPreference {
  const text = (path: string | undefined): string | undefined => {
    const one = path === undefined ? undefined : getAt(value, path);

    return typeof one === 'string' && one.trim() !== '' ? one.trim() : undefined;
  };
  const model = modelRefOf(getAt(value, paths.model));
  const harness = text(paths.harness);
  const effort = text(paths.effort);
  const speed = text(paths.speed);

  return { ...(harness === undefined ? {} : { harness }), ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }), ...(speed === undefined ? {} : { speed }) };
}

/** What a choice writes at `paths`: each field's value, or undefined to remove it. */
export function choiceValues(choice: ModelPreference, paths: ChoicePaths): Record<string, Json | undefined> {
  return {
    ...(paths.harness === undefined ? {} : { [paths.harness]: choice.harness }),
    [paths.model]: choice.model === undefined ? undefined : storedModelRef(choice.model),
    ...(paths.effort === undefined ? {} : { [paths.effort]: choice.effort }),
    ...(paths.speed === undefined ? {} : { [paths.speed]: choice.speed }),
  };
}

export interface ModelRowProps {
  readonly state: EditorState;
  readonly label: string;
  readonly help: string;
  /** The row's key, for its id and the errors it shows. */
  readonly path: string;
  readonly value: ModelPreference;
  /** What the row inherits, for a field that may leave its parts unset; with it, the list's first line says where the value comes from. */
  readonly base?: ModelPreference;
  readonly bases?: Readonly<Record<string, ModelPreference>>;
  readonly scope?: string;
  readonly errors: readonly string[];
  /** A note under the field, such as why its harness cannot run. */
  readonly note?: string | null;
  /** Whether the row keeps a speed; triage keeps none. */
  readonly speeds?: boolean;
  onChange(next: ModelPreference): void;
}

/** A settings row holding a Model and harness selector, its warning when the chosen harness cannot run here, and its errors. */
export function ModelRow({ state, label, help, path, value, base, bases, scope, errors, note, speeds = true, onChange }: ModelRowProps) {
  const id = inputId(path);
  // Triage offers only the harnesses that triage.
  const harnesses = settingsHarnesses(state).filter((one) => path !== 'triage.model' || state.config.noTriage?.includes(one.id) !== true);
  const harness = scope ?? value.harness ?? base?.harness;
  const warning = note ?? harnesses.find((one) => one.id === harness)?.warning ?? null;

  return (
    <div class="settings-row model" data-path={path}>
      <Caption id={id} label={label} help={help} labelFor={id} />
      <div class="settings-input">
        <ModelPicker id={id} harnesses={harnesses} value={value} base={base ?? null} speeds={speeds} extremeEffort={getAt(state.value ?? {}, 'ui.extremeEffort') === true} {...(bases === undefined ? {} : { bases })} {...(scope === undefined ? {} : { scope })} {...(base === undefined ? {} : { note: sourceNote('From Models and harnesses', value, () => onChange({})) })} onChange={onChange} />
        {warning === null ? null : <span class="settings-help settings-harness-warning">{warning}</span>}
      </div>
      {errors.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={[...errors]} />
        </div>
      )}
    </div>
  );
}

/** The harness a settings path is under, `harnesses.<id>.…`, which scopes its selector; undefined elsewhere. */
const scopeOf = (path: string): string | undefined => /^harnesses\.([^.]+)\./.exec(path)?.[1];

/** The harness the draft names in Models and harnesses, else the server's first. */
export const draftDefaultHarness = (state: EditorState): string | undefined => {
  const named = getAt(state.value ?? {}, 'models.default.harness');

  return typeof named === 'string' && named !== '' ? named : state.config.harnesses[0];
};

/**
 * A declared `model` field and its companions as one selector: on a harness's card scoped to it, a choice the field always holds once the server
 * fills it in; elsewhere, as triage's, choosing the harness too, each part left unset taking the harness and its choice in Models and harnesses.
 */
export function SettingsModelField({ state, shown, errors, on }: { state: EditorState; shown: FieldView; errors: readonly string[]; on: Handlers }) {
  const { field } = shown;

  if (state.page === 'new-playbook' || state.page.startsWith('playbook:')) {
    return <PlaybookModelField state={state} shown={shown} errors={errors} on={on} />;
  }

  const paths: ChoicePaths = { model: field.path, ...field.companions };
  const scope = scopeOf(field.path);
  const bases = draftChoices(state);
  const harness = draftDefaultHarness(state);

  return (
    <ModelRow
      state={state}
      label={field.label}
      help={field.help}
      path={field.path}
      value={draftChoice(state.value ?? {}, paths)}
      {...(scope !== undefined ? { scope } : harness === undefined ? {} : { base: bases[harness] ?? { harness }, bases })}
      errors={[...shown.errors, ...errors]}
      speeds={paths.speed !== undefined}
      onChange={(next) => on.setValues(choiceValues(next, paths))}
    />
  );
}

/** Each harness's model, effort and speed in the draft, the keys its card edits. */
export function draftChoices(state: EditorState): Record<string, ModelPreference> {
  return Object.fromEntries(state.config.harnesses.map((id) => [id, { ...draftChoice(state.value ?? {}, ownPaths(state, id)), harness: id }]));
}

/** The keys of a harness's model, effort and speed. */
function ownPaths(state: EditorState, id: string): ChoicePaths {
  return { model: `harnesses.${id}.${state.config.harnessSettings[id]?.launch.model ?? 'model'}`, effort: `harnesses.${id}.${EFFORT_KEY}`, speed: `harnesses.${id}.${SPEED_KEY}` };
}

/** A playbook's Run as: its harness, model, effort and speed, each left unset taking the harness and its choice in Models and harnesses. */
function PlaybookModelField({ state, shown, errors, on }: { state: EditorState; shown: FieldView; errors: readonly string[]; on: Handlers }) {
  const playbook = state.page === 'new-playbook' ? state.newPlaybook.playbook : state.playbookValue(state.page.slice('playbook:'.length));
  const bases = draftChoices(state);
  const harness = draftDefaultHarness(state);

  return (
    <ModelRow
      state={state}
      label={shown.field.label}
      help={shown.field.help}
      path={`playbook.${shown.field.path}`}
      value={playbook === null ? {} : playbookChoice(playbook)}
      {...(harness === undefined ? {} : { base: bases[harness] ?? { harness }, bases })}
      errors={[...shown.errors, ...errors]}
      onChange={(next) => on.editPlaybookChoice(next)}
    />
  );
}

/** A section's rows: a `model` field as its selector, its companions left out but for their errors, which show under it. */
export function FieldRows({ state, fields, view, on }: { state: EditorState; fields: readonly FieldView[]; view: View; on: Handlers }) {
  const companions = new Set(fields.flatMap(({ field }) => Object.values(field.companions ?? {})));

  return (
    <>
      {fields.map((shown) => {
        if (companions.has(shown.field.path)) return null;
        if (shown.field.kind !== 'model') return <FieldRow field={shown} view={view} on={on} />;

        const own = new Set(Object.values(shown.field.companions ?? {}));

        return <SettingsModelField state={state} shown={shown} errors={fields.filter(({ field }) => own.has(field.path)).flatMap((one) => one.errors)} on={on} />;
      })}
    </>
  );
}

/**
 * Models and harnesses' "Default model and harness": `models.default.harness` and that harness's model, effort and speed, the keys its card edits, so
 * the two never disagree; choosing another harness keeps each harness's own.
 */
export function HarnessChoiceRow({ state, shown, on }: { state: EditorState; shown: FieldView; on: Handlers }) {
  const harness = draftDefaultHarness(state);
  const own = (id: string): ChoicePaths => ownPaths(state, id);
  const value: ModelPreference = harness === undefined ? {} : { ...draftChoice(state.value ?? {}, own(harness)), harness };

  return (
    <ModelRow
      state={state}
      label="Default model and harness"
      help="What sessions run with unless a playbook or a start chooses another: the harness, and its model, effort and speed, which its card shows too."
      path={shown.field.path}
      value={value}
      bases={draftChoices(state)}
      errors={shown.errors}
      onChange={(next) => {
        const id = next.harness ?? harness;

        if (id === undefined) return;
        on.setValues({ 'models.default.harness': id, ...choiceValues({ ...next, harness: id }, own(id)) });
      }}
    />
  );
}
