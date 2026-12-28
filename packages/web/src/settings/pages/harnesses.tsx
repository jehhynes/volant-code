import type { PlainKey } from '@volant/shared/language/texts';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { MODELS_DEFAULT_FIELDS, UI_FIELDS } from '@volant/domain/settings/sections';
import { ENABLED_KEY, MODELS_KEY, PATH_KEY, PROVIDERS_KEY } from '@volant/domain/harnesses/harness';
import { familyNewest, modelsShown, olderModel, shownSwitches } from '@volant/domain/harnesses/models';
import type { ShownModel } from '@volant/shared/models';
import { t } from '../../language/pageTexts.js';
import { timeAt } from '../../language/pageTexts.js';
import { CopyValue } from '../../dialogs/copyValue.js';
import { device } from '../../shell/deviceStorage.js';
import { HarnessMark } from '../../shell/harnessIcons.js';
import { showWorking } from '../../shell/working.js';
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

/** The key of each status's name. */
export const STATUS_LABELS = { checking: 'settings.harness.checking.status', ready: 'settings.harness.ready.status', 'not-found': 'settings.harness.notFound.status', outdated: 'settings.harness.outdated.status', 'signed-out': 'settings.harness.signedOut.status', off: 'common.off.label', error: 'settings.harness.error.status' } as const satisfies Record<HarnessStatus, PlainKey>;

/** The key of what a status means for starts, the status label's tooltip, where it is not plain. */
const MEANS: Partial<Record<HarnessStatus, PlainKey>> = { off: 'settings.harness.off.note', 'signed-out': 'settings.harness.warned.note', outdated: 'settings.harness.notOffered.note' };

const means = (status: HarnessStatus): string | undefined => {
  const key = MEANS[status];

  return key === undefined ? undefined : t(key);
};

/** Whether a start may pick a harness of this status by hand (domain `startAllowed`'s manual rule). */
const offered = (status: HarnessStatus): boolean => status === 'ready' || status === 'signed-out' || status === 'checking';

const stateOf = (state: EditorState, id: string): HarnessState | undefined => state.harnessStatus.states?.find((one) => one.id === id);

/** Why a harness is not offered, for the status `shownStatus` gives: the draft's Off, else what detection found whatever the saved switch. */
function shownReason(state: EditorState, id: string): string | null {
  const found = stateOf(state, id);

  if (shownStatus(state, id) === 'off') return t('settings.harness.isOff.note', { name: harnessName(state, id) });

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
    { heading: '', block: 'harness-head', fields: [{ ...declaredAt(MODELS_DEFAULT_FIELDS, 'models.default', 'harness'), ...(fallback === undefined ? {} : { placeholder: fallback }), options }, declaredAt(UI_FIELDS, 'ui', 'extremeEffort')] },
    ...state.config.harnesses.map((harness) => cardSection(state, harness)),
  ];
}

export const HARNESSES: SettingsPage = {
  category: 'allProjects',
  key: HARNESSES_PAGE,
  owns: ['models', 'harnesses', 'ui'],
  holds: isHarnessPage,
  entry: (state) => item(state, HARNESSES_PAGE, t('settings.harnesses.page.label')),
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
      return { title: id, lede: null, buttons: [], notes: [], errors: [], message: t('settings.harness.gone.note'), sections: [] };
    }

    return settingsPage(state, id === null ? t('settings.harnesses.page.label') : harnessName(state, id), harnessSections(state, page), [], [], id === null ? t('settings.harnesses.page.help') : null);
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
          <span class="settings-harness-warning">{shownReason(state, chosen) ?? t('settings.harness.cannotRun.status', { name: harnessName(state, chosen) })}</span>{' '}
          <button type="button" class="settings-link" onClick={() => on.navigate(harnessPage(chosen))}>
            {t('settings.harness.openSettings.label')}
          </button>
        </p>
      )}
      <FieldRows state={state} fields={section.fields.slice(1)} view={view} on={on} />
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
        {shown.busy ? t('settings.harness.checking.status') : checked.length === 0 ? t('settings.harness.neverChecked.status') : t('settings.harness.checkedAt.status', { time: timeAt(Math.min(...checked), Date.now()) })}
      </span>
      <button
        type="button"
        class="dialog-button"
        data-tip={harness === undefined ? t('settings.harness.refreshAll.tip') : t('settings.harness.refresh.tip', { name: harnessName(state, harness) })}
        disabled={shown.busy}
        onClick={(event) => showWorking(event.currentTarget, () => on.checkHarnesses(harness))}
      >
        {t('common.refresh.label')}
      </button>
    </div>
  );
}

const WHERE = { override: 'settings.harness.atYourPath.status', path: 'settings.harness.onPath.status', location: 'settings.harness.inUsualFolder.status' } as const satisfies Record<NonNullable<HarnessState['found']>, PlainKey>;

/** A command to run, with Copy. */
function Command({ command }: { command: string }) {
  return <CopyValue value={command} label={t('settings.harness.command.label')} />;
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
  const onComputer = state.local ? null : <span class="settings-help">{t('settings.harness.setPathThere.note')}</span>;
  const program = (
    <Fact label={t('settings.harness.program.label')}>
      {found.path === undefined ? null : <span class="settings-harness-path">{found.path}</span>}
      {found.found === null ? null : <span class="settings-help">{t(WHERE[found.found])}</span>}
      {onComputer}
    </Fact>
  );

  switch (status) {
    case 'not-found': {
      const install = found.program.install;

      return (
        <>
          <Fact label={t('settings.harness.program.label')}>
            <span class="settings-harness-warning">{overridden(state, id) ? (found.missing ?? t('settings.harness.notAtPath.error')) : t('settings.harness.notOnPath.error')}</span>
            {onComputer}
          </Fact>
          <Fact label={t('settings.harness.install.label')}>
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
          <Fact label={t('settings.version.label')}>
            <span class="settings-harness-warning">
              {t('settings.harness.tooOld.error', { found: found.version ?? '', least: found.minVersion ?? '' })}
            </span>
          </Fact>
          {found.program.update === undefined ? null : (
            <Fact label={t('settings.harness.update.label')}>
              <Command command={found.program.update} />
            </Fact>
          )}
          {program}
        </>
      );
    case 'error':
      return (
        <>
          <Fact label={t('settings.harness.problem.label')}>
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
          <Fact label={t('settings.harness.signIn.label')}>
            {status === 'signed-out' ? (
              <>
                <span class="settings-harness-warning">{t('settings.harness.signedOut.error')}</span>
                {found.program.signIn === undefined ? null : <Command command={found.program.signIn} />}
              </>
            ) : signedIn === true ? (
              found.signIn === null ? t('settings.harness.signedIn.status') : t('settings.harness.signedInWith.status', { method: found.signIn })
            ) : (
              <span class="settings-help">{t('settings.harness.signInUnknown.note', { name })}</span>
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
        <span class={`settings-harness-status ${status}`} data-tip={means(status)}>
          {t(STATUS_LABELS[status])}
        </span>
      )}
      {version === null || status === 'off' || status === 'not-found' ? null : <span class="settings-harness-version">{version}</span>}
      {errors ? <span class="settings-harness-error-mark">{t('settings.harness.settingsError.status')}</span> : null}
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

/** The card head's On switch: the harness's `enabled` field, a label so a press on the drawn switch flips it, its tip the state and the field's help. */
function HarnessSwitch({ shown, name, on }: { shown: FieldView; name: string; on: Handlers }) {
  const id = inputId(shown.field.path);
  const state = shown.checked ? t('settings.device.isOn.tip', { name }) : t('settings.device.isOff.tip', { name });

  return (
    <label class="settings-switch settings-harness-switch" data-path={shown.field.path} data-tip={shown.field.help === '' ? state : `${state}. ${shown.field.help}`}>
      <input type="checkbox" role="switch" id={id} checked={shown.checked} aria-label={t('settings.harness.on.label', { name })} onChange={(event) => on.edit(shown.field, '', (event.currentTarget as HTMLInputElement).checked)} />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  );
}

/** A model or provider switch: a label, so a press on the drawn switch flips it, with a touch target as the card head's On switch has. */
function ShownSwitch({ checked, label, onChange }: { checked: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <label class="settings-switch settings-harness-switch">
      <input type="checkbox" role="switch" checked={checked} aria-label={label} onChange={(event) => onChange((event.currentTarget as HTMLInputElement).checked)} />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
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
  const older = (model: ShownModel): boolean => olderModel(model, newest);
  const listed = modelsShown(list.models, switches, found.ownProvider).filter((model) => model.rule !== 'alias' && model.rule !== 'not-coding' && model.rule !== 'harness-hidden');
  // Hidden older generations leave out each older one but one whose own switch is on, so a model turned on never disappears from the list.
  const rows = listed.filter((model) => !(hideOlder && older(model) && switches.models[model.id] !== 'shown'));
  // What each model shows without its own switch; a model's switch stores only a value that differs, so switching it back removes it.
  const inherited = new Map(modelsShown(list.models, { models: {}, providers: switches.providers }, found.ownProvider).map((model) => [model.id, model.shown]));
  const grouped = list.providers.length > 1;
  const known = new Set(list.providers.map((one) => one.id));
  const groups = grouped
    ? [
        ...list.providers.map((provider) => ({ provider: provider.id as string | undefined, label: provider.label, models: rows.filter((model) => model.provider === provider.id) })),
        { provider: undefined, label: t('settings.harness.otherModels.label'), models: rows.filter((model) => model.provider === undefined || !known.has(model.provider)) },
      ].filter((group) => group.models.length > 0)
    : [{ provider: undefined, label: '', models: rows }];

  const row = (model: ShownModel) => {
    const notes = [
      ...(model.rule === 'older' || (hideOlder && older(model)) ? [t('settings.harness.olderGeneration.label')] : []),
      ...(model.rule === 'endpoint' ? [t('settings.harness.throughEndpoint.label')] : []),
      ...(model.rule === 'other-company' ? [t('settings.harness.withHarness.label', { name: harnessName(state, id) })] : []),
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
          label={t('settings.harness.showModel.label', { model: model.label })}
          onChange={(checked) => on.setShown(id, 'models', model.id, checked === inherited.get(model.id) ? null : checked ? 'shown' : 'hidden')}
        />
      </div>
    );
  };

  return (
    <div class="settings-models" data-key={`models-${id}`}>
      <div class="settings-models-head">
        <span class="settings-models-title">
          <span class="settings-models-heading">{t('settings.harness.modelList.label')}</span>
        </span>
        <span class="settings-help">
          <button
            type="button"
            class="settings-link"
            onClick={() => {
              if (hideOlder) device.write(`${SHOW_OLDER_KEY}${id}`, '1');
              else device.remove(`${SHOW_OLDER_KEY}${id}`);
              setHideOlder(!hideOlder);
            }}
          >
            {hideOlder ? t('settings.harness.showOlder.label') : t('settings.harness.hideOlder.label')}
          </button>
        </span>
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

        return (
          <div key={provider ?? ''} class="settings-models-group" data-provider={provider ?? ''}>
            {group.label === '' ? null : (
              <div class="settings-model settings-model-provider">
                <span class="settings-model-text">
                  <span class="settings-model-name">{group.label}</span>
                </span>
              </div>
            )}
            {group.models.map(row)}
          </div>
        );
      })}
    </div>
  );
}
