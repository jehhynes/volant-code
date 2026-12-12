import type { ComponentChildren } from 'preact';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { MODELS_DEFAULT_FIELDS, MODELS_FIELDS } from '@volant/domain/settings/sections';
import { EFFORT_KEY, ENABLED_KEY, MODELS_KEY, PATH_KEY, PROVIDERS_KEY, SPEED_KEY } from '@volant/domain/harnesses/harness';
import { modelsShown, shownSwitches } from '@volant/domain/harnesses/models';
import { GENERATIONS, type Generations, type HarnessModel, STANDARD_SPEED, type ShownModel } from '@volant/shared/models';
import { timeAt } from '@volant/shared/time';
import { HarnessMark } from '../../shell/harnessIcons.js';
import { FieldRow, inputId } from '../fieldRows.js';
import { type Field, type FieldOption, type FieldView, type Section, type SectionView, declaredAt, declaredField, defaultHarness, getAt, harnessName, isObject } from '../fields.js';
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
  /** Whether a status read, Refresh or Check again is in flight. */
  busy: boolean;
  error: string | null;
  /** The command Copy last put on the clipboard, and whether the browser allowed it. */
  copied: { command: string; ok: boolean } | null;
  /** The harnesses whose path field Set its path… showed. */
  pathShown: Set<string>;
  /**
   * The harnesses a save changed a setting of that detection reads, by the `checkedAt` they had then: each shows Checking until a read gives
   * a newer result, since the server detects it again once it reads the file.
   */
  awaiting: Map<string, { checkedAt: number | null; seq: number }>;
}

export const NO_HARNESSES = (): HarnessesView => ({ states: null, busy: false, error: null, copied: null, pathShown: new Set(), awaiting: new Map() });

/** Whether `page` is the harnesses' page or a harness's own. */
export const isHarnessPage = (page: string): boolean => page === HARNESSES_PAGE || page.startsWith(PREFIX);

/** A harness's own page. */
export const harnessPage = (id: string): string => `${PREFIX}${id}`;

const LABELS: Record<HarnessStatus, string> = { checking: 'Checking…', ready: 'Ready', 'not-found': 'Not found', outdated: 'Outdated', 'signed-out': 'Signed out', off: 'Off', error: 'Error' };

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
 * The choices of a harness's effort or speed: the model's default, then each one the harness's listed models take, in list order, then a value
 * the draft or the file holds that none takes, so it is not lost. None when the list offers none and none is set.
 */
function modelOptions(state: EditorState, id: string, key: string, path: string): FieldOption[] {
  const models: readonly HarnessModel[] = stateOf(state, id)?.models?.models ?? [];
  const labels = new Map<string, string>();

  for (const model of models) {
    for (const value of key === EFFORT_KEY ? model.efforts : model.speeds) {
      if (!labels.has(value)) labels.set(value, key === SPEED_KEY ? (model.speedLabels?.[value] ?? (value === STANDARD_SPEED ? 'Standard' : value)) : value);
    }
  }

  for (const set of [getAt(state.value ?? {}, path), getAt(state.config.settings.value, path)]) {
    if (typeof set === 'string' && set !== '' && !labels.has(set)) labels.set(set, set);
  }

  return labels.size === 0 ? [] : [{ value: '', label: "The model's default" }, ...[...labels].map(([value, label]) => ({ value, label }))];
}

/**
 * A harness's declared fields on its card, in declaration order; the local-only ones (its path, Code Mode) only on this computer. Effort and
 * speed are selects of what its list offers, shown only when it offers some; its Models shown maps are not fields (the Models section).
 */
function cardFields(state: EditorState, id: string): Field[] {
  return (state.config.harnessSettings[id]?.fields ?? [])
    .filter((entry) => state.local || entry.advanced !== true)
    .flatMap((entry) => {
      const path = `harnesses.${id}.${entry.key}`;
      const field = declaredField(entry, path);

      if (entry.key !== EFFORT_KEY && entry.key !== SPEED_KEY) return [field];

      const options = modelOptions(state, id, entry.key, path);

      return options.length === 0 ? [] : [{ ...field, kind: 'select' as const, options }];
    });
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

const LEDE = 'The programs that run sessions on this computer, what Volant Code found of each, and their settings.';

export const HARNESSES: SettingsPage = {
  category: 'Work',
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
  const checked = (shown.states ?? []).map((one) => one.checkedAt).filter((at): at is number => at !== null);
  const field = section.fields[0];
  const chosen = field === undefined ? undefined : field.selected;
  const status = chosen === undefined || chosen === '' ? null : shownStatus(state, chosen);

  return (
    <>
      <div class="settings-row action settings-harness-checked" data-key="harness-checked">
        <span class="settings-help" aria-live="polite">
          {shown.busy ? 'Checking…' : checked.length === 0 ? 'Not checked yet.' : `Checked ${timeAt(Math.min(...checked), Date.now())}`}
        </span>
        <button type="button" class="dialog-button secondary" title="Look for every harness's program again" disabled={shown.busy} onClick={() => on.checkHarnesses()}>
          Refresh
        </button>
      </div>
      {shown.error === null ? null : (
        <p class="settings-error" role="alert">
          {shown.error}
        </p>
      )}
      {field === undefined ? null : <FieldRow field={field} view={view} on={on} />}
      {chosen === undefined || status === null || offered(status) ? null : (
        <p class="settings-help settings-harness-warning-line" data-key="harness-default-warning">
          <span class="settings-harness-warning">{shownReason(state, chosen) ?? `${harnessName(state, chosen)} cannot run.`}</span> New sessions fall back to another harness.{' '}
          <button type="button" class="settings-link" onClick={() => on.navigate(harnessPage(chosen))}>
            Open its settings
          </button>
        </p>
      )}
    </>
  );
}

const WHERE: Record<NonNullable<HarnessState['found']>, string> = { override: 'at your path', path: 'found on PATH', location: 'found in its usual folder' };

/** A command with Copy, which says Copied, or that the browser refused. */
function Command({ command, state, on }: { command: string; state: EditorState; on: Handlers }) {
  const copied = state.harnessStatus.copied;

  return (
    <span class="settings-harness-command">
      <code>{command}</code>
      <button type="button" class="dialog-button secondary" title="Copy the command" onClick={() => on.copyCommand(command)}>
        <span aria-live="polite">{copied?.command === command && copied.ok ? 'Copied' : 'Copy'}</span>
      </button>
      {copied?.command === command && !copied.ok ? <span class="settings-field-error">The browser did not allow the clipboard. Select the command and copy it.</span> : null}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class="settings-harness-fact">
      <span class="settings-harness-fact-label">{label}</span>
      <span class="settings-harness-fact-value">{children}</span>
    </div>
  );
}

function CheckAgain({ state, id, found, on }: { state: EditorState; id: string; found: HarnessState; on: Handlers }) {
  return (
    <button type="button" class="dialog-button secondary" title={`Look for ${found.program.name} again`} disabled={state.harnessStatus.busy} onClick={() => on.checkHarnesses(id)}>
      Check again
    </button>
  );
}

const RUNS: Record<NonNullable<HarnessState['runs']>, string> = { together: 'Terminal and structured together', switch: 'Terminal or structured, chosen per session', terminal: 'Terminal only', structured: 'Structured only' };

/** What detection found of a harness, as the card's rows for its status, with the commands and buttons that fix what keeps it from running. */
function Facts({ state, id, status, found, setPath, on }: { state: EditorState; id: string; status: HarnessStatus; found: HarnessState; setPath: ComponentChildren; on: Handlers }) {
  const name = found.program.name;
  const checkAgain = <CheckAgain state={state} id={id} found={found} on={on} />;
  const program = (
    <Fact label="Program">
      {found.path === undefined ? null : <span class="settings-harness-path">{found.path}</span>}
      {found.found === null ? null : <span class="settings-help">{WHERE[found.found]}</span>}
      {state.local && found.path !== undefined && found.found !== null && found.found !== 'override' ? (
        <button type="button" class="dialog-button secondary" title="Save this path, so Volant Code runs this program even when another is found first" onClick={() => on.useHarnessPath(id, found.path!)}>
          Use this path
        </button>
      ) : null}
      {setPath}
    </Fact>
  );

  switch (status) {
    case 'not-found': {
      const install = found.program.install;

      return (
        <>
          <Fact label="Program">
            <span class="settings-harness-warning">{overridden(state, id) ? (found.missing ?? 'Not found at your path.') : 'Not found on PATH or in its usual folders.'}</span>
            {setPath}
            {checkAgain}
          </Fact>
          <Fact label="Install">
            <a href={install.url} target="_blank" rel="noreferrer">
              {install.url}
            </a>
            {install.command === undefined ? null : <Command command={install.command} state={state} on={on} />}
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
            </span>{' '}
            Not offered for new sessions; running ones continue.
          </Fact>
          <Fact label="Update">
            {found.program.update === undefined ? null : <Command command={found.program.update} state={state} on={on} />}
            {checkAgain}
          </Fact>
          {program}
        </>
      );
    case 'error':
      return (
        <>
          <Fact label="Problem">
            <span class="settings-harness-warning">{shownReason(state, id)}</span>
            {checkAgain}
          </Fact>
          {program}
        </>
      );
    default: {
      const signedIn = found.signedIn ?? (found.signIn === null ? null : true);

      return (
        <>
          {program}
          <Fact label="Version">
            {found.version}
            {found.minVersion === null ? null : <span class="settings-help">needs {found.minVersion} or later</span>}
          </Fact>
          <Fact label="Sign-in">
            {status === 'signed-out' ? (
              <>
                <span class="settings-harness-warning">Signed out.</span> Offered with a warning; unattended starts wait.
                {found.program.signIn === undefined ? null : <Command command={found.program.signIn} state={state} on={on} />}
              </>
            ) : signedIn === true ? (
              found.signIn === null ? 'Signed in' : `Signed in · ${found.signIn}`
            ) : (
              <span class="settings-help">{name} did not say whether it is signed in.</span>
            )}
          </Fact>
          {found.runs === undefined ? null : <Fact label="Runs">{RUNS[found.runs]}</Fact>}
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
  // Without a status to show where the program is, and its Set its path…, the path field shows at once.
  const pathShown = path !== undefined && (found === undefined || state.harnessStatus.pathShown.has(id) || path.text !== '' || path.errors.length > 0);
  const setPath = !state.local ? (
    <span class="settings-help">Set its path on the computer itself.</span>
  ) : path !== undefined && !pathShown ? (
    <button type="button" class="dialog-button secondary" onClick={() => on.showHarnessPath(id)}>
      Set its path…
    </button>
  ) : null;
  // Off shows no settings, and a harness that cannot run only how to fix it; a field with an error shows anyway, so Save's refusal can be fixed.
  const full = status === null || status === 'ready' || status === 'signed-out' || status === 'checking';
  const shownSettings = status === 'off' || !full ? settings.filter((field) => field.errors.length > 0) : settings;
  const name = harnessName(state, id);
  const version = found?.version ?? null;
  const head = (
    <>
      <HarnessMark harness={id} mark={found?.mark} class="harness settings-harness-mark" />
      <span class="settings-harness-name">{name}</span>
      {status === null ? null : <span class={`settings-harness-status ${status}`}>{LABELS[status]}</span>}
      {version === null || status === 'off' || status === 'not-found' ? null : <span class="settings-harness-version">{version}</span>}
      {errors ? <span class="settings-harness-error-mark" title="A setting has an error">Error in its settings</span> : null}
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
        {status === 'off' ? <span class="settings-help settings-harness-off-note">Not offered anywhere; its settings are kept.</span> : null}
        <span class="settings-harness-head-space"></span>
        {enabled === undefined ? null : <HarnessSwitch shown={enabled} name={name} on={on} />}
      </div>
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
          <Facts state={state} id={id} status={status} found={found} setPath={setPath} on={on} />
        </div>
      )}
      {path === undefined || !pathShown || (status === 'off' && path.errors.length === 0) ? null : <FieldRow field={path} view={view} on={on} />}
      {shownSettings.map((field) => (
        <FieldRow field={field} view={view} on={on} />
      ))}
      {full && status !== null && found?.models !== undefined ? <Models state={state} id={id} found={found} on={on} /> : null}
    </div>
  );
}

/** The card head's On switch: the harness's `enabled` field, a label so a press on the drawn switch flips it. */
function HarnessSwitch({ shown, name, on }: { shown: FieldView; name: string; on: Handlers }) {
  const id = inputId(shown.field.path);

  return (
    <label class="settings-switch settings-harness-switch" data-path={shown.field.path} title={shown.checked ? `${name} is on` : `${name} is off`}>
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

/** A model or provider switch: a label, so a press on the drawn switch flips it, with a touch target as the card head's On switch has. */
function ShownSwitch({ checked, label, disabled = false, onChange }: { checked: boolean; label: string; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label class="settings-switch settings-harness-switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={label} onChange={(event) => onChange((event.currentTarget as HTMLInputElement).checked)} />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  );
}

function Reset({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" class="settings-link" title={title} onClick={onClick}>
      Reset
    </button>
  );
}

/**
 * A harness's Models section: its listed models but aliases, as Models shown decides them from the draft's switches, so a change shows before
 * Save; grouped by model provider when the list has more than one. A model not for coding or that the harness hides shows its switch disabled,
 * since no switch shows it. A list whose read failed shows why, with Check again.
 */
function Models({ state, id, found, on }: { state: EditorState; id: string; found: HarnessState; on: Handlers }) {
  const list = found.models!;
  const name = harnessName(state, id);
  const draft = getAt(state.value ?? {}, `harnesses.${id}`);
  const switches = shownSwitches(isObject(draft) ? draft : {});
  const rows = modelsShown(list.models, switches, generations(state), found.ownProvider).filter((model) => model.rule !== 'alias');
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
    const eligible = model.rule !== 'not-coding' && model.rule !== 'harness-hidden';
    const notes = [
      ...(model.isDefault ? [`${name} default`] : []),
      ...(model.rule === 'older' ? ['older generation'] : []),
      ...(model.rule === 'endpoint' ? ['through your endpoint'] : []),
      ...(model.rule === 'not-coding' ? ['not for coding'] : []),
      ...(model.rule === 'harness-hidden' ? [`hidden in ${name}`] : []),
      ...(model.rule === 'provider' ? [`${model.shown ? 'shown' : 'hidden'} with ${providerLabel(model.provider)}`] : []),
      ...(model.rule === 'you' ? [`${model.shown ? 'shown' : 'hidden'} by you`] : []),
    ];

    return (
      <div class={`settings-model${model.shown ? '' : ' hidden'}`} data-model={model.id}>
        <span class="settings-model-text">
          <span class="settings-model-name">{model.label}</span>
          {notes.length === 0 ? null : (
            <span class="settings-help settings-model-note">
              {notes.join(' · ')}
              {model.rule === 'you' ? (
                <>
                  {' · '}
                  <Reset title={`Let the rules decide whether ${model.label} shows`} onClick={() => on.setShown(id, 'models', model.id, null)} />
                </>
              ) : null}
            </span>
          )}
        </span>
        <ShownSwitch checked={model.shown} label={`Show ${model.label}`} disabled={!eligible} onChange={(checked) => on.setShown(id, 'models', model.id, checked ? 'shown' : 'hidden')} />
      </div>
    );
  };

  return (
    <div class="settings-models" data-key={`models-${id}`}>
      <div class="settings-models-head">
        <span class="settings-models-heading">Models</span>
        <span class="settings-help">
          {rows.filter((model) => model.shown).length} of {rows.length} shown
        </span>
      </div>
      {list.error === undefined ? null : (
        <p class="settings-models-error">
          <span class="settings-harness-warning" role="alert">
            {list.error}
          </span>
          <CheckAgain state={state} id={id} found={found} on={on} />
        </p>
      )}
      {groups.map((group) => {
        const provider = group.provider;
        const set = provider === undefined ? undefined : switches.providers[provider];

        return (
          <div class="settings-models-group" data-provider={provider ?? ''}>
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
                    checked={set === undefined ? group.models.some((model) => model.shown) : set === 'shown'}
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
