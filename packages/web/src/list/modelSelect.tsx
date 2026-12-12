// The Model list of the New session form and of New session in this work item…'s draft: Default, the harness's choices and Other…, which
// shows a text box for the model's name.
import type { ModelOption, HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { OTHER_MODEL } from './newSession.js';
import type { ModelRef, ShownModel } from '@volant/shared/models';
import { refOf } from '../models/pickerRows.js';

/** What a Model list shows: the harness chosen, the harnesses installed, each one's configured model and choices, and the model chosen. */
export interface ModelShown {
  readonly harness: string;
  readonly installed: ReadonlyArray<Readonly<HarnessDescriptor>> | null;
  /** Each harness's configured model, which Default names. */
  readonly models: Readonly<Record<string, string>>;
  readonly choices: Readonly<Record<string, ReadonlyArray<Readonly<ModelOption>>>>;
  /** '' for Default, `OTHER_MODEL` for Other…, else a choice's id. */
  readonly model: string;
  readonly otherModel: string;
  /** Each harness's model list with Models shown applied, where the server sent one. */
  readonly lists?: Readonly<Record<string, { readonly models: readonly ShownModel[] }>>;
}

/**
 * What a Model list sends for `model`: the ID, and, for a choice from the list that is its family's newest, `modelRef` following the family, so
 * the session runs whatever is newest then; a server of an earlier build reads the ID alone.
 */
export function sentModel(model: string | null, chosen: string, list: readonly ShownModel[] | undefined): { model: string | null; modelRef?: ModelRef } {
  const listed = chosen === OTHER_MODEL || model === null ? undefined : list?.find((one) => one.id === model);
  // A family's alias, which the earlier build's list offers, follows its family.
  if (listed?.alias === true && listed.family !== undefined) return { model, modelRef: { follow: listed.family } };

  const entry = listed;
  const ref = entry === undefined || list === undefined ? undefined : refOf(entry, list);

  return ref !== undefined && ref !== 'default' && 'follow' in ref ? { model, modelRef: ref } : { model };
}

/** Default's label: the configured model, else the harness's own default, named once the server listed the harnesses. */
function defaultLabel(shown: ModelShown): string {
  const configured = shown.models[shown.harness] ?? '';
  const name = shown.installed?.find((one) => one.id === shown.harness)?.label;

  return configured !== '' ? `Default (${configured})` : name === undefined ? 'Default' : `Default (${name}'s default)`;
}

/** The Model list and, under Other…, the model name's box; `disabled` while what they choose for is sent. */
export function ModelSelect({ shown, disabled = false, setModel, setOtherModel }: { shown: ModelShown; disabled?: boolean; setModel(model: string): void; setOtherModel(name: string): void }) {
  const items = [{ value: '', label: defaultLabel(shown) }, ...(shown.choices[shown.harness] ?? []).map((one) => ({ value: one.id, label: one.label })), { value: OTHER_MODEL, label: 'Other…' }];

  return (
    <>
      <select class="dialog-select" data-field="model" aria-label="Model" disabled={disabled} onChange={(event) => setModel(event.currentTarget.value)}>
        {items.map((item) => (
          <option value={item.value} selected={item.value === shown.model}>
            {item.label}
          </option>
        ))}
      </select>
      {shown.model === OTHER_MODEL ? (
        <input class="dialog-select" data-field="otherModel" value={shown.otherModel} placeholder="Model name" maxLength={200} autocomplete="off" spellcheck={false} aria-label="Model name" disabled={disabled} onInput={(event) => setOtherModel(event.currentTarget.value)} />
      ) : null}
    </>
  );
}
