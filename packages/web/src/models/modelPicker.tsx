// The Harness and model selector (design B): a field, or a bar's chip, that opens one list of models across harnesses, grouped by model provider
// where they span more than one, each row with a chip per harness that runs it; the chosen row opens its efforts, speeds and Pin. On a phone it
// opens as a sheet. Each host passes the harnesses and lists it has; the selector never fetches.
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { ModelPreference, ModelRef, ShownModel } from '@volant/shared/models';
import type { SessionMode } from '@volant/shared/sessionMode';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import { choiceText, effortLabel, modelOf, pickerGroups, picked, refOf, rowHarness, speedLabel } from './pickerRows.js';
import type { PickerGroup, PickerHarness, PickerRow } from './pickerRows.js';
import type { RecentChoices } from './recentChoices.js';

/** What a field that sets nothing runs with, and how its row names that: "From the default", "Codex's default". */
export interface Inherited {
  readonly label: string;
  readonly choice: ModelPreference;
}

/** The Runs as line, for a harness whose modes switch: the mode, and why it cannot switch now (null when it can), with what a pick does. */
export interface RunsAs {
  readonly mode: SessionMode;
  readonly refusal: string | null;
  /** A refused switch with its actions, under the line. */
  readonly note?: ComponentChildren;
  set(mode: SessionMode): void;
}

export interface ModelPickerProps {
  readonly harnesses: readonly PickerHarness[];
  /** The fields chosen here; each absent one inherits. */
  readonly value: ModelPreference;
  /** What the absent fields give; null where nothing is inherited. */
  readonly inherited: Inherited | null;
  /** What the absent fields give in a harness other than the inherited one, by harness: its own default model, effort and speed. */
  readonly defaults?: Readonly<Record<string, ModelPreference>>;
  /** One harness only, as a harness's card or a session's chip: no harness chips. */
  readonly scope?: string;
  readonly variant?: 'field' | 'chip';
  /** Whether the host keeps a speed; without one, as triage, the strip offers no Speed. */
  readonly speeds?: boolean;
  readonly disabled?: boolean;
  /** The field's id, for its label. */
  readonly id?: string;
  /** The page's Recent choices and the environment the choice is for, whose Recent it offers and adds to; left out, as in Settings, for none. */
  readonly recent?: { readonly choices: RecentChoices; readonly environment: string };
  /** Opens Settings › Harnesses and models; left out where the page cannot, as inside Settings. */
  readonly manage?: (() => void) | undefined;
  /** The list's last row, such as the in-conversation chip's Continue in another harness…, which closes the list and runs; shown read-only too. */
  readonly last?: { readonly label: string; readonly icon: string; run(): void } | undefined;
  /** The closed field's text before the value, as a running session's model before a switch that waits ("Opus 5.5"), drawn with an arrow. */
  readonly before?: string | undefined;
  /** The open list's first line, as a switch that waits or a refusal, with its actions. */
  readonly note?: ComponentChildren;
  /** Why nothing can be chosen, as a session that switches no model here: the closed field shows a lock, and the list only this and the value. */
  readonly readOnly?: string | undefined;
  /** A problem the closed field marks, with its text as the mark's title, such as a refused switch. */
  readonly warning?: string | undefined;
  /** Runs as: Structured | Terminal, for a harness whose modes switch; shown read-only too. */
  readonly runsAs?: RunsAs | undefined;
  onChange(next: ModelPreference): void;
}

/** Rows, chips and the strip's buttons, which Up and Down move between. */
const ROWS = 'button.mp-row, .mp-row[tabindex], .mp-chip, .mp-seg button, .mp-link, .mp-search input';

/**
 * The choice the field runs with: the value's fields over the inherited ones, which hold only within the harness they were inherited for; in
 * another harness, over that harness's own `defaults`.
 */
export function effective(value: ModelPreference, inherited: Inherited | null, scope: string | undefined, defaults: Readonly<Record<string, ModelPreference>> = {}): ModelPreference {
  const own = inherited?.choice ?? {};
  const harness = scope ?? value.harness ?? own.harness;
  const same = harness === (scope ?? own.harness);
  const base = same || harness === undefined ? own : (defaults[harness] ?? {});
  const pick = <K extends 'model' | 'effort' | 'speed'>(key: K): ModelPreference[K] | undefined => value[key] ?? base[key];

  return Object.fromEntries(Object.entries({ harness, model: pick('model'), effort: pick('effort'), speed: pick('speed') }).filter(([, one]) => one !== undefined)) as ModelPreference;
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
  const from = !unknown && isEmpty(value) && inherited !== null && inherited.label !== text.model ? `${inherited.label}: ` : '';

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
      {/* The composer's chip leaves the lock out to keep its row short; its list still says why nothing can be chosen. */}
      {props.readOnly === undefined || variant === 'chip' ? null : <span class="codicon codicon-lock mp-lock" title={props.readOnly} aria-hidden="true"></span>}
      {/* The composer's chip is plain text, as a chat app's model name is: no chevron. */}
      {variant === 'chip' ? null : <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>}
    </>
  );
}

/** The selector: its field and, open, its list. */
export function ModelPicker(props: ModelPickerProps) {
  const { variant = 'field', disabled = false } = props;
  const [sheet, setSheet] = useState(false);
  const label = 'Harness and model';
  const buttonClass = variant === 'chip' ? 'bar-dropdown mp-field mp-chip-field' : 'dialog-select mp-field';

  if (isPhone()) {
    return (
      <>
        <button type="button" id={props.id} class={buttonClass} aria-label={label} aria-haspopup="dialog" aria-expanded={sheet} disabled={disabled} data-action="model-picker" onClick={() => setSheet(true)}>
          <Closed props={props} open={sheet} />
        </button>
        {sheet ? (
          <ModalFrame title={label} titleId="mp-sheet-title" dismiss={() => setSheet(false)} escape={() => setSheet(false)} wide="mp-sheet" close buttons={<button type="button" class="dialog-button primary" onClick={() => setSheet(false)}>Done</button>}>
            <PickerBody props={props} close={() => setSheet(false)} />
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
        <div class="menu glass mp-menu" role="menu" aria-label={label}>
          <PickerBody props={props} close={() => close(true)} />
        </div>
      )}
    </Menu>
  );
}

/** A harness's chip on a row: its mark, and on a desktop its name; the chosen one framed. */
function Chip({ harness, on, only, onPick }: { harness: PickerHarness; on: boolean; only: boolean; onPick: () => void }) {
  return (
    <button type="button" class={`mp-chip${on ? ' on' : ''}${only && !on ? ' only' : ''}`} role="menuitemradio" aria-checked={on} title={harness.mark.label} data-harness={harness.id} onClick={(event) => { event.stopPropagation(); onPick(); }}>
      <HarnessMark harness={harness.id} mark={harness.mark} />
      <span class="mp-chip-name">{harness.mark.label}</span>
    </button>
  );
}

/** A segmented control's buttons, the chosen one marked; `marked` gets a dot, as the model's default. */
function Segments({ label, items, chosen, onPick }: { label: string; items: readonly { value: string | undefined; text: string; marked?: boolean }[]; chosen: string | undefined; onPick: (value: string | undefined) => void }) {
  return (
    <span class="mp-seg" role="group" aria-label={label}>
      {items.map((item) => (
        <button type="button" class={`${item.value === chosen ? 'on' : ''}${item.marked === true ? ' def' : ''}`} aria-pressed={item.value === chosen} data-value={item.value ?? ''} onClick={() => onPick(item.value)}>
          {item.text}
        </button>
      ))}
    </span>
  );
}

/** Runs as: Structured | Terminal, the mode marked; a refusal disables both, and says why. */
function RunsAsLine({ runsAs }: { runsAs: RunsAs }) {
  const { mode, refusal } = runsAs;

  return (
    <div class="mp-runs-as" data-runs-as={mode}>
      <span class="mp-strip-label">Runs as</span>
      <span class="mp-seg" role="group" aria-label="Runs as" title={refusal ?? undefined}>
        {(['structured', 'terminal'] as const).map((one) => (
          <button type="button" class={one === mode ? 'on' : ''} aria-pressed={one === mode} data-value={one} disabled={refusal !== null} onClick={() => one !== mode && runsAs.set(one)}>
            {one === 'structured' ? 'Structured' : 'Terminal'}
          </button>
        ))}
      </span>
      {refusal === null ? null : <span class="mp-runs-as-note">{refusal}</span>}
      {runsAs.note === undefined || runsAs.note === null ? null : <div class="mp-runs-as-note">{runsAs.note}</div>}
    </div>
  );
}

/** The chosen row's strip: its efforts, its speeds, and Pin or Follow. */
function Strip({ props, model, models, onChange }: { props: ModelPickerProps; model: ShownModel; models: readonly ShownModel[]; onChange: (next: ModelPreference) => void }) {
  const { value } = props;
  const ref = effective(value, props.inherited, props.scope, props.defaults).model;
  const newest = refOf(model, models);
  const pin = ref !== undefined && ref !== 'default' && 'follow' in ref ? { text: 'Pin this version', title: `Keeps ${model.label} when a newer one comes`, to: { id: model.id } as ModelRef } : null;
  const follow = ref !== undefined && ref !== 'default' && 'id' in ref && newest !== 'default' && 'follow' in newest ? { text: 'Follow the newest', title: `Moves to each newer ${model.label.replace(/ [\d.]+$/, '')} as it comes`, to: newest } : null;
  const relink = pin ?? follow;
  const set = (key: 'effort' | 'speed', level: string | undefined): void => {
    const next: ModelPreference = { ...value };

    if (level === undefined) delete next[key];
    else next[key] = level;
    onChange(next);
  };

  return (
    <div class="mp-strip">
      {model.efforts.length === 0 ? null : (
        <>
          <span class="mp-strip-label">Effort</span>
          <Segments label="Effort" items={[{ value: undefined, text: 'Default' }, ...model.efforts.map((effort) => ({ value: effort, text: effortLabel(effort), marked: effort === model.defaultEffort }))]} chosen={value.effort} onPick={(level) => set('effort', level)} />
        </>
      )}
      {model.speeds.length <= 1 || props.speeds === false ? null : (
        <>
          <span class="mp-strip-label">Speed</span>
          <Segments label="Speed" items={[{ value: undefined, text: 'Default' }, ...model.speeds.map((speed) => ({ value: speed, text: speedLabel(speed, model), marked: speed === model.defaultSpeed }))]} chosen={value.speed} onPick={(level) => set('speed', level)} />
        </>
      )}
      {relink === null ? null : (
        <button type="button" class="mp-link" title={relink.title} onClick={() => onChange({ ...value, harness: props.scope ?? effective(value, props.inherited, props.scope, props.defaults).harness!, model: relink.to })}>
          <span class={`codicon codicon-${pin === null ? 'sync' : 'pin'}`} aria-hidden="true"></span> {relink.text}
        </button>
      )}
    </div>
  );
}

/** The list: search, Recent, the inherited row, each harness's default, the models, and the footer. */
function PickerBody({ props, close }: { props: ModelPickerProps; close: () => void }) {
  const { harnesses, value, inherited, scope, manage, last } = props;
  const lastRow =
    last === undefined ? null : (
      <button type="button" class="mp-link mp-manage" data-action="mp-last" onClick={() => { close(); last.run(); }}>
        <span class={`codicon codicon-${last.icon}`} aria-hidden="true"></span> {last.label}
      </button>
    );
  const recent = props.recent;
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const otherBox = useRef<HTMLInputElement>(null);
  const offered = harnesses.filter((one) => (scope === undefined ? one.unavailable === undefined : one.id === scope));
  const shown = effective(value, inherited, scope, props.defaults);
  const current = offered.find((one) => one.id === shown.harness);
  const chosen = current?.list === null || current === undefined ? undefined : modelOf(shown.model, current.list.models);
  const groups: PickerGroup[] = pickerGroups(offered, { query, all });
  const commit = (next: ModelPreference, done = true): void => {
    props.onChange(next);
    recent?.choices.add(recent.environment, next);
    if (done) close();
  };
  const pick = (harness: string, ref: ModelRef, model: ShownModel | undefined): void => commit(picked(value, harness, ref, model));
  const chooseRow = (row: PickerRow): void => {
    const harness = rowHarness(row, shown.harness);

    if (harness === null) {
      setAsking(row.key);
      return;
    }

    const entry = row.models.find((one) => one.harness === harness)!;

    pick(harness, entry.ref, entry.model);
  };
  const isChosen = (row: PickerRow, harness: string): boolean => chosen !== undefined && shown.model !== 'default' && shown.harness === harness && row.models.some((one) => one.harness === harness && one.model.id === chosen.id);
  const recentRows = recent === undefined || query !== '' || scope !== undefined ? [] : recent.choices.list(recent.environment).filter((one) => offered.some((harness) => harness.id === one.harness));
  const named = (id: string) => offered.find((one) => one.id === id)?.mark.label ?? id;
  const unlisted = value.model !== undefined && shown.harness !== undefined && (chosen === undefined ? value.model !== 'default' : !chosen.shown && !all) ? choiceText(shown, harnesses) : null;

  if (props.readOnly !== undefined) {
    const text = choiceText(shown, harnesses);

    return (
      <div class="mp-body">
        <p class="mp-note">
          <span class="codicon codicon-info" aria-hidden="true"></span> {props.readOnly}
        </p>
        <div class="mp-row" role="menuitemradio" aria-checked="true" aria-disabled="true">
          <span class="mp-tick"><span class="codicon codicon-check" aria-hidden="true"></span></span>
          <span class="mp-name">{text.model}</span>
          {text.levels === '' ? null : <span class="mp-sub">{text.levels}</span>}
        </div>
        {props.runsAs === undefined ? null : <RunsAsLine runsAs={props.runsAs} />}
        {lastRow}
      </div>
    );
  }

  return (
    <div class="mp-body" onKeyDown={(event) => event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.closest('.mp-search') !== null && event.preventDefault()}>
      {props.note === undefined || props.note === null ? null : <div class="mp-note mp-lead">{props.note}</div>}
      {props.runsAs === undefined ? null : <RunsAsLine runsAs={props.runsAs} />}
      <label class="mp-search">
        <span class="codicon codicon-search" aria-hidden="true"></span>
        <input type="search" value={query} placeholder={scope === undefined ? 'Search models and harnesses' : `Search ${named(scope)} models`} aria-label="Search models" autocomplete="off" spellcheck={false} onInput={(event) => setQuery(event.currentTarget.value)} />
      </label>
      {recentRows.length === 0 ? null : (
        <Group head={<><span class="codicon codicon-history" aria-hidden="true"></span>Recent</>}>
          {recentRows.map((one) => {
            const text = choiceText(one, harnesses);

            return (
              <button type="button" class="mp-row" role="menuitem" data-recent="" onClick={() => commit(one)}>
                <span class="mp-tick"></span>
                <HarnessMark harness={one.harness} mark={text.harness?.mark} />
                <span class="mp-name">{text.model}</span>
                <span class="mp-sub">{[text.levels, text.harness?.mark.label].filter((part) => part !== '' && part !== undefined).join(' · ')}</span>
              </button>
            );
          })}
        </Group>
      )}
      {inherited === null || query !== '' ? null : (
        <button type="button" class="mp-row" role="menuitemradio" aria-checked={isEmpty(value)} data-inherit="" onClick={() => commit({})}>
          <span class="mp-tick">{isEmpty(value) ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
          <span class="mp-name">{inherited.label}</span>
          <span class="mp-sub">{describe(inherited.choice, harnesses, scope)}</span>
        </button>
      )}
      {query !== '' || (scope !== undefined && inherited?.choice.model === 'default') ? null : <DefaultRow offered={offered} value={value} shown={shown} scope={scope} onPick={(harness) => (scope === undefined ? commit({ harness }) : pick(harness, 'default', offered.find((one) => one.id === harness)?.list?.models.find((one) => one.isDefault)))} />}
      {unlisted === null ? null : (
        <div class="mp-row mp-unlisted" role="menuitemradio" aria-checked="true" aria-disabled="true">
          <span class="mp-tick"><span class="codicon codicon-check" aria-hidden="true"></span></span>
          <HarnessMark harness={shown.harness} mark={unlisted.harness?.mark} />
          <span class="mp-name">{unlisted.model}</span>
          {unlisted.note === null ? null : <span class="mp-sub warn">{unlisted.note}</span>}
        </div>
      )}
      {groups.map((group) => (
        <Group head={group.provider?.label ?? null} key={group.provider?.id ?? ''}>
          {group.rows.map((row) => {
            const on = row.models.find((one) => isChosen(row, one.harness));
            const entry = on ?? row.models[0]!;

            return (
              <>
                <div class={`mp-row${on === undefined ? '' : ' chosen'}`} role="menuitemradio" aria-checked={on !== undefined} tabIndex={-1} data-model={entry.model.id} onClick={() => chooseRow(row)} onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && (event.preventDefault(), chooseRow(row))}>
                  <span class="mp-tick">{on === undefined ? null : <span class="codicon codicon-check" aria-hidden="true"></span>}</span>
                  <span class="mp-name">{row.label}</span>
                  <span class="mp-sub">{rowNote(entry.model, offered.find((one) => one.id === entry.harness))}</span>
                  {scope === undefined ? (
                    <span class="mp-chips">
                      {row.models.map((one) => {
                        const harness = offered.find((candidate) => candidate.id === one.harness)!;

                        return <Chip harness={harness} on={isChosen(row, one.harness)} only={row.models.length === 1} onPick={() => pick(one.harness, one.ref, one.model)} />;
                      })}
                    </span>
                  ) : null}
                </div>
                {asking === row.key ? (
                  <p class="mp-note">
                    <span class="codicon codicon-info" aria-hidden="true"></span> {row.label} runs in {row.models.map((one) => named(one.harness)).join(' and ')}: pick one.
                  </p>
                ) : on !== undefined && current?.list != null ? (
                  <Strip props={props} model={on.model} models={current.list.models} onChange={(next) => commit(next, false)} />
                ) : null}
              </>
            );
          })}
        </Group>
      ))}
      {chosen !== undefined && shown.model === 'default' && current?.list != null ? <Strip props={props} model={chosen} models={current.list.models} onChange={(next) => commit(next, false)} /> : null}
      {groups.length === 0 && query !== '' ? <p class="mp-note">No model matches “{query}”.</p> : null}
      {offered.length === 0 ? <p class="mp-note">No harness can run here.</p> : null}
      <div class="mp-foot">
        {other === null ? (
          <button type="button" class="mp-link" disabled={shown.harness === undefined} title={shown.harness === undefined ? 'Choose a harness first' : `A model ID ${named(shown.harness)} takes, as typed`} onClick={() => setOther('')}>
            Other model ID…
          </button>
        ) : (
          <form
            class="mp-other"
            onSubmit={(event) => {
              event.preventDefault();
              if (other.trim() !== '' && shown.harness !== undefined) pick(shown.harness, { id: other.trim() }, undefined);
            }}
          >
            <input ref={otherBox} value={other} placeholder={`A ${named(shown.harness ?? '')} model ID`} aria-label="Model ID" maxLength={200} autocomplete="off" spellcheck={false} autoFocus onInput={(event) => setOther(event.currentTarget.value)} />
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
        {lastRow}
      </div>
    </div>
  );
}

/** A list group, under its heading where it has one. */
function Group({ head, children }: { head: ComponentChildren; children: ComponentChildren; key?: string }) {
  return (
    <div class="mp-group" role="group">
      {head === null ? null : <div class="menu-head mp-head">{head}</div>}
      {children}
    </div>
  );
}

/**
 * "Its own default", with a chip per harness, which chooses the harness alone so its own default model, effort and speed apply; scoped to one
 * harness, "Codex's default", the program's own default, naming its default model where the list does.
 */
function DefaultRow({ offered, value, shown, scope, onPick }: { offered: readonly PickerHarness[]; value: ModelPreference; shown: ModelPreference; scope: string | undefined; onPick: (harness: string) => void }) {
  if (scope !== undefined) {
    const on = value.model === 'default' || (value.model === undefined && shown.model === 'default');
    const harness = offered[0];

    if (harness === undefined) return null;

    const model = harness.list?.models.find((one) => one.isDefault);

    return (
      <button type="button" class="mp-row" role="menuitemradio" aria-checked={on} data-default={harness.id} onClick={() => onPick(harness.id)}>
        <span class="mp-tick">{on ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
        <span class="mp-name">{harness.mark.label}'s default</span>
        {model === undefined ? null : <span class="mp-sub">{model.label}</span>}
      </button>
    );
  }

  // A harness alone: its own default model, effort and speed, as its settings give them.
  const on = value.harness !== undefined && value.model === undefined;

  return (
    <div class="mp-row" role="presentation" data-default="">
      <span class="mp-tick">{on ? <span class="codicon codicon-check" aria-hidden="true"></span> : null}</span>
      <span class="mp-name">Its own default</span>
      <span class="mp-chips">
        {offered.map((harness) => (
          <Chip harness={harness} on={on && shown.harness === harness.id} only={offered.length === 1} onPick={() => onPick(harness.id)} />
        ))}
      </span>
    </div>
  );
}

/** A row's note: its context window and whether it is its harness's default or hidden. */
function rowNote(model: ShownModel, harness: PickerHarness | undefined): string {
  const window = model.contextWindow === undefined ? null : model.contextWindow >= 1_000_000 ? `${model.contextWindow / 1_000_000}M` : `${Math.round(model.contextWindow / 1000)}k`;

  return [window, model.isDefault && harness !== undefined ? `${harness.mark.label} default` : null, model.shown ? null : 'hidden'].filter((one) => one !== null).join(' · ');
}

/** What an inherited choice runs with, such as "Opus 5.5 · High in Claude Code"; a harness's default names its default model where the list does. */
function describe(choice: ModelPreference, harnesses: readonly PickerHarness[], scope: string | undefined): string {
  const named = choice.model === 'default' ? harnesses.find((one) => one.id === choice.harness)?.list?.models.find((one) => one.isDefault) : undefined;
  const text = named === undefined ? choiceText(choice, harnesses) : { ...choiceText(choice, harnesses), model: named.label };

  return `${text.model}${text.levels === '' ? '' : ` · ${text.levels}`}${scope === undefined && text.harness !== undefined ? ` in ${text.harness.mark.label}` : ''}`;
}
