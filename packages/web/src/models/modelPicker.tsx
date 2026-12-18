// The Model and harness selector: a field, or a bar's chip, that opens a list with a rail of harness buttons at its left; beside the rail, the
// shown harness's name, its shown models, the one the field runs checked, and Effort; under both, a bar with Speed at its left and the
// permission mode's button at its right, which opens the modes in a flyout above it. A pick the host must ask about first shows its question at
// the foot of the models, or for a mode in the flyout. On a phone it opens as a sheet. Each host passes the harnesses and lists it has; the
// selector never fetches. It lists exactly the models Settings › Models and harnesses shows; every other model lives there, whose Models
// switches add it to the list.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ModelPreference, ModelRef, ShownModel } from '@volant/shared/models';
import { STANDARD_SPEED } from '@volant/shared/models';
import { HarnessMark } from '../shell/harnessIcons.js';
import { MenuButton } from '../shell/menu.js';
import { useReadDelay } from '../shell/readDelay.js';
import { choiceText, effortLabel, modelOf, pickerGroups, picked, shownChoice, speedLabel } from './pickerRows.js';
import type { PickerHarness } from './pickerRows.js';

/** What the list asks before a pick applies: one sentence, and its go button's label. */
export interface Confirmation {
  readonly text: string;
  readonly go: string;
}

/** A permission mode the flyout offers: null is the inherited mode; `icon` is its codicon; `bypass` marks one that skips every prompt. */
export interface PermissionChoice {
  readonly value: string | null;
  readonly label: string;
  readonly icon: string;
  readonly bypass?: boolean;
}

/** The permission modes the list's bar offers while it shows `harness`, as a start's choice or a running session's mode. */
export interface PermissionSection {
  readonly harness: string;
  readonly choices: readonly PermissionChoice[];
  readonly chosen: string | null;
  /** A mode that skips every prompt, which the closed field and the bar's button mark with a warning shield, naming it in the mark's tooltip; null marks nothing. */
  readonly bypass: string | null;
  /** Why no mode can be picked, as a harness that cannot change it now. */
  readonly blocked?: string;
  /** A line under the flyout's modes, as a change that applies from the next turn. */
  readonly note?: string;
  /** Whether a change is on its way: a spinner on the bar's button and the mode chosen, and no pick until it ends. */
  readonly busy?: boolean;
  /** What to ask in the flyout before `mode` applies, as a change that restarts the session; null applies it at once. */
  confirm?(mode: string): Confirmation | null;
  pick(mode: string | null): void;
}

export interface ModelPickerProps {
  readonly harnesses: readonly PickerHarness[];
  /** The fields chosen here; each absent one inherits. */
  readonly value: ModelPreference;
  /** What the absent fields give, its harness included, as a playbook's Run as over Settings' choice; null where nothing is inherited. */
  readonly base: ModelPreference | null;
  /** What the absent fields give in a harness other than the base's, by harness: its model, effort and speed in Settings. */
  readonly bases?: Readonly<Record<string, ModelPreference>>;
  /** The closed field's text while no model is known here, as a start that another environment's settings decide ("Set by fix-bug in laptop"). */
  readonly unresolved?: string;
  /** What the closed chip shows after {@link READ_DELAY_MS} while its lists load; quiet before that instead of "Choose a model". */
  readonly reading?: string | undefined;
  /** The target identity `reading` belongs to, so a label refinement within one read keeps the same 300 ms timer while another target resets it. */
  readonly readingKey?: unknown;
  /** One harness only, as a harness's card: no harness rail. */
  readonly scope?: string;
  readonly variant?: 'field' | 'chip';
  /** Whether the host keeps a speed; without one, as triage, the list offers no Speed. */
  readonly speeds?: boolean;
  readonly disabled?: boolean;
  /** The field's id, for its label. */
  readonly id?: string;
  /** The open list's first line, as a switch that waits or a refusal, with its actions. */
  readonly note?: ComponentChildren;
  /** The pick on its way, as a running session's switch: the list shows it, a spinner on what it changes, and takes no pick until it ends. */
  readonly switching?: ModelPreference | undefined;
  /** Why nothing can be chosen, as an earlier session: the field is a plain label with this as its tooltip, and opens no list. */
  readonly readOnly?: string | undefined;
  /** Why nothing can be chosen for now, as during a turn: the list opens and shows what runs, this line ends the models in a warning box, and it takes no pick; the rail still shows another harness. */
  readonly frozen?: string | undefined;
  /** A problem the closed field marks, with its text as the mark's title, such as a refused switch. */
  readonly warning?: string | undefined;
  /** What to ask before `next` applies, as a choice that stops a session; null applies it at once. */
  confirm?(next: ModelPreference): Confirmation | null;
  /** The permission modes, in the bar while the list shows their harness. */
  readonly permission?: PermissionSection | undefined;
  /** Hears the harness whose models the list shows, once the operator presses its rail button. */
  onTab?(harness: string): void;
  onChange(next: ModelPreference): void;
}

/** The rail's buttons, rows, Effort's dots, links, questions' buttons and the bar's controls, which Up and Down move between. */
const ROWS = '.mp-rail button, .mp-row[tabindex], .mp-level [tabindex="0"], .mp-link, .mp-confirm button, .mp-foot > .mp-speed button, .mp-mode-button';

/**
 * The choice the field runs with: the value's fields over the base's, which hold only within the base's harness; in another harness, over that
 * harness's `bases`.
 */
export function effective(value: ModelPreference, base: ModelPreference | null, scope: string | undefined, bases: Readonly<Record<string, ModelPreference>> = {}): ModelPreference {
  const harness = scope ?? value.harness ?? base?.harness;
  const under = baseOf(harness, base, scope, bases);
  const pick = <K extends 'model' | 'effort' | 'speed'>(key: K): ModelPreference[K] | undefined => value[key] ?? under[key];

  return Object.fromEntries(Object.entries({ harness, model: pick('model'), effort: pick('effort'), speed: pick('speed') }).filter(([, one]) => one !== undefined)) as ModelPreference;
}

/** What `harness` runs with while the value sets nothing in it: the base in its own harness, else that harness's `bases` entry. */
function baseOf(harness: string | undefined, base: ModelPreference | null, scope: string | undefined, bases: Readonly<Record<string, ModelPreference>>): ModelPreference {
  const own = base ?? {};

  return harness === undefined || harness === (scope ?? own.harness) ? own : (bases[harness] ?? {});
}

/**
 * The open list's first line for a field that inherits: where its value comes from while it sets nothing, such as "From Models and harnesses",
 * else "Your choice" with Reset, which returns it to inheriting.
 */
export function sourceNote(source: string, value: ModelPreference, reset: () => void, action = 'model-reset'): ComponentChildren {
  return Object.keys(value).every((field) => field === 'permission') ? (
    <span>{source}</span>
  ) : (
    <>
      <span>Your choice</span>
      <button type="button" class="mp-link" data-action={action} onClick={reset}>
        Reset
      </button>
    </>
  );
}

/** The warning shield of a permission mode that skips every prompt: a shield with an exclamation mark. */
function BypassShield() {
  return (
    <svg class="mp-shield" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.5 2.5 3.5v4c0 3.3 2.3 5.9 5.5 7 3.2-1.1 5.5-3.7 5.5-7v-4z" />
      <path d="M8 5v3.6M8 10.8v.2" />
    </svg>
  );
}

/** The closed field: the harness's mark, the model, the effort and speed it runs at, and in a form the harness's name. */
function Closed({ props }: { props: ModelPickerProps }) {
  const { value, base, harnesses, scope, variant = 'field' } = props;
  const showReading = useReadDelay(props.reading !== undefined, props.readingKey ?? null);
  const shown = effective(value, base, scope, props.bases);
  const text = choiceText(shown, harnesses, props.speeds !== false);
  const unresolved = shown.model === undefined ? props.unresolved : undefined;
  const warning = props.warning ?? (unresolved === undefined && props.reading === undefined ? text.note : null);

  if (props.reading !== undefined) {
    if (showReading) {
      return (
        <span class="mp-reading" role="status">
          <span class="codicon codicon-loading codicon-modifier-spin mp-spin" aria-hidden="true"></span>
          <span class="mp-closed-text">{props.reading}</span>
        </span>
      );
    }

    if (shown.model === undefined && unresolved === undefined) return null;
  }

  return (
    <>
      <HarnessMark harness={shown.harness} mark={text.harness?.mark} class="harness mp-mark" />
      <span class="mp-closed-text">
        {unresolved ?? text.model}
        {unresolved !== undefined || text.levels === '' ? null : <span class="mp-levels"> · {text.levels}</span>}
        {variant === 'field' && scope === undefined && text.harness !== undefined ? <span class="mp-in"> in {text.harness.mark.label}</span> : null}
      </span>
      {props.permission?.bypass == null || props.permission.harness !== shown.harness ? null : (
        <span class="mp-bypass" data-tip={`Permission mode: ${props.permission.bypass}`} role="img" aria-label={`Permission mode: ${props.permission.bypass}`}>
          <BypassShield />
        </span>
      )}
      {warning === null ? null : <span class="codicon codicon-warning mp-warn" data-tip={warning} aria-label={warning}></span>}
    </>
  );
}

/** The selector: its field and, open, its list; a plain label while nothing can be chosen. */
export function ModelPicker(props: ModelPickerProps) {
  const { variant = 'field', disabled = false } = props;
  // While a pick's question waits, the sheet shows no Done beside it: the question's Cancel and go button are its two ways out.
  const [asking, setAsking] = useState(false);
  const label = 'Model and harness';
  const buttonClass = variant === 'chip' ? 'bar-dropdown mp-field mp-chip-field' : 'dialog-select mp-field';

  if (props.readOnly !== undefined) {
    return (
      <span id={props.id} class={`${buttonClass} mp-label`} data-tip={props.readOnly} data-action="model-picker">
        <Closed props={props} />
      </span>
    );
  }

  return (
    <MenuButton
      as="span"
      anchor={`menu-anchor mp-anchor mp-as-${variant}`}
      rows={ROWS}
      class={buttonClass}
      id={props.id}
      name={label}
      action="model-picker"
      disabled={disabled}
      face={<Closed props={props} />}
      // The composer's chip is plain text, as a chat app's model name is: no chevron.
      chevron={variant !== 'chip'}
      sheet={{ title: label, class: 'mp-sheet', buttons: (close) => (asking ? undefined : <button type="button" class="dialog-button primary" onClick={close}>Done</button>) }}
    >
      {(close, inSheet) =>
        inSheet ? (
          <PickerBody props={props} close={close} asking={setAsking} />
        ) : (
          // Its right edge lines up with the field's, so it stays put while a pick changes the field's width; the composer's chip opens its
          // list above it, so the list stays over the conversation (`opens-up`).
          <div class={`menu glass mp-menu ${variant === 'chip' ? 'opens-up' : 'aligns-right'}`} role="menu" aria-label={label}>
            <PickerBody props={props} close={() => close(true)} />
          </div>
        )
      }
    </MenuButton>
  );
}

/** Effort under the models, or Speed in the bar: its value and its choices. */
interface Level {
  readonly key: 'effort' | 'speed';
  readonly label: string;
  readonly value: string;
  readonly choices: readonly { readonly value: string; readonly text: string }[];
  readonly chosen: string;
  /** Whether a pick on its way changes it, and whether it takes no pick until it ends. */
  readonly changing: boolean;
  readonly blocked: boolean;
  /** Takes the chosen one too, which stores a level inherited; a pick the value already holds changes nothing. */
  pick(value: string): void;
}

/** Effort's one-line row: its label with its value in parentheses, then a dot per level at the right, the chosen one filled, which Left and Right step through. */
function LevelRow({ level }: { level: Level }) {
  const at = level.choices.findIndex((one) => one.value === level.chosen);
  // Left and Right step; every other key, Tab and Esc among them, goes on to the menu.
  const step = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;

    const to = level.choices[at + (event.key === 'ArrowRight' ? 1 : -1)];

    if (to === undefined) return;
    event.preventDefault();
    level.pick(to.value);
  };

  return (
    <div class="mp-level" data-level={level.key}>
      {level.changing ? (
        <span class="mp-tick mp-spin">
          <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
        </span>
      ) : null}
      <span class="mp-level-label">
        {level.label} <span class="mp-level-value">({level.value})</span>
      </span>
      <span class="mp-dots" role="radiogroup" aria-label={level.label} aria-disabled={level.blocked ? 'true' : undefined} tabIndex={0} onKeyDown={step}>
        {level.choices.map((one, index) => (
          <button type="button" role="radio" class={[index <= at ? 'in' : '', index === 0 ? 'first' : '', index === at ? 'on' : ''].filter(Boolean).join(' ')} aria-checked={one.value === level.chosen} aria-label={one.text} data-tip={one.text} tabIndex={-1} data-value={one.value} onClick={() => level.pick(one.value)}></button>
        ))}
      </span>
    </div>
  );
}

/** Speed at the bar's left: a segment per tier, as Standard | Fast, the chosen one pressed and a faster one marked with a bolt. */
function SpeedControl({ level }: { level: Level }) {
  return (
    <span class="mp-speed" role="radiogroup" aria-label={level.label} data-level={level.key} aria-disabled={level.blocked ? 'true' : undefined}>
      {level.changing ? <span class="codicon codicon-loading codicon-modifier-spin mp-spin" aria-hidden="true"></span> : null}
      {level.choices.map((one) => (
        <button type="button" role="radio" class={one.value === level.chosen ? 'on' : ''} aria-checked={one.value === level.chosen} data-value={one.value} disabled={level.blocked} onClick={() => level.pick(one.value)}>
          {one.value === STANDARD_SPEED ? null : <span class="codicon codicon-zap" aria-hidden="true"></span>}
          {one.text}
        </button>
      ))}
    </span>
  );
}

/** A permission mode's icon: the warning shield for one that skips every prompt, else its codicon. */
function ModeIcon({ choice }: { choice: PermissionChoice }) {
  return choice.bypass === true ? <BypassShield /> : <span class={`codicon codicon-${choice.icon}`} aria-hidden="true"></span>;
}

/** The permission flyout's rows, which Up and Down move between while the focus is in it. */
const MODE_ROWS = '.mp-flyout .mp-row[tabindex], .mp-flyout .mp-confirm button';

/**
 * The list: a rail with a button per harness, then the shown harness's name, its shown models and Effort, and a bar under both with Speed at
 * its left and the permission mode's button at its right, which opens the modes in a flyout above it. A model pick closes the list, as a chat
 * app's model menu does; an Effort, Speed or permission pick leaves it open (operator decision 2026-12-14).
 */
function PickerBody({ props, close, asking }: { props: ModelPickerProps; close: () => void; asking?: (on: boolean) => void }) {
  const { harnesses, value, base: inherited, scope, bases = {}, permission } = props;
  const [pending, setAsked] = useState<{ next: ModelPreference; asks: Confirmation; done: boolean } | null>(null);
  // A permission mode waiting on its question, and whether the modes' flyout is open.
  const [mode, setMode] = useState<string | null>(null);
  const [flyout, setFlyout] = useState(false);
  const modeButton = useRef<HTMLButtonElement>(null);
  const flyoutBox = useRef<HTMLDivElement>(null);
  const setPending = (next: { next: ModelPreference; asks: Confirmation; done: boolean } | null): void => {
    setAsked(next);
    if (next !== null) setMode(null);
  };
  /** Closes the flyout and drops its question; `refocus` gives the focus back to its button. */
  const shutFlyout = (refocus = false): void => {
    setFlyout(false);
    setMode(null);
    if (refocus) modeButton.current?.focus();
  };

  // While a question waits the sheet shows no Done; however the sheet closes, a question it held goes with it.
  useEffect(() => asking?.(pending !== null || mode !== null), [pending !== null, mode !== null]);
  useEffect(() => () => asking?.(false), []);
  // Why a harness that cannot be chosen cannot, once its button is pressed, at the head of the list: a phone shows no tooltip.
  const [why, setWhy] = useState<string | null>(null);

  // The question is asked again on each draw, so its words always say what its go button sends now, as once a turn has started.
  const asks = pending === null ? null : (props.confirm?.(pending.next) ?? pending.asks);
  // The choice the list shows: one on its way, else a pick waiting on its question, else the field's.
  const current = props.switching ?? pending?.next ?? value;
  const blocked = props.switching !== undefined || props.frozen !== undefined;

  // A pick on its way, as a Retry, drops a question that waits, as its go button could not apply, and closes the flyout.
  useEffect(() => {
    if (!blocked) return;
    setPending(null);
    shutFlyout();
  }, [blocked]);
  // A press outside the flyout and its button closes the flyout; outside the list it closes the list too.
  useEffect(() => {
    if (!flyout) return;

    const outside = (event: Event): void => {
      if (event.target instanceof Node && (flyoutBox.current?.contains(event.target) === true || modeButton.current?.contains(event.target) === true)) return;
      shutFlyout();
    };

    (flyoutBox.current?.querySelector<HTMLElement>('.mp-row[aria-checked="true"]') ?? flyoutBox.current?.querySelector<HTMLElement>('.mp-row[tabindex]'))?.focus();
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [flyout]);
  const shown = effective(current, inherited, scope, bases);
  const running = effective(value, inherited, scope, bases);
  const listed = scope === undefined ? harnesses : harnesses.filter((one) => one.id === scope);
  // The harness the choice runs in, else the first that can be chosen, as when the value names one this list does not offer.
  const [tab, setTab] = useState(listed.find((one) => one.id === shown.harness)?.id ?? listed.find((one) => one.unavailable === undefined)?.id ?? '');
  const harness = listed.find((one) => one.id === tab);
  const models = harness?.list?.models ?? [];
  const named = harness?.mark.label ?? tab;
  const inheritedHarness = scope ?? inherited?.harness;
  // The model checked, while the choice shown runs in this tab's harness.
  const here = shown.harness === tab;
  const checked = here ? modelOf(shown.model, models) : undefined;
  const groups = harness === undefined ? [] : pickerGroups(harness);
  // A model the list does not show, as one settings.json names by its ID, stays as a checked row of its own.
  const unlisted = here && shown.model !== undefined && (checked === undefined || !checked.shown) ? choiceText(shown, harnesses) : null;
  // The permission modes, while the list shows their harness.
  const modes = permission !== undefined && permission.harness === tab ? permission : undefined;
  const modeAsks = mode === null ? null : (modes?.confirm?.(mode) ?? null);

  /** Applies a pick, or asks first where the host says so; `done` closes the list once it applies. */
  const choose = (next: ModelPreference, done: boolean): void => {
    if (blocked) return;

    const asks = props.confirm?.(next) ?? null;

    setPending(asks === null ? null : { next, asks, done });
    if (asks === null) {
      props.onChange(next);
      if (done) close();
    }
  };
  /** A model row's pick, stored even where it is the model inherited; one the value already sets drops a question waiting and changes nothing. */
  const pickModel = (model: ShownModel, ref: ModelRef): void => {
    if (running.harness === tab && value.model !== undefined && modelOf(value.model, models)?.id === model.id) {
      setPending(null);
      close();
      return;
    }

    choose(picked(running.harness === tab ? value : current, tab, ref, model), true);
  };
  /** A level's pick, stored even where it is the level inherited; one the value already sets changes nothing. */
  const setLevel = (key: 'effort' | 'speed', level: string): void => {
    if (current[key] === level && (current.harness ?? inheritedHarness) === tab) return;

    const next: ModelPreference = { ...current, harness: tab, [key]: level };

    // A level set beside an inherited model keeps following the inherited harness.
    if (inherited !== null && tab === inheritedHarness && next.model === undefined) delete next.harness;
    choose(next, false);
  };
  /** A permission row's pick: applied at once, or asked about in the flyout first; the chosen one only closes the flyout. */
  const pickMode = (one: PermissionChoice): void => {
    if (modes === undefined || blocked || modes.busy === true || modes.blocked !== undefined) return;
    if (one.value === modes.chosen) return shutFlyout(true);

    const question = one.value === null ? null : (modes.confirm?.(one.value) ?? null);

    if (question === null) {
      modes.pick(one.value);
      shutFlyout(true);
    } else {
      setPending(null);
      setMode(one.value);
    }
  };
  // Esc closes the flyout before the list; Up and Down stay in the flyout while the focus is in it.
  const keyDown = (event: KeyboardEvent): void => {
    if (!flyout) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      shutFlyout(true);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.target instanceof Node && flyoutBox.current?.contains(event.target) === true) {
      const rows = [...flyoutBox.current.parentElement!.querySelectorAll<HTMLElement>(MODE_ROWS)].filter((row) => !row.matches(':disabled'));
      const at = rows.indexOf(document.activeElement as HTMLElement);

      event.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    }
  };

  // The checked model's levels as it runs at them, as a handoff or start sends them.
  const { effort = null, speed = null } = shownChoice(shown, harness?.list ?? null);
  const effortLevel: Level | null =
    checked !== undefined && effort !== null
      ? { key: 'effort', label: 'Effort', value: effortLabel(effort), choices: checked.efforts.map((one) => ({ value: one, text: effortLabel(one) })), chosen: effort, changing: blocked && shown.effort !== running.effort, blocked, pick: (level: string) => setLevel('effort', level) }
      : null;
  const speedLevel: Level | null =
    checked !== undefined && speed !== null && props.speeds !== false
      ? { key: 'speed', label: 'Speed', value: speedLabel(speed, checked), choices: checked.speeds.map((one) => ({ value: one, text: speedLabel(one, checked) })), chosen: speed, changing: blocked && shown.speed !== running.speed, blocked, pick: (level: string) => setLevel('speed', level) }
      : null;
  const chosenMode = modes?.choices.find((one) => one.value === modes.chosen);
  const modeOff = blocked || modes?.busy === true || modes?.blocked !== undefined;

  return (
    <div class={`mp-body${props.frozen === undefined ? '' : ' mp-frozen-on'}`} onKeyDown={keyDown}>
      <div class="mp-top">
        {listed.length < 2 ? null : (
          <div class="mp-rail" role="group" aria-label="Harness">
            {listed.map((one) => (
              <button
                type="button"
                class={one.id === tab ? 'on' : ''}
                aria-pressed={one.id === tab}
                aria-label={one.mark.label}
                data-harness={one.id}
                aria-disabled={one.unavailable === undefined ? undefined : 'true'}
                data-tip={one.unavailable ?? one.mark.label}
                onClick={() => {
                  setWhy(one.unavailable ?? null);
                  if (one.unavailable !== undefined) return;
                  // A question about a pick in another harness than the one now shown goes, as Cancel does.
                  if (pending !== null && shown.harness !== one.id) setPending(null);
                  if (one.id !== tab) shutFlyout();
                  setTab(one.id);
                  props.onTab?.(one.id);
                }}
              >
                <HarnessMark harness={one.id} mark={one.mark} class="harness" tip={false} />
              </button>
            ))}
          </div>
        )}
        <div class="mp-main">
          {props.note === undefined || props.note === null ? null : <div class="mp-note mp-lead" role={props.warning === undefined ? undefined : 'alert'}>{props.note}</div>}
          {why === null ? null : <p class="mp-note mp-why">{why}</p>}
          {harness === undefined ? null : <div class="mp-title">{named}</div>}
          <div class="mp-models">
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
                  const changing = on && blocked && (running.harness !== tab || modelOf(running.model, models)?.id !== model.id);
                  const refused = harness?.refuses?.[model.id];
                  const press = (): void => {
                    if (refused === undefined) pickModel(model, ref);
                  };

                  return (
                    <div
                      class={`mp-row${on ? ' chosen' : ''}`}
                      role="menuitemradio"
                      aria-checked={on}
                      aria-disabled={refused === undefined && !blocked ? undefined : 'true'}
                      data-tip={refused ?? model.label}
                      tabIndex={-1}
                      data-model={model.id}
                      onClick={press}
                      onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), press())}
                    >
                      <span class="mp-tick">{on ? <span class={`codicon ${changing ? 'codicon-loading codicon-modifier-spin mp-spin' : 'codicon-check'}`} aria-hidden="true"></span> : null}</span>
                      <span class="mp-name">{model.label}</span>
                      <span class="mp-sub">{windowOf(model)}</span>
                    </div>
                  );
                })}
              </div>
            ))}
            {groups.length === 0 && harness !== undefined && harness.unavailable === undefined ? <p class="mp-note">{named} shows no models yet. Settings › Models and harnesses lists them.</p> : null}
            {listed.length === 0 ? <p class="mp-note">No harness can run here.</p> : null}
          </div>
          {effortLevel === null ? null : (
            <div class="mp-level-rows">
              <LevelRow level={effortLevel} />
            </div>
          )}
          {props.frozen === undefined ? null : (
            <p class="mp-frozen" role="status">
              <span class="codicon codicon-warning" aria-hidden="true"></span>
              {props.frozen}
            </p>
          )}
          {pending === null || asks === null ? null : (
            <div class="mp-confirm" role="alertdialog" aria-label={asks.text}>
              <p>{asks.text}</p>
              <div class="mp-confirm-buttons">
                <button type="button" class="dialog-button" onClick={() => setPending(null)}>
                  Cancel
                </button>
                <button type="button" class="dialog-button primary danger" data-action="mp-go" onClick={() => {
                    props.onChange(pending.next);
                    setPending(null);
                    if (pending.done) close();
                  }}>
                  {asks.go}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {speedLevel === null && modes === undefined ? null : (
        <div class="mp-foot">
          {speedLevel === null ? null : <SpeedControl level={speedLevel} />}
          {modes === undefined ? null : (
            <button
              ref={modeButton}
              type="button"
              class={`mp-mode-button${modes.bypass === null ? '' : ' warn'}${flyout ? ' open' : ''}`}
              data-action="permission-menu"
              aria-haspopup="true"
              aria-expanded={flyout}
              aria-label={`Permissions: ${chosenMode?.label ?? ''}`}
              data-tip={modes.blocked}
              disabled={blocked}
              onClick={() => (flyout ? shutFlyout() : setFlyout(true))}
            >
              {modes.busy === true ? (
                <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
              ) : modes.bypass !== null ? (
                <BypassShield />
              ) : chosenMode === undefined ? null : (
                <ModeIcon choice={chosenMode} />
              )}
              <span class="mp-mode-name">{chosenMode?.label}</span>
              <span class="codicon codicon-chevron-up" aria-hidden="true"></span>
            </button>
          )}
          {modes === undefined || !flyout ? null : (
            <div ref={flyoutBox} class="mp-flyout" role="group" aria-label="Permissions">
              <p class="mp-flyout-title">Permissions</p>
              {modes.choices.map((one) => {
                const on = one.value === modes.chosen;

                return (
                  <div
                    class={`mp-row mp-mode${on ? ' chosen' : ''}${one.bypass === true ? ' warn' : ''}`}
                    role="menuitemradio"
                    aria-checked={on}
                    aria-disabled={modeOff ? 'true' : undefined}
                    data-tip={modes.blocked}
                    tabIndex={-1}
                    data-action="permission-mode"
                    data-mode={one.value ?? ''}
                    onClick={() => pickMode(one)}
                    onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), pickMode(one))}
                  >
                    <span class="mp-tick">{on ? <span class={`codicon ${modes.busy === true ? 'codicon-loading codicon-modifier-spin mp-spin' : 'codicon-check'}`} aria-hidden="true"></span> : null}</span>
                    <ModeIcon choice={one} />
                    <span class="mp-name">{one.label}</span>
                  </div>
                );
              })}
              {modes.blocked === undefined && modes.note === undefined ? null : <p class="mp-note">{modes.blocked ?? modes.note}</p>}
              {mode === null || modeAsks === null ? null : (
                <div class="mp-confirm" role="alertdialog" aria-label={modeAsks.text}>
                  <p>{modeAsks.text}</p>
                  <div class="mp-confirm-buttons">
                    <button type="button" class="dialog-button" data-action="permission-restart-cancel" onClick={() => setMode(null)}>
                      Cancel
                    </button>
                    <button type="button" class="dialog-button primary danger" data-action="permission-restart" onClick={() => {
                        modes.pick(mode);
                        shutFlyout(true);
                      }}>
                      {modeAsks.go}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A row's context window, as 1M or 200k; null where the list names none. */
function windowOf(model: ShownModel): string | null {
  return model.contextWindow === undefined ? null : model.contextWindow >= 1_000_000 ? `${model.contextWindow / 1_000_000}M` : `${Math.round(model.contextWindow / 1000)}k`;
}
