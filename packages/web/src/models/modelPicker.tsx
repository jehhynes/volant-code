// The Harness and model selector: a field, or a bar's chip, that opens a list headed by a segment per harness, then that harness's shown models,
// the one the field runs checked and its default marked, then a one-line row each for Effort, Speed and Runs as where they apply, its value in
// parentheses and its control at the right. A pick the host must ask about first shows its question at the list's foot. On a phone it opens as
// a sheet. Each host passes the harnesses and lists it has; the selector never fetches. Every other model lives in Settings › Harnesses and
// models, whose Models switches add it to the list.
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ModelPreference, ModelRef, ShownModel } from '@volant/shared/models';
import type { SessionMode } from '@volant/shared/sessionMode';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import { choiceText, effortLabel, modelOf, pickerGroups, picked, speedLabel } from './pickerRows.js';
import type { PickerHarness } from './pickerRows.js';
import { showMessage } from '../shell/showMessage.js';

/** What a field that sets nothing runs with, and how the closed field names that: "From the default", "Codex's default". */
export interface Inherited {
  readonly label: string;
  readonly choice: ModelPreference;
}

/** Runs as, for a harness whose modes switch: the mode, the one it runs in unless chosen, why it cannot switch now (null when it can), and a pick. */
export interface RunsAs {
  readonly mode: SessionMode;
  readonly default: SessionMode;
  readonly refusal: string | null;
  set(mode: SessionMode): void;
}

/** A pick the host may ask about before it applies: a model choice, or Runs as. */
export type Picking = { readonly choice: ModelPreference } | { readonly mode: SessionMode };

/** What the list asks before a pick applies: one sentence, and its go button's label. */
export interface Confirmation {
  readonly text: string;
  readonly go: string;
}

export interface ModelPickerProps {
  readonly harnesses: readonly PickerHarness[];
  /** The fields chosen here; each absent one inherits. */
  readonly value: ModelPreference;
  /** What the absent fields give; null where nothing is inherited. */
  readonly inherited: Inherited | null;
  /** What the absent fields give in a harness other than the inherited one, by harness: its own default model, effort and speed. */
  readonly defaults?: Readonly<Record<string, ModelPreference>>;
  /** One harness only, as a harness's card: no harness segments. */
  readonly scope?: string;
  readonly variant?: 'field' | 'chip';
  /** Whether the host keeps a speed; without one, as triage, the list offers no Speed. */
  readonly speeds?: boolean;
  readonly disabled?: boolean;
  /** The field's id, for its label. */
  readonly id?: string;
  /** The closed field's text before the value, as a running session's model before a switch that waits ("Opus 5.5"), drawn with an arrow. */
  readonly before?: string | undefined;
  /** The open list's first line, as a switch that waits or a refusal, with its actions. */
  readonly note?: ComponentChildren;
  /** Why nothing can be chosen, as an earlier session: the field is a plain label with this as its tooltip, and opens no list. */
  readonly readOnly?: string | undefined;
  /** A problem the closed field marks, with its text as the mark's title, such as a refused switch. */
  readonly warning?: string | undefined;
  /** Runs as: Structured | Terminal, for a harness whose modes switch. */
  readonly runsAs?: RunsAs | undefined;
  /** What to ask before `pick` applies, as a choice that stops a session; null applies it at once. */
  confirm?(pick: Picking): Confirmation | null;
  /** Hears the harness whose models the list shows, once the operator opens its segment. */
  onTab?(harness: string): void;
  onChange(next: ModelPreference): void;
}

/** Segments, rows, the levels' controls, links and buttons, which Up and Down move between. */
const ROWS = '.mp-tabs button, .mp-row[tabindex], .mp-level [tabindex="0"], .mp-link, .mp-confirm button';

/**
 * The choice the field runs with: the value's fields over the inherited ones, which hold only within the harness they were inherited for; in
 * another harness, over that harness's own `defaults`.
 */
export function effective(value: ModelPreference, inherited: Inherited | null, scope: string | undefined, defaults: Readonly<Record<string, ModelPreference>> = {}): ModelPreference {
  const harness = scope ?? value.harness ?? inherited?.choice.harness;
  const base = baseOf(harness, inherited, scope, defaults);
  const pick = <K extends 'model' | 'effort' | 'speed'>(key: K): ModelPreference[K] | undefined => value[key] ?? base[key];

  return Object.fromEntries(Object.entries({ harness, model: pick('model'), effort: pick('effort'), speed: pick('speed') }).filter(([, one]) => one !== undefined)) as ModelPreference;
}

/** What `harness` runs with while the value sets nothing in it: the inherited choice in its own harness, else that harness's own default. */
function baseOf(harness: string | undefined, inherited: Inherited | null, scope: string | undefined, defaults: Readonly<Record<string, ModelPreference>>): ModelPreference {
  const own = inherited?.choice ?? {};

  return harness === undefined || harness === (scope ?? own.harness) ? own : (defaults[harness] ?? {});
}

const isEmpty = (value: ModelPreference): boolean => value.harness === undefined && value.model === undefined && value.effort === undefined && value.speed === undefined;

/** The closed field: the harness's mark, the model, its effort and speed, and in a form the harness's name. */
function Closed({ props, open }: { props: ModelPickerProps; open: boolean }) {
  const { value, inherited, harnesses, scope, variant = 'field' } = props;
  const shown = effective(value, inherited, scope, props.defaults);
  const text = choiceText(shown, harnesses);
  // An inherited harness default already reads as its label, as "Codex's default"; one whose harness is not known yet, as a playbook another
  // environment chooses, reads as its label alone.
  const unknown = isEmpty(value) && inherited !== null && shown.harness === undefined;
  // A model it inherits keeps the label that says so, a level set beside it too: "Codex's default: A · Turbo".
  const follows = inherited !== null && value.model === undefined && shown.harness === (scope ?? inherited.choice.harness);
  const from = !unknown && follows && inherited.label !== text.model ? `${inherited!.label}: ` : '';
  const warning = props.warning ?? text.note;

  return (
    <>
      <HarnessMark harness={shown.harness} mark={text.harness?.mark} class="harness mp-mark" />
      <span class={`mp-closed-text${from === '' ? '' : ' inherited'}`}>
        {props.before === undefined ? null : <span class="mp-before">{props.before} → </span>}
        {from === '' ? null : <span class="mp-from">{from}</span>}
        {unknown ? inherited!.label : text.model}
        {text.levels === '' ? null : <span class="mp-levels"> · {text.levels}</span>}
        {variant === 'field' && scope === undefined && text.harness !== undefined ? <span class="mp-in"> in {text.harness.mark.label}</span> : null}
      </span>
      {warning === null ? null : <span class="codicon codicon-warning mp-warn" title={warning} aria-label={warning}></span>}
      {/* The composer's chip is plain text, as a chat app's model name is: no chevron; nor has a label that opens nothing. */}
      {variant === 'chip' || props.readOnly !== undefined ? null : <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>}
    </>
  );
}

/** The selector: its field and, open, its list; a plain label while nothing can be chosen. */
export function ModelPicker(props: ModelPickerProps) {
  const { variant = 'field', disabled = false } = props;
  const [sheet, setSheet] = useState(false);
  // While a pick's question waits, the sheet shows no Done beside it: the question's Cancel and go button are its two ways out.
  const [asking, setAsking] = useState(false);
  // However the sheet closes, a question it held goes with it.
  const shut = (): void => {
    setAsking(false);
    setSheet(false);
  };
  const label = 'Harness and model';
  const buttonClass = variant === 'chip' ? 'bar-dropdown mp-field mp-chip-field' : 'dialog-select mp-field';

  if (props.readOnly !== undefined) {
    return (
      <span id={props.id} class={`${buttonClass} mp-label`} title={props.readOnly} data-action="model-picker">
        <Closed props={props} open={false} />
      </span>
    );
  }

  if (isPhone()) {
    return (
      <>
        <button type="button" id={props.id} class={buttonClass} aria-label={label} aria-haspopup="dialog" aria-expanded={sheet} disabled={disabled} data-action="model-picker" onClick={() => setSheet(true)}>
          <Closed props={props} open={sheet} />
        </button>
        {sheet ? (
          <ModalFrame title={label} titleId="mp-sheet-title" dismiss={shut} escape={shut} wide="mp-sheet" close buttons={asking ? undefined : <button type="button" class="dialog-button primary" onClick={shut}>Done</button>}>
            <PickerBody props={props} close={shut} asking={setAsking} />
          </ModalFrame>
        ) : null}
      </>
    );
  }

  return (
    <Menu
      as="span"
      class={`menu-anchor mp-anchor mp-as-${variant}`}
      rows={ROWS}
      button={(open, toggle) => (
        <button type="button" id={props.id} class={`${buttonClass}${open ? ' open' : ''}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} data-action="model-picker" onClick={(event) => toggle(event)}>
          <Closed props={props} open={open} />
        </button>
      )}
    >
      {(close) => (
        // The composer's chip opens its list above it, right edges lined up, so the list stays over the conversation (`opens-up`).
        <div class={`menu glass mp-menu${variant === 'chip' ? ' opens-up' : ''}`} role="menu" aria-label={label}>
          <PickerBody props={props} close={() => close(true)} />
        </div>
      )}
    </Menu>
  );
}

/** A row under the models: Effort, Speed or Runs as, its value, its choices, and why it cannot change now (null when it can). */
interface Level {
  readonly key: 'effort' | 'speed' | 'mode';
  readonly label: string;
  readonly value: string;
  readonly refusal: string | null;
  readonly choices: readonly { readonly value: string; readonly text: string }[];
  readonly chosen: string;
  pick(value: string): void;
}

/**
 * A level's one-line row: its label with its value in parentheses, then its control at the right. Two choices where the first is the standard,
 * as Speed's Standard | Fast, are a switch; otherwise a dot per choice, the chosen one filled, which Left and Right step through.
 */
function LevelRow({ level }: { level: Level }) {
  const at = level.choices.findIndex((one) => one.value === level.chosen);
  const disabled = level.refusal !== null;
  // Why it cannot change, under the row once pressed: a phone shows no tooltip.
  const [said, setSaid] = useState(false);
  const press = (value: string): void => {
    if (disabled) setSaid(true);
    else if (value !== level.chosen) level.pick(value);
  };
  const toggle = level.key === 'speed' && level.choices.length === 2;
  // Left and Right step; every other key, Tab and Esc among them, goes on to the menu.
  const step = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;

    const to = level.choices[at + (event.key === 'ArrowRight' ? 1 : -1)];

    if (to === undefined) return;
    event.preventDefault();
    press(to.value);
  };

  return (
    <>
    <div class="mp-level" data-level={level.key} title={level.refusal ?? undefined}>
      <span class="mp-level-label">
        {level.label} <span class="mp-level-value">({level.value})</span>
      </span>
      {toggle ? (
        <button
          type="button"
          class="mp-switch"
          role="switch"
          aria-checked={at === 1}
          aria-label={`${level.label}: ${level.choices[1]!.text}`}
          tabIndex={0}
          aria-disabled={disabled ? 'true' : undefined}
          onClick={() => press(level.choices[at === 1 ? 0 : 1]!.value)}
        ></button>
      ) : (
        <span class="mp-dots" role="radiogroup" aria-label={level.label} tabIndex={0} aria-disabled={disabled ? 'true' : undefined} onKeyDown={step}>
          {level.choices.map((one) => (
            <button type="button" role="radio" class={one.value === level.chosen ? 'on' : ''} aria-checked={one.value === level.chosen} aria-label={one.text} title={one.text} tabIndex={-1} data-value={one.value} onClick={() => press(one.value)}></button>
          ))}
        </span>
      )}
    </div>
    {said && level.refusal !== null ? <p class="mp-note mp-why">{level.refusal}</p> : null}
    </>
  );
}

/** The list: the harness segments, the harness's shown models, the Effort, Speed and Runs as rows, and the question a pick asks. */
function PickerBody({ props, close, asking }: { props: ModelPickerProps; close: () => void; asking?: (on: boolean) => void }) {
  const { harnesses, value, inherited, scope, runsAs, defaults = {} } = props;
  const [pending, setAsked] = useState<{ pick: Picking; asks: Confirmation } | null>(null);
  const setPending = (next: { pick: Picking; asks: Confirmation } | null): void => {
    setAsked(next);
    asking?.(next !== null);
  };
  // The question a pick asks, and a refusal the host shows at the top, are brought into view, so neither waits out of sight.
  const question = useRef<HTMLDivElement>(null);
  const lead = useRef<HTMLDivElement>(null);
  // Why a harness that cannot be chosen cannot, once its segment is pressed, under the segments: a phone shows no tooltip.
  const [why, setWhy] = useState<string | null>(null);

  useLayoutEffect(() => showMessage(question.current), [pending]);
  useLayoutEffect(() => showMessage(lead.current), [props.warning]);
  // The question is asked again on each draw, so its words always say what its go button sends now, as once a turn has started.
  const asks = pending === null ? null : (props.confirm?.(pending.pick) ?? pending.asks);
  // The choice the list shows: a pick waiting on its question, else the field's.
  const current = pending !== null && 'choice' in pending.pick ? pending.pick.choice : value;
  const mode = pending !== null && 'mode' in pending.pick ? pending.pick.mode : runsAs?.mode;
  const shown = effective(current, inherited, scope, defaults);
  const running = effective(value, inherited, scope, defaults);
  const segments = scope === undefined ? harnesses : harnesses.filter((one) => one.id === scope);
  // The harness the choice runs in, else the first that can be chosen, as when the value names one this list does not offer.
  const [tab, setTab] = useState(segments.find((one) => one.id === shown.harness)?.id ?? segments.find((one) => one.unavailable === undefined)?.id ?? '');
  const harness = segments.find((one) => one.id === tab);
  const models = harness?.list?.models ?? [];
  const named = harness?.mark.label ?? tab;
  const inheritedHarness = scope ?? inherited?.choice.harness;
  // What the tab's harness runs with while the value sets nothing in it, and the model that is.
  const base = baseOf(tab, inherited, scope, defaults);
  const fallback = modelOf(base.model, models);
  // The model checked, while the choice shown runs in this tab's harness.
  const here = shown.harness === tab;
  const checked = here ? modelOf(shown.model, models) : undefined;
  const groups = harness === undefined ? [] : pickerGroups(harness);
  // A model the list does not show, as one settings.json names by its ID, stays as a checked row of its own.
  const unlisted = here && current.model !== undefined && (checked === undefined ? current.model !== 'default' : !checked.shown) ? choiceText(shown, harnesses) : null;

  const apply = (pick: Picking, done: boolean): void => {
    if ('mode' in pick) runsAs?.set(pick.mode);
    else props.onChange(pick.choice);
    if (done) close();
  };
  /** Applies a pick, or asks first where the host says so; `done` closes the list once it applies. */
  const choose = (pick: Picking, done: boolean): void => {
    const asks = props.confirm?.(pick) ?? null;

    setPending(asks === null ? null : { pick, asks });
    if (asks === null) apply(pick, done);
  };
  /** A model row's pick: the model the tab's harness runs while nothing is set in it stores nothing, so the default it inherits holds. */
  const pickModel = (model: ShownModel, ref: ModelRef): void => {
    // The model the field runs already: a question waiting is dropped, and nothing changes.
    if (running.harness === tab && modelOf(running.model, models)?.id === model.id) {
      setPending(null);
      close();
      return;
    }

    const next: ModelPreference = { ...picked(running.harness === tab ? value : current, tab, ref, model) };

    if (inherited !== null && model.id === fallback?.id) {
      delete next.model;
      if (tab === inheritedHarness) delete next.harness;
    }

    choose({ choice: next }, true);
  };
  const setLevel = (key: 'effort' | 'speed', level: string, own: string | undefined): void => {
    const next: ModelPreference = { ...current, harness: tab };

    // The default level stores nothing, so the field keeps following it; '' is the model's own, where it names none.
    if (level === own || level === '') delete next[key];
    else next[key] = level;
    if (inherited !== null && tab === inheritedHarness && next.model === undefined) delete next.harness;
    choose({ choice: next }, false);
  };

  // The checked model's levels, each default being what the tab's harness gives while the value sets none.
  const ownEffort = base.effort ?? checked?.defaultEffort;
  const ownSpeed = base.speed ?? checked?.defaultSpeed ?? checked?.speeds[0];
  const effort = shown.effort ?? ownEffort;
  const speed = shown.speed ?? ownSpeed;
  const showsEffort = checked !== undefined && checked.efforts.length > 0;
  const showsSpeed = checked !== undefined && checked.speeds.length > 1 && props.speeds !== false && speed !== undefined;
  // Runs as belongs to the harness the field runs in, never to one a pick waiting on its question names.
  const runsHere = runsAs !== undefined && here && running.harness === tab && mode !== undefined;

  const levels: Level[] = [
    showsEffort
      ? { key: 'effort' as const, label: 'Effort', value: effort === undefined ? 'Default' : effortLabel(effort), refusal: null, choices: [...(ownEffort === undefined ? [{ value: '', text: 'Default' }] : []), ...checked!.efforts.map((one) => ({ value: one, text: effortLabel(one) }))], chosen: effort ?? '', pick: (level: string) => setLevel('effort', level, ownEffort) }
      : null,
    showsSpeed ? { key: 'speed' as const, label: 'Speed', value: speedLabel(speed!, checked), refusal: null, choices: checked!.speeds.map((one) => ({ value: one, text: speedLabel(one, checked) })), chosen: speed!, pick: (level: string) => setLevel('speed', level, ownSpeed) } : null,
    runsHere
      ? { key: 'mode' as const, label: 'Runs as', value: mode === 'structured' ? 'Structured' : 'Terminal', refusal: runsAs.refusal, choices: [{ value: 'structured', text: 'Structured' }, { value: 'terminal', text: 'Terminal' }], chosen: mode, pick: (one: string) => choose({ mode: one as SessionMode }, false) }
      : null,
  ].filter((one) => one !== null);
  return (
    <div class="mp-body">
      {props.note === undefined || props.note === null ? null : <div class="mp-note mp-lead" ref={lead}>{props.note}</div>}
      {segments.length < 2 ? null : (
        <div class="mp-tabs" role="group" aria-label="Harness">
          {segments.map((one) => (
            <button
              type="button"
              class={one.id === tab ? 'on' : ''}
              aria-pressed={one.id === tab}
              data-harness={one.id}
              aria-disabled={one.unavailable === undefined ? undefined : 'true'}
              title={one.unavailable}
              onClick={() => {
                setWhy(one.unavailable ?? null);
                if (one.unavailable !== undefined) return;
                setTab(one.id);
                props.onTab?.(one.id);
              }}
            >
              <HarnessMark harness={one.id} mark={one.mark} class="harness" />
              {one.mark.label}
            </button>
          ))}
        </div>
      )}
      {why === null ? null : (
<p class="mp-note mp-why">{why}</p>
      )}
      {unlisted === null ? null : (
        <div class="mp-row mp-unlisted" role="menuitemradio" aria-checked="true" aria-disabled="true">
          <span class="mp-tick">
            <span class="codicon codicon-check" aria-hidden="true"></span>
          </span>
          <span class="mp-name">{unlisted.model}</span>
          {unlisted.note === null ? null : <span class="mp-sub warn">{unlisted.note}</span>}
        </div>
      )}
      {groups.map((group) => (
        <div class="mp-group" role="group" key={group.provider?.id ?? ''}>
          {group.provider === null ? null : <div class="menu-head mp-head">{group.provider.label}</div>}
          {group.rows.map(({ model, ref }) => {
            const on = checked?.id === model.id && unlisted === null;
            const refused = harness?.refuses?.[model.id];
            const press = (): void => {
              if (refused === undefined) pickModel(model, ref);
            };

            return (
              <div
                class={`mp-row${on ? ' chosen' : ''}`}
                role="menuitemradio"
                aria-checked={on}
                aria-disabled={refused === undefined ? undefined : 'true'}
                title={refused ?? model.label}
                tabIndex={-1}
                data-model={model.id}
                onClick={press}
                onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), press())}
              >
                <span class="mp-tick">{on ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
                <span class="mp-name">{model.label}</span>
                {/* The model the harness runs while nothing is chosen is marked "default", checked or not. */}
                <span class="mp-sub">{[windowOf(model), model.id === fallback?.id ? 'default' : null].filter((one) => one !== null).join(' · ')}</span>
              </div>
            );
          })}
        </div>
      ))}
      {groups.length === 0 && harness !== undefined && harness.unavailable === undefined ? <p class="mp-note">{named} shows no models yet. Settings › Harnesses and models lists them.</p> : null}
      {segments.length === 0 ? <p class="mp-note">No harness can run here.</p> : null}
      {levels.length === 0 ? null : (
        <div class="mp-levels mp-level-rows">
          {levels.map((level) => (
            <LevelRow level={level} />
          ))}
        </div>
      )}
      {pending === null || asks === null ? null : (
        <div class="mp-confirm" role="alertdialog" aria-label={asks.text} ref={question}>
          <p>{asks.text}</p>
          <div class="mp-confirm-buttons">
            <button type="button" class="dialog-button" onClick={() => setPending(null)}>
              Cancel
            </button>
            <button type="button" class="dialog-button primary danger" data-action="mp-go" onClick={() => apply(pending.pick, true)}>
              {asks.go}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A row's context window, as 1M or 200k; null where the list names none. */
function windowOf(model: ShownModel): string | null {
  return model.contextWindow === undefined ? null : model.contextWindow >= 1_000_000 ? `${model.contextWindow / 1_000_000}M` : `${Math.round(model.contextWindow / 1000)}k`;
}
