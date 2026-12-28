import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatKeyCombo, keyComboOf } from '@volant/shared/settings/keyCombo';
import { isTileColor, tileLetter } from '@volant/shared/list/workLook';
import { t } from '../language/pageTexts.js';
import { ColorSwatches } from '../list/workIcon.js';
import type { Field, FieldView } from './fields.js';
import { HelpTip } from './helpTip.js';
import type { NewNameView } from './settingsPage.js';
import type { Handlers, View } from './settingsView.js';
import { showWorking } from '../shell/working.js';
import { promptAutocorrect } from '../shell/autocorrect.js';

export const inputId = (path: string): string => `settings-field-${path.replace(/[^A-Za-z0-9_-]/g, '_')}`;

/**
 * A setting's caption, the same on every row: its label, its Required mark, and its help, if any, behind an info icon beside them, at
 * `${id}-help`. The label is for the control `labelFor` names; without it the label is text at `${id}-label`, which a switch names with
 * `aria-labelledby`. `inline` draws it in phrasing content, as inside a switch row's label.
 */
export function Caption({ id, label, help, labelFor, required = false, inline = false }: { id: string; label: string; help: ComponentChildren; labelFor?: string; required?: boolean; inline?: boolean }) {
  const mark = required ? <span class="settings-required">{t('settings.required.label')}</span> : null;
  const name =
    labelFor === undefined ? (
      <span class={inline ? 'settings-switch-label' : 'settings-label'} id={`${id}-label`}>
        {label}
        {mark}
      </span>
    ) : (
      <label for={labelFor}>
        {label}
        {mark}
      </label>
    );
  const Tag = inline ? 'span' : 'div';

  return (
    <Tag class="settings-caption">
      <span class="settings-label-line">
        {name}
        {help === '' || help === null || help === undefined ? null : (
          <HelpTip id={`${id}-help`} label={label}>
            {help}
          </HelpTip>
        )}
      </span>
    </Tag>
  );
}

/**
 * A row of a value that is not typed in: its label and help, the value (monospace for a key, an ID or a path, in the warning color where it
 * asks for action), then the actions on it, such as Rename… or Copy, and its errors under both.
 */
export function ValueRow({ id, label, help, value, mono = false, warning = false, errors = [], children }: { id: string; label: string; help: ComponentChildren; value: ComponentChildren; mono?: boolean; warning?: boolean; errors?: readonly string[]; children?: ComponentChildren }) {
  return (
    <div class="settings-row value-row" data-key={id}>
      <Caption id={id} label={label} help={help} />
      <div class="settings-input settings-value">
        {value === null ? null : <span class={`settings-value-text${mono ? ' mono' : ''}${warning ? ' warning' : ''}`}>{value}</span>}
        {children}
      </div>
      {errors.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={errors} />
        </div>
      )}
    </div>
  );
}

export function Errors({ errors }: { errors: readonly string[] }) {
  return (
    <>
      {errors.map((error) => (
        <span class="settings-field-error" role="alert">
          {error}
        </span>
      ))}
    </>
  );
}

/** A setting's row: its label and help on the left, its control on the right, and its errors under both. */
export function FieldRow({ field: shown, view, on }: { field: FieldView; view: View; on: Handlers }) {
  const { field } = shown;
  const id = inputId(field.path);
  // Required shows only where the operator must act: while the field is empty or has an error.
  const required = field.required === true && (shown.text === '' || shown.errors.length > 0);

  if (field.kind === 'boolean') {
    return (
      <div class="settings-row boolean" data-path={field.path}>
        <SwitchRow id={id} label={field.label} required={required} help={field.help} checked={shown.checked} disabled={field.disabled === true} onChange={(checked) => on.edit(field, '', checked)} />
        {shown.errors.length === 0 ? null : (
          <div class="settings-row-errors">
            <Errors errors={shown.errors} />
          </div>
        )}
      </div>
    );
  }

  if (field.kind === 'secret') {
    return <SecretRow field={field} id={id} errors={shown.errors} on={on} />;
  }

  // The swatches are a radio group its caption names, with no one control for a label.
  return (
    <div class={`settings-row ${field.kind}`} data-path={field.path}>
      <Caption id={id} label={field.label} help={field.help} {...(field.kind === 'color' ? {} : { labelFor: id })} required={required} />
      <div class="settings-input">
        <Input shown={shown} id={id} typed={view.typing.get(field.path)} on={on} />
      </div>
      {shown.errors.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={shown.errors} />
        </div>
      )}
    </div>
  );
}

/** A plugin's secret: typed and saved here at once, apart from the page's Save, and never shown again, so one that is set offers Replace and Remove. */
function SecretRow({ field, id, errors, on }: { field: Field; id: string; errors: readonly string[]; on: Handlers }) {
  const [text, setText] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = failed === null ? errors : [...errors, failed];
  const held = field.isSet === true && !replacing;
  // The control pressed goes as the row turns from one form into the other, so the first control of the new one takes the focus, which Esc and
  // Tab need in Settings.
  const first = useRef<HTMLElement | null>(null);
  const drawn = useRef(held);
  /** The control leaving is let go after the one coming is given, so only the latter counts. */
  const keep = (one: HTMLElement | null): void => {
    if (one !== null) first.current = one;
  };

  useLayoutEffect(() => {
    if (drawn.current !== held) first.current?.focus();
    drawn.current = held;
  }, [held]);

  const turn = (replace: boolean): void => {
    setText('');
    setFailed(null);
    setReplacing(replace);
  };

  const send = async (value: string | null): Promise<void> => {
    setBusy(true);
    const why = await on.secret(field, value);

    setBusy(false);
    if (why === null) turn(false);
    else setFailed(why);
  };

  if (held) {
    return (
      <ValueRow id={id} label={field.label} help={field.help} value={t('settings.secret.set.status')} errors={shown}>
        <button ref={keep} type="button" class="dialog-button" onClick={() => turn(true)}>
          {t('settings.secret.replace.label')}
        </button>
        <button type="button" class="dialog-button" disabled={busy} onClick={(event) => showWorking(event.currentTarget, () => send(null))}>
          {t('common.remove.label')}
        </button>
      </ValueRow>
    );
  }

  return (
    <div class="settings-row secret" data-path={field.path}>
      <Caption id={id} label={field.label} help={field.help} labelFor={id} />
      <form
        class="settings-input settings-value"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim() !== '' && !busy) showWorking(event.currentTarget.querySelector('.primary'), () => send(text));
        }}
      >
        <input ref={keep} type="password" id={id} class="settings-text" autocomplete="off" aria-describedby={field.help === '' ? undefined : `${id}-help`} placeholder={hintOf(field)} value={text} onInput={(event) => setText((event.currentTarget as HTMLInputElement).value)} />
        <button type="submit" class="dialog-button primary" disabled={busy || text.trim() === ''}>
          {t('common.save.label')}
        </button>
        {replacing ? (
          <button type="button" class="dialog-button" disabled={busy} onClick={() => turn(false)}>
            {t('common.cancel.label')}
          </button>
        ) : null}
      </form>
      {shown.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={shown} />
        </div>
      )}
    </div>
  );
}

/**
 * An on/off setting: the whole row, its label and switch, is one target, highlighted as one on hover, press and focus (operator decision
 * 2026-11-27), with no area that takes presses beyond the box it shows. A press anywhere on it but the help's icon and popover flips the switch;
 * the row is not a <label>, which may not hold the icon's button too.
 */
export function SwitchRow({ id, label, required, help, checked, disabled, onChange }: { id: string; label: string; required: boolean; help: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <div
      class="settings-switch-row"
      onClick={(event) => {
        const target = event.target as Element;

        if (target !== input.current && target.closest('.settings-help-tip') === null) {
          input.current?.click();
        }
      }}
    >
      <Caption id={id} label={label} help={help} required={required} inline />
      <span class="settings-switch">
        <input ref={input} type="checkbox" role="switch" id={id} checked={checked} disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={help === '' ? undefined : `${id}-help`} onChange={(event) => onChange((event.currentTarget as HTMLInputElement).checked)} />
        <span class="settings-switch-track" aria-hidden="true"></span>
      </span>
    </div>
  );
}

function Input({ shown, id, typed, on }: { shown: FieldView; id: string; typed: string | undefined; on: Handlers }) {
  const { field } = shown;
  const described = field.help === '' ? undefined : `${id}-help`;

  if (field.kind === 'select') {
    const options = field.options ?? [];
    const chosen = typed ?? shown.selected;

    return (
      <select id={id} class="dialog-select settings-select" aria-describedby={described} onChange={(event) => on.edit(field, (event.currentTarget as HTMLSelectElement).value)}>
        {options.some((option) => option.value === chosen) ? null : <option value={chosen} selected hidden></option>}
        {options.map((option) => (
          <option value={option.value} title={option.title} selected={option.value === chosen}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  const value = typed ?? shown.text;

  if (field.kind === 'list' || field.kind === 'prompt') {
    // A multiline box grows with its text up to 20 lines for a prompt and 8 for a list, then scrolls.
    const rows = Math.max(field.kind === 'prompt' ? 4 : 2, Math.min(field.kind === 'prompt' ? 20 : 8, value.split('\n').length + 1));

    return <textarea id={id} class={`settings-text ${field.kind}`} aria-describedby={described} rows={rows} autocorrect={promptAutocorrect()} placeholder={hintOf(field)} value={value} onInput={(event) => on.edit(field, (event.currentTarget as HTMLTextAreaElement).value)}></textarea>;
  }

  if (field.kind === 'key') {
    return <KeyInput field={field} id={id} described={described} value={value} on={on} />;
  }

  if (field.kind === 'color') {
    return <ColorSwatches chosen={value} choose={(color) => on.edit(field, color ?? '')} labeledBy={`${id}-label`} {...(field.placeholder !== undefined && isTileColor(field.placeholder) ? { auto: field.placeholder } : {})} />;
  }

  if (field.kind === 'letter') {
    // The box shows what the tile keeps as it is typed, as the work item's Letter does, but not while an input method composes.
    const typed = (box: HTMLInputElement): void => {
      box.value = tileLetter(box.value);
      on.edit(field, box.value);
    };

    return (
      <input
        type="text"
        id={id}
        class="settings-text letter"
        aria-describedby={described}
        autocomplete="off"
        autocapitalize="characters"
        placeholder={hintOf(field)}
        value={value}
        spellcheck={false}
        onInput={(event) => {
          if (!(event as InputEvent).isComposing) typed(event.currentTarget);
        }}
        onCompositionEnd={(event) => typed(event.currentTarget)}
      />
    );
  }

  const numeric = field.kind === 'integer';
  const box = (
    <input
      type="text"
      id={id}
      class={`settings-text${numeric ? ' numeric' : ''}`}
      aria-describedby={described}
      inputMode={numeric ? 'numeric' : undefined}
      placeholder={hintOf(field)}
      required={field.required === true}
      value={value}
      spellcheck={false}
      onInput={(event) => on.edit(field, (event.currentTarget as HTMLInputElement).value)}
    />
  );

  // A unit follows its number, out of the label.
  return field.unit === undefined ? (
    box
  ) : (
    <span class="settings-with-unit">
      {box}
      <span class="settings-unit" aria-hidden="true">
        {field.unit}
      </span>
    </span>
  );
}

/**
 * A key combination's field: it shows the combination and takes the next one pressed in it. Tab, Shift+Tab and Esc keep their use, moving focus
 * and closing Settings; Backspace or Delete alone empties it, so the default applies.
 */
function KeyInput({ field, id, described, value, on }: { field: Field; id: string; described: string | undefined; value: string; on: Handlers }) {
  return (
    <input
      type="text"
      id={id}
      class="settings-text settings-key"
      aria-describedby={described}
      placeholder={field.placeholder === undefined ? t('settings.pressKeys.placeholder') : t('settings.pressKeysOrDefault.placeholder', { key: field.placeholder })}
      value={value}
      readOnly
      spellcheck={false}
      onKeyDown={(event) => {
        const bare = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
        const tab = event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey;

        if (tab || (bare && event.key === 'Escape') || event.isComposing || event.keyCode === 229) {
          return;
        }

        event.preventDefault();

        if (bare && (event.key === 'Backspace' || event.key === 'Delete')) {
          on.edit(field, '');
          return;
        }

        const combo = keyComboOf(event);

        if (combo !== null && !event.repeat) {
          on.edit(field, formatKeyCombo(combo));
        }
      }}
    />
  );
}

/** What an empty field shows: its hint, such as an example or where its value comes from, else its default, a number's as the number alone. */
function hintOf(field: Field): string | undefined {
  return field.hint ?? (field.placeholder === undefined ? undefined : field.kind === 'integer' || field.kind === 'letter' ? field.placeholder : t('settings.default.placeholder', { value: field.placeholder }));
}

const kindField = (): Field => ({ path: 'new-kind', label: t('settings.newSource.kind.label'), kind: 'select', help: t('settings.newSource.kind.help') });

/** A New page's name, with a source's kind or a playbook's namespace, and the name's error. */
export function NameFields({ names, on }: { names: NewNameView; on: Handlers }) {
  const nameField: Field = { path: 'new-name', label: names.label, kind: 'text', help: names.help };
  const name = (
    <div class="settings-input">
      <span class="settings-name">
        {names.namespace === undefined ? null : (
          <>
            <input type="text" id="settings-new-namespace" class="settings-text settings-namespace" aria-label={t('settings.newPlaybook.namespace.label')} placeholder={t('settings.newPlaybook.namespace.placeholder')} list="settings-namespaces" value={names.namespace} spellcheck={false} onInput={(event) => on.editName('namespace', (event.currentTarget as HTMLInputElement).value)} />
            <datalist id="settings-namespaces">
              {(names.namespaces ?? []).map((one) => (
                <option value={one}></option>
              ))}
            </datalist>
            <span>:</span>
          </>
        )}
        <input type="text" id="settings-new-name" class="settings-text" aria-describedby="settings-new-name-help" placeholder={names.placeholder} value={names.name} spellcheck={false} onInput={(event) => on.editName('name', (event.currentTarget as HTMLInputElement).value)} />
      </span>
      <Errors errors={names.error === null ? [] : [names.error]} />
    </div>
  );

  return (
    <section class="settings-section">
      <div class="settings-card">
      {names.kinds === undefined ? null : (
        <div class="settings-row select" data-path="new-kind">
          <Caption id="settings-new-kind" label={t('settings.newSource.kind.label')} help={kindField().help} labelFor="settings-new-kind" />
          <div class="settings-input">
            <select id="settings-new-kind" class="dialog-select settings-select" aria-describedby="settings-new-kind-help" onChange={(event) => on.editName('kind', (event.currentTarget as HTMLSelectElement).value)}>
              {names.kinds.map((kind) => (
                <option value={kind.value} selected={kind.value === names.kind}>
                  {kind.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div class="settings-row text" data-path="new-name">
        <Caption id="settings-new-name" label={names.label} help={nameField.help} labelFor="settings-new-name" />
        {name}
      </div>
      </div>
    </section>
  );
}
