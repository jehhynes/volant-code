// The Model and harness selector: a field, or a bar's chip, that opens a list with a rail of harness buttons at its left; beside the rail, the
// shown harness's name, its shown models, the one the field runs checked, and Effort; under both, a bar with Speed at its left and the
// permission mode's button at its right, which opens the modes in a flyout above it. On a phone it opens as a sheet. Each host passes the
// harnesses and lists it has; the selector never fetches. It lists exactly the models Settings › Models and harnesses shows; every other model lives there, whose Models
// switches add it to the list.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ModelPreference, ModelRef, ShownModel } from '@volant/shared/models';
import { offeredEfforts } from '@volant/domain/harnesses/models';
import { HarnessMark } from '../shell/harnessIcons.js';
import { MenuButton, stepFocus } from '../shell/menu.js';
import { useReadDelay } from '../shell/readDelay.js';
import { choiceText, effortLabel, modelOf, pickerGroups, picked, shownChoice, speedLabel } from './pickerRows.js';
import type { PickerHarness } from './pickerRows.js';

/** A permission mode the flyout offers: `icon` is its codicon; `bypass` marks one that skips every prompt. */
export interface PermissionChoice {
  readonly value: string;
  readonly label: string;
  readonly icon: string;
  readonly bypass?: boolean;
}

/** The permission modes the list's bar offers while it shows `harness`, as a start's choice or a running session's mode. */
export interface PermissionSection {
  readonly harness: string;
  readonly choices: readonly PermissionChoice[];
  readonly chosen: string | null;
  /** Why no mode can be picked, as a harness that cannot change it now. */
  readonly blocked?: string;
  pick(mode: string): void;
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
  /** Whether Effort offers the levels above High (`ui.extremeEffort`); without it only Low, Medium and High, and the level the field runs at. */
  readonly extremeEffort?: boolean;
  /** Whether the host keeps a speed; without one, as triage, the list offers no Speed. */
  readonly speeds?: boolean;
  readonly disabled?: boolean;
  /** The field's id, for its label. */
  readonly id?: string;
  /** The open list's first line, as a refusal, with its actions. */
  readonly note?: ComponentChildren;
  /** Why nothing can be chosen, as an earlier session: the field is a plain label with this as its tooltip, and opens no list. */
  readonly readOnly?: string | undefined;
  /** Why nothing can be chosen for now, as during a turn or while Send is on its way: the list opens and shows the choice, this line ends the models in a warning box, and it takes no pick; the rail still shows another harness. */
  readonly frozen?: string | undefined;
  /** A problem the closed field marks, with its text as the mark's title, such as a refused switch. */
  readonly warning?: string | undefined;
  /** Whether the value is a choice waiting for Send, not applied yet: the closed chip shows it tinted. */
  readonly held?: boolean;
  /** The permission modes, in the bar while the list shows their harness: one harness's, or one section for each of several. */
  readonly permission?: PermissionSection | readonly PermissionSection[] | undefined;
  /** Hears the harness whose models the list shows, once the operator presses its rail button. */
  onTab?(harness: string): void;
  /** Hears the list open, as a host that reads its lists again then does. */
  onOpen?(): void;
  onChange(next: ModelPreference): void;
}

/** The rail's buttons, rows, Effort's dots, links and the bar's controls, which Up and Down move between. */
const ROWS = '.mp-rail button, .mp-row[tabindex], .mp-level [tabindex="0"], .mp-link, .mp-mode-button';

/** The permission modes the host offers in `harness`; none where it offers none there. */
function sectionOf(permission: ModelPickerProps['permission'], harness: string | undefined): PermissionSection | undefined {
  const sections: readonly PermissionSection[] = permission === undefined ? [] : 'harness' in permission ? [permission] : permission;

  return sections.find((one) => one.harness === harness);
}

/** The chosen mode's name where it skips every prompt, which the closed field marks with a warning shield; null for any other mode. */
function bypassOf(section: PermissionSection | undefined): string | null {
  const chosen = section?.choices.find((one) => one.value === section.chosen);

  return chosen?.bypass === true ? chosen.label : null;
}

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
 * The open list's first line for a Settings field that inherits: where its value comes from while it sets nothing, such as "From Models and
 * harnesses", else "Your choice" with Reset, the only way back to inheriting.
 */
export function sourceNote(source: string, value: ModelPreference, reset: () => void): ComponentChildren {
  return Object.keys(value).length === 0 ? (
    <span>{source}</span>
  ) : (
    <>
      <span>Your choice</span>
      <button type="button" class="mp-link" data-action="model-reset" onClick={reset}>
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
  const bypass = bypassOf(sectionOf(props.permission, shown.harness));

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

  const levels = unresolved === undefined ? text.levels.join(' · ') : '';
  const marks = (
    <>
      {bypass === null ? null : (
        <span class="mp-bypass" data-tip={`Permission mode: ${bypass}`} role="img" aria-label={`Permission mode: ${bypass}`}>
          <BypassShield />
        </span>
      )}
      {warning === null ? null : <span class="codicon codicon-warning mp-warn" data-tip={warning} aria-label={warning}></span>}
    </>
  );

  // The chip's effort and speed, and its marks with them, wrap under the model where the row is short (.part-line).
  if (variant === 'chip') {
    return (
      <>
        <HarnessMark harness={shown.harness} mark={text.harness?.mark} class="harness mp-mark" />
        <span class="mp-closed-text part-line">
          <span class="part-text">{unresolved ?? text.model}</span>
          {levels === '' && bypass === null && warning === null ? null : (
            <span class="mp-levels">
              {levels === '' ? null : <span class="part-dot"> · </span>}
              {levels === '' ? null : <span class="part-text">{levels}</span>}
              {marks}
            </span>
          )}
        </span>
      </>
    );
  }

  return (
    <>
      <HarnessMark harness={shown.harness} mark={text.harness?.mark} class="harness mp-mark" />
      <span class="mp-closed-text">
        {unresolved ?? text.model}
        {levels === '' ? null : <span class="mp-levels"> · {levels}</span>}
        {scope === undefined && text.harness !== undefined ? <span class="mp-in"> in {text.harness.mark.label}</span> : null}
      </span>
      {marks}
    </>
  );
}

/** The selector: its field and, open, its list; a plain label while nothing can be chosen. */
export function ModelPicker(props: ModelPickerProps) {
  const { variant = 'field', disabled = false } = props;
  const label = 'Model and harness';
  const buttonClass = `${variant === 'chip' ? 'bar-dropdown mp-field mp-chip-field' : 'dialog-select mp-field'}${props.held === true ? ' mp-held' : ''}`;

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
      {...(props.onOpen === undefined ? {} : { onPress: props.onOpen })}
      face={<Closed props={props} />}
      // The composer's chip is plain text, as a chat app's model name is: no chevron.
      chevron={variant !== 'chip'}
      sheet={{ title: label, class: 'mp-sheet' }}
    >
      {(_close, inSheet) =>
        inSheet ? (
          <PickerBody props={props} inSheet />
        ) : (
          // Its right edge lines up with the field's, so it stays put while a pick changes the field's width; the composer's chip opens its
          // list above it, so the list stays over the conversation (`opens-up`).
          <div class={`menu glass mp-menu ${variant === 'chip' ? 'opens-up' : 'aligns-right'}`} role="menu" aria-label={label}>
            <PickerBody props={props} />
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
  /** Whether it takes no pick for now. */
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

/** A speed's icon: play triangles, one for the standard speed and one more for each faster tier, as fast-forward, up to three. */
function SpeedIcon({ rank }: { rank: number }) {
  const paths = ['M4 3l8 5-8 5z', 'M1 3l7 5-7 5zM8 3l7 5-7 5z', 'M.5 4l5 4-5 4zM5.5 4l5 4-5 4zM10.5 4l5 4-5 4z'];

  return (
    <svg class="mp-speed-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={paths[Math.min(rank, paths.length - 1)]} />
    </svg>
  );
}

/** A permission mode's icon: the warning shield for one that skips every prompt, else its codicon. */
function ModeIcon({ choice }: { choice: PermissionChoice }) {
  return choice.bypass === true ? <BypassShield /> : <span class={`codicon codicon-${choice.icon}`} aria-hidden="true"></span>;
}

/** Drops the click that ends the press under way, so a press that closed the flyout activates nothing under it. */
function swallowClick(): void {
  const drop = (event: Event): void => {
    event.stopPropagation();
    event.preventDefault();
  };
  // The click follows the press's end in the same task; a press that ends with none, as a drag, leaves no listener for a later click.
  const ended = (): void => {
    document.removeEventListener('pointerup', ended, { capture: true });
    document.removeEventListener('pointercancel', ended, { capture: true });
    setTimeout(() => document.removeEventListener('click', drop, { capture: true }));
  };

  document.addEventListener('click', drop, { capture: true, once: true });
  document.addEventListener('pointerup', ended, { capture: true });
  document.addEventListener('pointercancel', ended, { capture: true });
}

/**
 * The list: a rail with a button per harness, then the shown harness's name, its shown models and Effort, and a bar under both with Speed at
 * its left and the permission mode's button at its right, which opens the modes in a flyout above it. Pressing another harness selects
 * its configured model (operator decision 2026-12-19). No pick closes the list: Escape, a press outside or a phone sheet's ×
 * does, which neither applies nor discards the choice (operator decision 2026-12-18).
 */
function PickerBody({ props, inSheet = false }: { props: ModelPickerProps; inSheet?: boolean }) {
  const { harnesses, value, base: inherited, scope, bases = {} } = props;
  // Which flyout is open, Speed's or the permission modes', if either.
  const [flyout, setFlyout] = useState<'speed' | 'modes' | null>(null);
  const speedButton = useRef<HTMLButtonElement>(null);
  const modeButton = useRef<HTMLButtonElement>(null);
  const flyoutBox = useRef<HTMLDivElement>(null);
  const opener = (): HTMLButtonElement | null => (flyout === 'speed' ? speedButton.current : modeButton.current);
  /** Closes the flyout; `refocus` gives the focus back to its button. */
  const shutFlyout = (refocus = false): void => {
    const button = opener();

    setFlyout(null);
    if (refocus) button?.focus();
  };

  // Why a harness that cannot be chosen cannot, once its button is pressed, at the head of the list: a phone shows no tooltip.
  const [why, setWhy] = useState<string | null>(null);

  const blocked = props.frozen !== undefined;

  // A frozen list, as while Send is on its way or a turn runs, closes the flyout and shows the choice's harness, the only one it shows.
  useEffect(() => {
    if (!blocked) return;
    shutFlyout();
    setTab(home());
  }, [blocked]);
  // A press outside the flyout and its button closes the flyout, and only that, before the list hears it: what it pressed takes no click, and
  // a press outside the list leaves the list open.
  useEffect(() => {
    if (flyout === null) return;

    const outside = (event: Event): void => {
      if (event.target instanceof Node && (flyoutBox.current?.contains(event.target) === true || opener()?.contains(event.target) === true)) return;
      event.stopPropagation();
      shutFlyout();
      swallowClick();
    };

    (flyoutBox.current?.querySelector<HTMLElement>('.mp-row[aria-checked="true"]') ?? flyoutBox.current?.querySelector<HTMLElement>('.mp-row[tabindex]'))?.focus();
    document.addEventListener('pointerdown', outside, { capture: true });
    return () => document.removeEventListener('pointerdown', outside, { capture: true });
  }, [flyout]);
  // The choice the field runs with, and the harness it runs in.
  const active = effective(value, inherited, scope, bases);
  const listed = scope === undefined ? harnesses : harnesses.filter((one) => one.id === scope);
  // The harness the choice runs in, else the first that can be chosen, as when the value names one this list does not offer.
  const home = (): string => listed.find((one) => one.id === active.harness)?.id ?? listed.find((one) => one.unavailable === undefined)?.id ?? '';
  const [tab, setTab] = useState(home);
  const body = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  // Whether the last change of the value came from a pick here; any other, as Reset or Undo, shows the choice's harness again.
  const picking = useRef(false);
  const valueKey = JSON.stringify(value);

  // A phone's sheet starts on the checked row, so Up and Down move from it.
  useEffect(() => {
    if (inSheet) (body.current?.querySelector<HTMLElement>('.mp-row.chosen') ?? body.current?.querySelector<HTMLElement>(ROWS))?.focus();
  }, []);
  // A harness the list no longer offers, as after the environment changed, gives way to the choice's.
  useEffect(() => {
    if (!listed.some((one) => one.id === tab)) setTab(home());
  });
  // The value changed from outside, as by Reset: the list shows the choice's harness and its checked row.
  const first = useRef(true);
  useEffect(() => {
    if (first.current || picking.current) {
      first.current = false;
      picking.current = false;
      return;
    }

    moved.current = true;
    setTab(home());
  }, [valueKey]);
  // Once it shows, a focus left on a control that went, as Reset, goes to its checked row.
  useEffect(() => {
    const root = body.current;

    if (!moved.current || root === null || tab !== home()) return;
    moved.current = false;
    if (!root.contains(document.activeElement)) (root.querySelector<HTMLElement>('.mp-row.chosen') ?? root.querySelector<HTMLElement>(ROWS))?.focus();
  });

  const harness = listed.find((one) => one.id === tab);
  const models = harness?.list?.models ?? [];
  // Nothing here takes a pick: the list is frozen, or the harness shown takes none, as an ended session's that cannot resume.
  const off = blocked || harness?.blocked !== undefined;
  const named = harness?.mark.label ?? tab;
  const inheritedHarness = scope ?? inherited?.harness;
  // Another harness shows the choice it would run with before a pick there: what its base gives.
  const here = active.harness === tab;
  const shown = here ? active : effective({ harness: tab }, inherited, scope, bases);
  const checked = modelOf(shown.model, models);
  const groups = harness === undefined ? [] : pickerGroups(harness);
  // The most model rows any listed harness shows, which sizes the list so it holds them all without changing size between harnesses.
  const most = Math.max(1, ...listed.map((one) => pickerGroups(one).reduce((count, group) => count + group.rows.length, 0)));
  // A model the list does not show, as one settings.json names by its ID, stays as a checked row of its own.
  const unlisted = here && shown.model !== undefined && (checked === undefined || !checked.shown) ? choiceText(shown, harnesses) : null;
  // The permission modes, while the list shows their harness.
  const modes = sectionOf(props.permission, tab);

  /** Applies a pick; the list stays open. */
  const choose = (next: ModelPreference): void => {
    if (off) return;
    picking.current = true;
    props.onChange(next);
  };
  /** A model row's pick, stored even where it is the model inherited; one the value already sets in its harness changes nothing. */
  const pickModel = (model: ShownModel, ref: ModelRef): void => {
    if (here && value.model !== undefined && modelOf(value.model, models)?.id === model.id) return;

    // The levels shown carry to the model picked where it takes them: the value's in its harness, in another the levels that harness shows.
    choose(picked(here ? value : shownChoice(shown, harness?.list ?? null), tab, ref, model));
  };
  /** A level's pick, stored even where it is the level inherited; one the value already sets in its harness changes nothing. */
  const setLevel = (key: 'effort' | 'speed', level: string): void => {
    if (here && value[key] === level && (value.harness ?? inheritedHarness) === tab) return;

    const next: ModelPreference = { ...(here ? value : {}), harness: tab, [key]: level };

    // A level set beside an inherited model keeps following the inherited harness.
    if (inherited !== null && tab === inheritedHarness && next.model === undefined) delete next.harness;
    choose(next);
  };
  /**
   * Pressing another harness selects its configured model, effort and speed; in a running chip's own harness, what runs. A harness whose list
   * takes no pick only shows, as does one with no model to run: none configured, a family its list no longer names, or one it refuses.
   */
  const selectHarness = (pressed: PickerHarness): void => {
    if (pressed.id === active.harness || pressed.blocked !== undefined) return;

    const next = effective({ harness: pressed.id }, inherited, scope, bases);
    const model = modelOf(next.model, pressed.list?.models ?? []);

    if (next.model === undefined || (model === undefined ? 'follow' in next.model : pressed.refuses?.[model.id] !== undefined)) return;
    picking.current = true;
    props.onChange(next);
  };
  /** A speed row's pick; it closes the flyout. */
  const pickSpeed = (value: string): void => {
    if (speedLevel === null || speedLevel.blocked) return;
    speedLevel.pick(value);
    shutFlyout(true);
  };
  /** A permission row's pick, the chosen one too, which makes its harness the choice's; it closes the flyout. */
  const pickMode = (one: PermissionChoice): void => {
    if (modes === undefined || off || modes.blocked !== undefined) return;
    picking.current = true;
    modes.pick(one.value);
    shutFlyout(true);
  };
  // Esc closes the flyout before the list; Up and Down stay in the flyout while the focus is in it. A phone's sheet, which is no menu, moves
  // between the list's rows itself.
  const keyDown = (event: KeyboardEvent): void => {
    if (flyout === null) {
      if (inSheet && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && body.current !== null) {
        event.preventDefault();
        stepFocus([...body.current.querySelectorAll<HTMLElement>(ROWS)], event.key);
      }

      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      shutFlyout(true);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.target instanceof Node && flyoutBox.current?.contains(event.target) === true) {
      event.preventDefault();
      stepFocus([...flyoutBox.current.querySelectorAll<HTMLElement>('.mp-row[tabindex]')], event.key);
    }
  };

  // The checked model's levels as it runs at them, as a handoff or start sends them.
  const { effort = null, speed = null } = shownChoice(shown, harness?.list ?? null);
  const effortLevel: Level | null =
    checked !== undefined && effort !== null
      ? { key: 'effort', label: 'Effort', value: effortLabel(effort), choices: offeredEfforts(checked.efforts, props.extremeEffort === true, effort).map((one) => ({ value: one, text: effortLabel(one) })), chosen: effort, blocked: off, pick: (level: string) => setLevel('effort', level) }
      : null;
  const speedLevel: Level | null =
    checked !== undefined && speed !== null && props.speeds !== false
      ? { key: 'speed', label: 'Speed', value: speedLabel(speed, checked), choices: checked.speeds.map((one) => ({ value: one, text: speedLabel(one, checked) })), chosen: speed, blocked: off, pick: (level: string) => setLevel('speed', level) }
      : null;
  const chosenMode = modes?.choices.find((one) => one.value === modes.chosen);
  const modeOff = off || modes?.blocked !== undefined;

  return (
    <div ref={body} class={`mp-body${props.frozen === undefined ? '' : ' mp-frozen-on'}${here ? '' : ' mp-browsing'}`} onKeyDown={keyDown}>
      <div class="mp-top" style={{ '--mp-models': String(most), '--mp-rails': String(listed.length) }}>
        {listed.length < 2 ? null : (
          <div class="mp-rail" role="group" aria-label="Harness">
            {listed.map((one) => (
              <button
                type="button"
                class={one.id === tab ? 'on' : ''}
                aria-pressed={one.id === tab}
                aria-label={one.mark.label}
                data-harness={one.id}
                aria-disabled={one.unavailable === undefined && (!blocked || one.id === tab) ? undefined : 'true'}
                data-tip={one.unavailable ?? (blocked && one.id !== tab ? props.frozen : one.mark.label)}
                onClick={() => {
                  if (blocked) return;
                  setWhy(one.unavailable ?? null);
                  if (one.unavailable !== undefined) return;
                  if (one.id !== tab) shutFlyout();
                  setTab(one.id);
                  props.onTab?.(one.id);
                  selectHarness(one);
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
              <div class="mp-group" role="group" aria-label={group.provider?.label} key={group.provider?.id ?? ''}>
                {group.rows.map(({ model, ref }) => {
                  const on = checked?.id === model.id && unlisted === null;
                  const refused = harness?.refuses?.[model.id];
                  const press = (): void => {
                    setWhy(refused ?? null);
                    if (refused === undefined) pickModel(model, ref);
                  };

                  return (
                    <div
                      class={`mp-row${on ? ' chosen' : ''}`}
                      role="menuitemradio"
                      aria-checked={on}
                      aria-disabled={refused === undefined && !off ? undefined : 'true'}
                      data-tip={refused ?? harness?.blocked ?? model.label}
                      tabIndex={-1}
                      data-model={model.id}
                      onClick={press}
                      onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), press())}
                    >
                      <span class="mp-tick">{on ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
                      <span class="mp-name">{model.label}</span>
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
        </div>
        {speedLevel === null || flyout !== 'speed' ? null : (
          <div ref={flyoutBox} class="mp-flyout mp-speed-flyout" role="group" aria-label="Speed">
            <p class="mp-flyout-title">Speed</p>
            {speedLevel.choices.map((one, rank) => {
              const on = one.value === speedLevel.chosen;
              return (
                <div
                  class={`mp-row mp-mode${on ? ' chosen' : ''}`}
                  role="menuitemradio"
                  aria-checked={on}
                  aria-disabled={speedLevel.blocked ? 'true' : undefined}
                  tabIndex={-1}
                  data-action="speed"
                  data-value={one.value}
                  onClick={() => pickSpeed(one.value)}
                  onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), pickSpeed(one.value))}
                >
                  <span class="mp-tick">{on ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
                  <SpeedIcon rank={rank} />
                  <span class="mp-name">{one.text}</span>
                </div>
              );
            })}
          </div>
        )}
        {modes === undefined || flyout !== 'modes' ? null : (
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
                  data-mode={one.value}
                  onClick={() => pickMode(one)}
                  onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), pickMode(one))}
                >
                  <span class="mp-tick">{on ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
                  <ModeIcon choice={one} />
                  <span class="mp-name">{one.label}</span>
                </div>
              );
            })}
            {modes.blocked === undefined ? null : <p class="mp-note">{modes.blocked}</p>}
          </div>
        )}
      </div>
      {speedLevel === null && modes === undefined ? null : (
        <div class="mp-foot">
          {speedLevel === null ? null : (
            <button
              ref={speedButton}
              type="button"
              class={`mp-mode-button mp-speed-button${flyout === 'speed' ? ' open' : ''}`}
              data-action="speed-menu"
              aria-haspopup="true"
              aria-expanded={flyout === 'speed'}
              aria-label={`Speed: ${speedLevel.value}`}
              data-tip={speedLevel.value}
              disabled={blocked || speedLevel.blocked}
              onClick={() => (flyout === 'speed' ? shutFlyout() : setFlyout('speed'))}
            >
              <SpeedIcon rank={Math.max(0, speedLevel.choices.findIndex((one) => one.value === speedLevel.chosen))} />
              <span class="mp-mode-name">{speedLevel.value}</span>
              <span class="codicon codicon-chevron-up" aria-hidden="true"></span>
            </button>
          )}
          {modes === undefined ? null : (
            <button
              ref={modeButton}
              type="button"
              class={`mp-mode-button${chosenMode?.bypass === true ? ' warn' : ''}${flyout === 'modes' ? ' open' : ''}`}
              data-action="permission-menu"
              aria-haspopup="true"
              aria-expanded={flyout === 'modes'}
              aria-label={`Permissions: ${chosenMode?.label ?? ''}`}
              data-tip={modes.blocked}
              disabled={blocked}
              onClick={() => (flyout === 'modes' ? shutFlyout() : setFlyout('modes'))}
            >
              {chosenMode === undefined ? null : <ModeIcon choice={chosenMode} />}
              <span class="mp-mode-name">{chosenMode?.label}</span>
              <span class="codicon codicon-chevron-up" aria-hidden="true"></span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
