import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { MODELS_DEFAULT_FIELDS, MODELS_FIELDS } from '@volant/domain/settings/sections';
import { ENABLED_KEY, MODELS_KEY, PATH_KEY, PROVIDERS_KEY } from '@volant/domain/harnesses/harness';
import { familyNewest, modelsShown, shownSwitches } from '@volant/domain/harnesses/models';
import { GENERATIONS, type Generations, type ShownModel } from '@volant/shared/models';
import { timeAt } from '@volant/shared/time';
import { CopyValue } from '../../dialogs/copyValue.js';
import { device } from '../../shell/deviceStorage.js';
import { HarnessMark } from '../../shell/harnessIcons.js';
import { FieldRow, inputId } from '../fieldRows.js';
import { HarnessChoiceRow, FieldRows } from '../modelRow.js';
import { type Field, type FieldView, type Section, type SectionView, declaredAt, declaredField, defaultHarness, getAt, harnessName, isObject } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { item, named, settingsPage, type SettingsPage } from '../settingsPage.js';
import type { Handlers, View } from '../settingsView.js';

/** The page of every harness; each harness's own page, `harness:<id>`, opens from it and goes back to it. */
export const HARNESSES_PAGE = 'harnesses';
const PREFIX = 'harness:';

/** What the page knows of each harness's program: the last status read, the read in flight, and its failure. */
export interface HarnessesView {
  /** The last answer, or null before the first. */
  states: HarnessState[] | null;
  /** Whether a status read or Refresh is in flight. */
  busy: boolean;
  error: string | null;
  /**
   * The harnesses a save changed a setting of that detection reads, by the `checkedAt` they had then: each shows Checking until a read gives
   * a newer result, since the server detects it again once it reads the file.
   */
  awaiting: Map<string, { checkedAt: number | null; seq: number }>;
}

export const NO_HARNESSES = (): HarnessesView => ({ states: null, busy: false, error: null, awaiting: new Map() });

/** Whether `page` is the harnesses' page or a harness's own. */
export const isHarnessPage = (page: string): boolean => page === HARNESSES_PAGE || page.startsWith(PREFIX);

/** A harness's own page. */
export const harnessPage = (id: string): string => `${PREFIX}${id}`;

const LABELS: Record<HarnessStatus, string> = { checking: 'Checking…', ready: 'Ready', 'not-found': 'Not found', outdated: 'Outdated', 'signed-out': 'Signed out', off: 'Off', error: 'Error' };

/** What a status means for starts, the status label's tooltip, where it is not plain. */
const MEANS: Partial<Record<HarnessStatus, string>> = { off: 'Not offered anywhere; its settings are kept.', 'signed-out': 'Offered with a warning; unattended starts wait.', outdated: 'Not offered for new sessions; running ones continue.' };

/** Whether a start may pick a harness of this status by hand (domain `startAllowed`'s manual rule). */
const offered = (status: HarnessStatus): boolean => status === 'ready' || status === 'signed-out' || status === 'checking';

const stateOf = (state: EditorState, id: string): HarnessState | undefined => state.harnessStatus.states?.find((one) => one.id === id);

/** Why a harness is not offered, for the status `shownStatus` gives: the draft's Off, else what detection found whatever the saved switch. */
function shownReason(state: EditorState, id: string): string | null {
  const found = stateOf(state, id);

  if (shownStatus(state, id) === 'off') return `${harnessName(state, id)} is off.`;

  return found === undefined ? null : found.detected === undefined ? found.reason : (found.detectedReason ?? null);
}

/**
 * A harness's status as the page shows it: Off while the draft's switch is off, so the card follows the switch before Save; Checking while a
 * save's change waits for detection; else what detection found, whatever the saved switch; null before the first read.
 */
export function shownStatus(state: EditorState, id: string): HarnessStatus | null {
  if (getAt(state.value ?? {}, `harnesses.${id}.${ENABLED_KEY}`) === false) return 'off';
  if (state.harnessStatus.awaiting.has(id)) return 'checking';

  const found = stateOf(state, id);

  // An environment of an earlier build gives no `detected`; its Off then reads as Checking until its switch is saved on.
  return found === undefined ? null : (found.detected ?? (found.status === 'off' ? 'checking' : found.status));
}

/** Whether the saved settings set the harness's path, as the last read says; a paired device reads no path. */
const overridden = (state: EditorState, id: string): boolean => {
  const found = stateOf(state, id);

  if (found?.override !== undefined) return found.override;

  const saved = getAt(state.config.settings.value, `harnesses.${id}.${PATH_KEY}`);

  return typeof saved === 'string' && saved.trim() !== '';
};

/**
 * A harness's declared fields on its card, in declaration order; the local-only ones (its path, Code Mode) only on this computer. Its path
 * shows the program detection found as its hint. Its Models shown maps are not fields (the Models section).
 */
function cardFields(state: EditorState, id: string): Field[] {
  const found = stateOf(state, id);
  const lookedUp = found?.path !== undefined && found.found !== null && found.found !== 'override' ? found.path : undefined;

  return (state.config.harnessSettings[id]?.fields ?? [])
    .filter((entry) => state.local || entry.advanced !== true)
    .map((entry) => declaredField(entry.key === PATH_KEY && lookedUp !== undefined ? { ...entry, hint: lookedUp } : entry, `harnesses.${id}.${entry.key}`));
}

const cardSection = (state: EditorState, id: string): Section => ({ heading: harnessName(state, id), block: 'harness', harness: id, fields: cardFields(state, id) });

function harnessSections(state: EditorState, page: string): Section[] {
  const id = named(page, PREFIX);

  if (id !== null) {
    return state.config.harnesses.includes(id) ? [cardSection(state, id)] : [];
  }

  const options = state.config.harnesses.map((harness) => ({ value: harness, label: harnessName(state, harness) }));
  const fallback = defaultHarness(state);

  return [
    { heading: '', block: 'harness-head', fields: [{ ...declaredAt(MODELS_DEFAULT_FIELDS, 'models.default', 'harness'), ...(fallback === undefined ? {} : { placeholder: fallback }), options }] },
    ...state.config.harnesses.map((harness) => cardSection(state, harness)),
    { heading: '', fields: [declaredAt(MODELS_FIELDS, 'models', 'generations')] },
  ];
}

const LEDE = 'The programs that run sessions in this environment, what Volant Code found of each, and their settings.';

export const HARNESSES: SettingsPage = {
  category: 'All projects',
  key: HARNESSES_PAGE,
  owns: ['models', 'harnesses'],
  holds: isHarnessPage,
  entry: (state) => item(state, HARNESSES_PAGE, 'Harnesses and models'),
  // Only the harnesses' page holds fields' errors, so an error on a harness's field marks its entry; each card shows its own.
  pages: () => [HARNESSES_PAGE],
  parent: (page) => (page.startsWith(PREFIX) ? HARNESSES_PAGE : null),
  sections: harnessSections,
  // A harness's page edits the same paths as the harnesses' page, so the navigation marks the entry by them; the cards' model switches have no field.
  paths: (state) => [
    ...harnessSections(state, HARNESSES_PAGE).flatMap((section) => section.fields.map((field) => field.path)),
    ...state.config.harnesses.flatMap((id) => [`harnesses.${id}.${MODELS_KEY}`, `harnesses.${id}.${PROVIDERS_KEY}`]),
  ],
  view: (state, page) => {
    const id = named(page, PREFIX);

    if (id !== null && !state.config.harnesses.includes(id)) {
      return { title: id, lede: null, buttons: [], notes: [], errors: [], message: 'This harness is no longer registered.', sections: [] };
    }

    return settingsPage(state, id === null ? 'Harnesses and models' : harnessName(state, id), harnessSections(state, page), [], [], id === null ? LEDE : null);
  },
};

/** The head of the harnesses' page: when detection last checked, Refresh, and the default harness with why it is not offered, if it is not. */
export function HarnessHead({ state, section, view, on }: { state: EditorState; section: SectionView; view: View; on: Handlers }) {
  const shown = state.harnessStatus;
  const field = section.fields[0];
  const chosen = field === undefined ? undefined : field.selected;
  const status = chosen === undefined || chosen === '' ? null : shownStatus(state, chosen);

  return (
    <>
      <Checked state={state} on={on} />
      {shown.error === null ? null : (
        <p class="settings-error" role="alert">
          {shown.error}
        </p>
      )}
      {field === undefined ? null : <HarnessChoiceRow state={state} shown={field} on={on} />}
      {chosen === undefined || status === null || offered(status) ? null : (
        <p class="settings-help settings-harness-warning-line" data-key="harness-default-warning">
          <span class="settings-harness-warning">{shownReason(state, chosen) ?? `${harnessName(state, chosen)} cannot run.`}</span>{' '}
          <button type="button" class="settings-link" onClick={() => on.navigate(harnessPage(chosen))}>
            Open its settings
          </button>
        </p>
      )}
    </>
  );
}

/** When detection last checked, with Refresh: every harness, or `harness` alone on its own page. */
function Checked({ state, harness, on }: { state: EditorState; harness?: string; on: Handlers }) {
  const shown = state.harnessStatus;
  const checked = (shown.states ?? []).filter((one) => harness === undefined || one.id === harness).map((one) => one.checkedAt).filter((at): at is number => at !== null);

  return (
    <div class="settings-row action settings-harness-checked" data-key="harness-checked">
      <span class="settings-help" aria-live="polite">
        {shown.busy ? 'Checking…' : checked.length === 0 ? 'Not checked yet.' : `Checked ${timeAt(Math.min(...checked), Date.now())}`}
      </span>
      <button
        type="button"
        class="dialog-button"
        data-tip={harness === undefined ? "Look for every harness's program again" : `Look for ${harnessName(state, harness)} again`}
        disabled={shown.busy}
        onClick={() => on.checkHarnesses(harness)}
      >
        Refresh
      </button>
    </div>
  );
}

const WHERE: Record<NonNullable<HarnessState['found']>, string> = { override: 'at your path', path: 'found on PATH', location: 'found in its usual folder' };

/** A command to run, with Copy. */
function Command({ command }: { command: string }) {
  return <CopyValue value={command} label="the command" />;
}

function Fact({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class="settings-harness-fact">
      <span class="settings-harness-fact-label">{label}</span>
      <span class="settings-harness-fact-value">{children}</span>
    </div>
  );
}

/** What detection found of a harness, as the card's rows for its status, with the commands and buttons that fix what keeps it from running. */
function Facts({ state, id, status, found }: { state: EditorState; id: string; status: HarnessStatus; found: HarnessState }) {
  const name = found.program.name;
  const onComputer = state.local ? null : <span class="settings-help">Set its path on the computer itself.</span>;
  const program = (
    <Fact label="Program">
      {found.path === undefined ? null : <span class="settings-harness-path">{found.path}</span>}
      {found.found === null ? null : <span class="settings-help">{WHERE[found.found]}</span>}
      {onComputer}
    </Fact>
  );

  switch (status) {
    case 'not-found': {
      const install = found.program.install;

      return (
        <>
          <Fact label="Program">
            <span class="settings-harness-warning">{overridden(state, id) ? (found.missing ?? 'Not found at your path.') : 'Not found on PATH or in its usual folders.'}</span>
            {onComputer}
          </Fact>
          <Fact label="Install">
            <a href={install.url} target="_blank" rel="noreferrer">
              {install.url}
            </a>
            {install.command === undefined ? null : <Command command={install.command} />}
          </Fact>
        </>
      );
    }
    case 'outdated':
      return (
        <>
          <Fact label="Version">
            <span class="settings-harness-warning">
              {found.version} is older than {found.minVersion}, which Volant Code needs.
            </span>
          </Fact>
          {found.program.update === undefined ? null : (
            <Fact label="Update">
              <Command command={found.program.update} />
            </Fact>
          )}
          {program}
        </>
      );
    case 'error':
      return (
        <>
          <Fact label="Problem">
            <span class="settings-harness-warning">{shownReason(state, id)}</span>
          </Fact>
          {program}
        </>
      );
    default: {
      const signedIn = found.signedIn ?? (found.signIn === null ? null : true);

      return (
        <>
          {program}
          <Fact label="Sign-in">
            {status === 'signed-out' ? (
              <>
                <span class="settings-harness-warning">Signed out.</span>
                {found.program.signIn === undefined ? null : <Command command={found.program.signIn} />}
              </>
            ) : signedIn === true ? (
              found.signIn === null ? 'Signed in' : `Signed in · ${found.signIn}`
            ) : (
              <span class="settings-help">{name} did not say whether it is signed in.</span>
            )}
          </Fact>
        </>
      );
    }
  }
}

/**
 * A harness's card: its mark, name, status, version and On switch, then what detection found, with the commands that install, update or sign
 * in to it, then its settings. Off shows the head alone, and a harness that cannot run shows only how to fix it; a field with an error shows
 * on either. `compact` draws the head alone, as a button to the harness's own page, as a phone lists the harnesses.
 */
export function HarnessCard({ state, section, view, on, compact }: { state: EditorState; section: SectionView; view: View; on: Handlers; compact: boolean }) {
  const id = section.harness!;
  const status = shownStatus(state, id);
  const found = stateOf(state, id);
  const enabled = section.fields.find((field) => field.field.path === `harnesses.${id}.${ENABLED_KEY}`);
  const path = section.fields.find((field) => field.field.path === `harnesses.${id}.${PATH_KEY}`);
  const settings = section.fields.filter((field) => field !== enabled && field !== path);
  const errors = section.fields.some((field) => field.errors.length > 0);
  // Off shows no settings, and a harness that cannot run only how to fix it; a field with an error shows anyway, so Save's refusal can be fixed.
  const full = status === null || status === 'ready' || status === 'signed-out' || status === 'checking';
  const shownSettings = status === 'off' || !full ? settings.filter((field) => field.errors.length > 0) : settings;
  const name = harnessName(state, id);
  const version = found?.version ?? null;
  const head = (
    <>
      <HarnessMark harness={id} mark={found?.mark} class="harness settings-harness-mark" />
      <span class="settings-harness-name">{name}</span>
      {status === null ? null : (
        <span class={`settings-harness-status ${status}`} data-tip={MEANS[status]}>
          {LABELS[status]}
        </span>
      )}
      {version === null || status === 'off' || status === 'not-found' ? null : <span class="settings-harness-version">{version}</span>}
      {errors ? <span class="settings-harness-error-mark" data-tip="A setting has an error">Error in its settings</span> : null}
    </>
  );

  if (compact) {
    return (
      <div class={`settings-harness compact${status === 'off' ? ' off' : ''}`} data-key={`harness-${id}`}>
        <button type="button" class="settings-harness-head settings-harness-open" onClick={() => on.navigate(harnessPage(id))}>
          {head}
          <span class="settings-harness-head-space"></span>
          <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
        </button>
      </div>
    );
  }

  return (
    <div class={`settings-harness${status === 'off' ? ' off' : ''}`} data-key={`harness-${id}`}>
      <div class="settings-harness-head">
        {head}
        <span class="settings-harness-head-space"></span>
        {enabled === undefined ? null : <HarnessSwitch shown={enabled} name={name} on={on} />}
      </div>
      {state.page === HARNESSES_PAGE ? null : <Checked state={state} harness={id} on={on} />}
      {state.page === HARNESSES_PAGE || state.harnessStatus.error === null ? null : (
        <p class="settings-error settings-harness-read-error" role="alert">
          {state.harnessStatus.error}
        </p>
      )}
      {enabled === undefined || enabled.errors.length === 0 ? null : (
        <div class="settings-row-errors">
          {enabled.errors.map((error) => (
            <span class="settings-field-error" role="alert">
              {error}
            </span>
          ))}
        </div>
      )}
      {status === 'off' || found === undefined || status === null || status === 'checking' ? null : (
        <div class="settings-harness-facts">
          <Facts state={state} id={id} status={status} found={found} />
        </div>
      )}
      <FieldRows state={state} fields={shownSettings} view={view} on={on} />
      {/* The path shows on any card but Off, so a harness that cannot run, or a broken path, can be fixed here. */}
      {path === undefined || (status === 'off' && path.errors.length === 0) ? null : <FieldRow field={path} view={view} on={on} />}
      {full && status !== null && found?.models !== undefined ? <Models state={state} id={id} found={found} on={on} /> : null}
    </div>
  );
}

/** The card head's On switch: the harness's `enabled` field, a label so a press on the drawn switch flips it. */
function HarnessSwitch({ shown, name, on }: { shown: FieldView; name: string; on: Handlers }) {
  const id = inputId(shown.field.path);

  return (
    <label class="settings-switch settings-harness-switch" data-path={shown.field.path} data-tip={shown.checked ? `${name} is on` : `${name} is off`}>
      <input type="checkbox" role="switch" id={id} checked={shown.checked} aria-label={`${name} on`} onChange={(event) => on.edit(shown.field, '', (event.currentTarget as HTMLInputElement).checked)} />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  );
}

/** The draft's `models.generations`, else its default. */
function generations(state: EditorState): Generations {
  const set = getAt(state.value ?? {}, 'models.generations');

  return GENERATIONS.find((one) => one === set) ?? 'newest';
}

/** A model or provider switch: a label, so a press on the drawn switch or its `children` flips it, with a touch target as the card head's On switch has. */
function ShownSwitch({ checked, label, onChange, children }: { checked: boolean; label: string; onChange: (checked: boolean) => void; children?: ComponentChildren }) {
  const control = (
    <>
      <input type="checkbox" role="switch" checked={checked} aria-label={label} onChange={(event) => onChange((event.currentTarget as HTMLInputElement).checked)} />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </>
  );

  // With text, the text is part of the label, and the switch keeps its own touch target, so its track lines up with the rows' switches.
  return children === undefined ? (
    <label class="settings-switch settings-harness-switch">{control}</label>
  ) : (
    <label class="settings-models-hide">
      {children}
      <span class="settings-switch settings-harness-switch">{control}</span>
    </label>
  );
}

function Reset({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" class="settings-link" data-tip={title} onClick={onClick}>
      Reset
    </button>
  );
}

/** This device's choice to list a harness's older generations in its card, kept per harness only while off; a view choice, not a setting. */
const SHOW_OLDER_KEY = 'volant.showOlderModels.';

/**
 * A harness's Models section: the listed models a switch can show (no alias, none not for coding or that the harness hides), as Models shown
 * decides them from the draft's switches, so a change shows before Save; grouped by model provider when the list has more than one. A list
 * whose read failed shows why; Refresh reads it again.
 */
function Models({ state, id, found, on }: { state: EditorState; id: string; found: HarnessState; on: Handlers }) {
  const list = found.models!;
  const draft = getAt(state.value ?? {}, `harnesses.${id}`);
  const switches = shownSwitches(isObject(draft) ? draft : {});
  const [hideOlder, setHideOlder] = useState(() => device.read(`${SHOW_OLDER_KEY}${id}`) === null);
  const newest = familyNewest(list.models);
  const older = (model: ShownModel): boolean => model.family !== undefined && !newest.has(model.id);
  const listed = modelsShown(list.models, switches, generations(state), found.ownProvider).filter((model) => model.rule !== 'alias' && model.rule !== 'not-coding' && model.rule !== 'harness-hidden');
  // Hide older generations leaves out each older one but one whose own switch is on, so a model turned on never disappears from the list.
  const rows = listed.filter((model) => !(hideOlder && older(model) && switches.models[model.id] !== 'shown'));
  // What each model shows without its own switch; a model's switch stores only a value that differs, so switching it back removes it.
  const inherited = new Map(modelsShown(list.models, { models: {}, providers: switches.providers }, generations(state), found.ownProvider).map((model) => [model.id, model.shown]));
  const providerLabel = (provider: string | undefined): string => list.providers.find((one) => one.id === provider)?.label ?? provider ?? 'Other';
  const grouped = list.providers.length > 1;
  const known = new Set(list.providers.map((one) => one.id));
  const groups = grouped
    ? [
        ...list.providers.map((provider) => ({ provider: provider.id as string | undefined, label: provider.label, models: rows.filter((model) => model.provider === provider.id) })),
        { provider: undefined, label: 'Other', models: rows.filter((model) => model.provider === undefined || !known.has(model.provider)) },
      ].filter((group) => group.models.length > 0)
    : [{ provider: undefined, label: '', models: rows }];

  const row = (model: ShownModel) => {
    const notes = [
      ...(model.rule === 'older' || (hideOlder && older(model)) ? ['older generation'] : []),
      ...(model.rule === 'endpoint' ? ['through your endpoint'] : []),
      ...(model.rule === 'provider' ? [`${model.shown ? 'shown' : 'hidden'} with ${providerLabel(model.provider)}`] : []),
    ];

    return (
      // Keyed by model, so a row the view hides takes its switch with it instead of another model's row taking it over, which slid that switch
      // as if its choice changed.
      <div key={model.id} class={`settings-model${model.shown ? '' : ' hidden'}`} data-model={model.id}>
        <span class="settings-model-text">
          <span class="settings-model-name">{model.label}</span>
          {notes.length === 0 ? null : <span class="settings-help settings-model-note">{notes.join(' · ')}</span>}
        </span>
        <ShownSwitch
          checked={model.shown}
          label={`Show ${model.label}`}
          onChange={(checked) => on.setShown(id, 'models', model.id, checked === inherited.get(model.id) ? null : checked ? 'shown' : 'hidden')}
        />
      </div>
    );
  };

  return (
    <div class="settings-models" data-key={`models-${id}`}>
      <div class="settings-models-head">
        <span class="settings-models-title">
          <span class="settings-models-heading">Models</span>
          <span class="settings-help">
            {rows.filter((model) => model.shown).length} of {rows.length} shown
          </span>
        </span>
        <ShownSwitch
          checked={hideOlder}
          label="Hide older generations"
          onChange={(checked) => {
            if (checked) device.remove(`${SHOW_OLDER_KEY}${id}`);
            else device.write(`${SHOW_OLDER_KEY}${id}`, '1');
            setHideOlder(checked);
          }}
        >
          <span class="settings-help">Hide older generations</span>
        </ShownSwitch>
      </div>
      {list.error === undefined ? null : (
        <p class="settings-models-error">
          <span class="settings-harness-warning" role="alert">
            {list.error}
          </span>
        </p>
      )}
      {groups.map((group) => {
        const provider = group.provider;
        const set = provider === undefined ? undefined : switches.providers[provider];

        return (
          <div key={provider ?? ''} class="settings-models-group" data-provider={provider ?? ''}>
            {group.label === '' ? null : (
              <div class="settings-model settings-model-provider">
                <span class="settings-model-text">
                  <span class="settings-model-name">{group.label}</span>
                  {set === undefined ? null : (
                    <span class="settings-help settings-model-note">
                      {set === 'shown' ? 'shown' : 'hidden'} by you ·{' '}
                      <Reset title={`Let each ${group.label} model's rule decide whether it shows`} onClick={() => on.setShown(id, 'providers', provider!, null)} />
                    </span>
                  )}
                </span>
                {provider === undefined ? null : (
                  <ShownSwitch
                    checked={set === undefined ? listed.some((model) => model.provider === provider && model.shown) : set === 'shown'}
                    label={`Show ${group.label} models`}
                    onChange={(checked) => on.setShown(id, 'providers', provider, checked ? 'shown' : 'hidden')}
                  />
                )}
              </div>
            )}
            {group.models.map(row)}
          </div>
        );
      })}
    </div>
  );
}
