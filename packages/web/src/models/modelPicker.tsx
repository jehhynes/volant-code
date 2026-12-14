// The Harness and model selector: a field, or a bar's chip, that opens a list headed by a segment per harness, then that harness's models, the
// one the field runs checked and its default marked; Options holds the effort, speed, Runs as and Pin, closed to their values. A pick the host
// must ask about first shows its question at the list's foot. On a phone it opens as a sheet. Each host passes the harnesses and lists it has;
// the selector never fetches.
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ModelPreference, ModelRef, ShownModel } from '@volant/shared/models';
import type { SessionMode } from '@volant/shared/sessionMode';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import { choiceText, effortLabel, modelOf, pickerGroups, picked, refOf, speedLabel } from './pickerRows.js';
import type { PickerHarness } from './pickerRows.js';
import type { RecentChoices } from './recentChoices.js';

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
  /** Whether the host keeps a speed; without one, as triage, Options offers no Speed. */
  readonly speeds?: boolean;
  readonly disabled?: boolean;
  /** The field's id, for its label. */
  readonly id?: string;
  /** The page's Recent choices and the environment the choice is for, whose Recent it offers and adds to; left out, as in Settings, for none. */
  readonly recent?: { readonly choices: RecentChoices; readonly environment: string };
  /** Opens Settings › Harnesses and models; left out where the page cannot, as inside Settings. */
  readonly manage?: (() => void) | undefined;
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

/** Segments, rows, links and buttons, which Up and Down move between. */
const ROWS = '.mp-tabs button, .mp-row[tabindex], .mp-options, .mp-seg button, .mp-link, .mp-search input, .mp-confirm button';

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

/** A segmented control's buttons, the chosen one marked; `disabled` says why none can be pressed. */
function Segments<T extends string>({ label, items, chosen, disabled = null, onPick }: { label: string; items: readonly { value: T; text: string }[]; chosen: T | undefined; disabled?: string | null; onPick: (value: T) => void }) {
  return (
    <span class="mp-seg" role="group" aria-label={label} title={disabled ?? undefined}>
      {items.map((item) => (
        <button type="button" class={item.value === chosen ? 'on' : ''} aria-pressed={item.value === chosen} data-value={item.value} disabled={disabled !== null} onClick={() => item.value !== chosen && onPick(item.value)}>
          {item.text}
        </button>
      ))}
    </span>
  );
}

/** One of Options' values: muted while it is the default, in the text colour once chosen away from it. */
const Part = ({ text, set }: { text: string; set: boolean }) => <span class={set ? 'mp-set' : ''}>{text}</span>;

/** The list: the harness segments, Recent, the harness's models, Options, the question a pick asks, and the footer. */
function PickerBody({ props, close, asking }: { props: ModelPickerProps; close: () => void; asking?: (on: boolean) => void }) {
  const { harnesses, value, inherited, scope, manage, runsAs, defaults = {} } = props;
  const recent = props.recent;
  const [pending, setAsked] = useState<{ pick: Picking; asks: Confirmation } | null>(null);
  const setPending = (next: { pick: Picking; asks: Confirmation } | null): void => {
    setAsked(next);
    asking?.(next !== null);
  };
  // A question shown at the foot is scrolled into view, as the list keeps its top edge and may scroll past the bottom.
  const question = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => question.current?.scrollIntoView?.({ block: 'nearest' }), [pending]);
  // Why a harness that cannot be chosen cannot, once its segment is pressed: a phone shows no tooltip.
  const [why, setWhy] = useState<string | null>(null);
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
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [other, setOther] = useState<string | null>(null);
  const [options, setOptions] = useState(false);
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
  const groups = harness === undefined ? [] : pickerGroups(harness, { query, all });
  const unlisted = here && current.model !== undefined && (checked === undefined ? current.model !== 'default' : !checked.shown && !all) ? choiceText(shown, harnesses) : null;
  const recentRows = recent === undefined || all ? [] : recent.choices.list(recent.environment).filter((one) => one.harness === tab);

  const apply = (pick: Picking, done: boolean): void => {
    if ('mode' in pick) {
      runsAs?.set(pick.mode);
    } else {
      props.onChange(pick.choice);
      recent?.choices.add(recent.environment, pick.choice);
    }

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
  const runsHere = runsAs !== undefined && here && running.harness === tab;
  const relink = checked === undefined ? null : relinkOf(current.model ?? shown.model, checked, models);
  const parts = [
    showsEffort ? <Part text={`${effort === undefined ? 'Default' : effortLabel(effort)} effort`} set={current.effort !== undefined && current.effort !== ownEffort} /> : null,
    showsSpeed ? <Part text={`${speedLabel(speed!, checked)} speed`} set={current.speed !== undefined && current.speed !== ownSpeed} /> : null,
    runsHere && mode !== undefined ? <Part text={mode === 'structured' ? 'Structured' : 'Terminal'} set={mode !== runsAs.default} /> : null,
  ].filter((one) => one !== null);

  return (
    <div class="mp-body" onKeyDown={(event) => event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.closest('.mp-search') !== null && event.preventDefault()}>
      {props.note === undefined || props.note === null ? null : <div class="mp-note mp-lead">{props.note}</div>}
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
                setQuery('');
                props.onTab?.(one.id);
              }}
            >
              <HarnessMark harness={one.id} mark={one.mark} class="harness" />
              {one.mark.label}
            </button>
          ))}
        </div>
      )}
      {why === null ? null : <p class="mp-note mp-why">{why}</p>}
      {!all ? null : (
        <label class="mp-search">
          <span class="codicon codicon-search" aria-hidden="true"></span>
          <input type="search" value={query} placeholder={`Search ${named} models`} aria-label="Search models" autocomplete="off" spellcheck={false} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
      )}
      {recentRows.length === 0 ? null : (
        <div class="mp-group" role="group">
          <div class="menu-head mp-head">
            <span class="codicon codicon-history" aria-hidden="true"></span>Recent
          </div>
          {recentRows.map((one) => {
            const text = choiceText(one, harnesses);

            return (
              <div class="mp-row" role="menuitem" tabIndex={-1} data-recent="" onClick={() => choose({ choice: one }, true)} onKeyDown={(event) => event.key === 'Enter' && (event.preventDefault(), choose({ choice: one }, true))}>
                <span class="mp-tick"></span>
                <span class="mp-name">{text.model}</span>
                <span class="mp-sub">{text.levels}</span>
              </div>
            );
          })}
        </div>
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
                <span class="mp-sub">{[rowNote(model), model.id === fallback?.id ? 'default' : ''].filter((one) => one !== '').join(' · ')}</span>
              </div>
            );
          })}
        </div>
      ))}
      {groups.length === 0 && query !== '' ? <p class="mp-note">No model matches “{query}”.</p> : null}
      {groups.length === 0 && query === '' && harness !== undefined && harness.unavailable === undefined ? <p class="mp-note">{named} lists no models yet; Other model ID… takes one by its ID.</p> : null}
      {segments.length === 0 ? <p class="mp-note">No harness can run here.</p> : null}
      {parts.length === 0 ? null : (
        <>
          <button type="button" class="mp-options" aria-expanded={options} onClick={() => setOptions(!options)}>
            <span class="mp-tick">
              <span class={`codicon codicon-chevron-${options ? 'down' : 'right'}`} aria-hidden="true"></span>
            </span>
            <span class="mp-name">Options</span>
            <span class="mp-sub">{parts.flatMap((part, index) => (index === 0 ? [part] : [' · ', part]))}</span>
          </button>
          {!options ? null : (
            <div class="mp-strip">
              {!showsEffort ? null : (
                <>
                  <span class="mp-strip-label">Effort</span>
                  <Segments label="Effort" items={[...(ownEffort === undefined ? [{ value: '', text: 'Default' }] : []), ...checked!.efforts.map((one) => ({ value: one, text: effortLabel(one) }))]} chosen={effort ?? ''} onPick={(level) => setLevel('effort', level, ownEffort)} />
                </>
              )}
              {!showsSpeed ? null : (
                <>
                  <span class="mp-strip-label">Speed</span>
                  <Segments label="Speed" items={checked!.speeds.map((one) => ({ value: one, text: speedLabel(one, checked) }))} chosen={speed} onPick={(level) => setLevel('speed', level, ownSpeed)} />
                </>
              )}
              {!runsHere ? null : (
                <>
                  <span class="mp-strip-label">Runs as</span>
                  <Segments<SessionMode>
                    label="Runs as"
                    items={[
                      { value: 'structured', text: 'Structured' },
                      { value: 'terminal', text: 'Terminal' },
                    ]}
                    chosen={mode}
                    disabled={runsAs.refusal}
                    onPick={(one) => choose({ mode: one }, false)}
                  />
                </>
              )}
              {relink === null ? null : (
                <>
                  <span></span>
                  <button type="button" class="mp-link" title={relink.title} onClick={() => choose({ choice: { ...current, harness: tab, model: relink.to } }, false)}>
                    <span class={`codicon codicon-${relink.pin ? 'pin' : 'sync'}`} aria-hidden="true"></span> {relink.text}
                  </button>
                </>
              )}
            </div>
          )}
        </>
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
      <div class="mp-foot">
        {other === null ? (
          <button type="button" class="mp-link" disabled={harness === undefined} title={`A model ID ${named} takes, as typed`} onClick={() => setOther('')}>
            Other model ID…
          </button>
        ) : (
          <form
            class="mp-other"
            onSubmit={(event) => {
              event.preventDefault();
              if (other.trim() !== '' && harness !== undefined) choose({ choice: picked(current, tab, { id: other.trim() }, undefined) }, true);
            }}
          >
            <input value={other} placeholder={`A ${named} model ID`} aria-label="Model ID" maxLength={200} autocomplete="off" spellcheck={false} autoFocus onInput={(event) => setOther(event.currentTarget.value)} />
            <button type="submit" class="dialog-button emphasis" disabled={other.trim() === ''}>
              Use
            </button>
          </form>
        )}
        <button type="button" class="mp-link" aria-pressed={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : 'Show all'}
        </button>
        {manage === undefined ? null : (
          <button type="button" class="mp-link mp-manage" onClick={() => { close(); manage(); }}>
            <span class="codicon codicon-gear" aria-hidden="true"></span> Manage harnesses and models…
          </button>
        )}
      </div>
    </div>
  );
}

/** Pin this version while the choice follows the model's family, Follow the newest while it pins an ID its family's newest replaced; else none. */
function relinkOf(ref: ModelRef | undefined, model: ShownModel, models: readonly ShownModel[]): { text: string; title: string; to: ModelRef; pin: boolean } | null {
  const newest = refOf(model, models);

  if (ref !== undefined && ref !== 'default' && 'follow' in ref) return { text: 'Pin this version', title: `Keeps ${model.label} when a newer one comes`, to: { id: model.id }, pin: true };
  if (ref !== undefined && ref !== 'default' && 'id' in ref && newest !== 'default' && 'follow' in newest) return { text: 'Follow the newest', title: `Moves to each newer ${model.label.replace(/ [\d.]+$/, '')} as it comes`, to: newest, pin: false };
  return null;
}

/** A row's note: its context window, and whether it is hidden. */
function rowNote(model: ShownModel): string {
  const window = model.contextWindow === undefined ? null : model.contextWindow >= 1_000_000 ? `${model.contextWindow / 1_000_000}M` : `${Math.round(model.contextWindow / 1000)}k`;

  return [window, model.shown ? null : 'hidden'].filter((one) => one !== null).join(' · ');
}
