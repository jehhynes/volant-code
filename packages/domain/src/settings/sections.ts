// The settings.json sections the server owns: one declaration of each key, which the server's parse and the web page's Settings
// both read. Each text is a key of the language files, which the page shows in its language. Sources' and harnesses' own keys come from their declarations (`SourcePlugin.settings.fields`, `HarnessSettings.fields`).
import { BACKGROUND_SCHEMES, SCHEME_CHOICES } from '@volant/shared/settings/backgroundScheme';
import { LANGUAGE_CHOICES } from '@volant/shared/language/language';
import type { OwnField } from '@volant/shared/settings/field';
import { DEFAULT_HOLD_KEY } from '@volant/shared/settings/keyCombo';

/** Weekday names in `Date.getDay()` order. */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_PERIODS = ['day', 'week', 'month'] as const;

export type SchedulePeriod = (typeof SCHEDULE_PERIODS)[number];

/** `models.default`'s keys. `harness`'s choices are the registered harnesses. */
export const MODELS_DEFAULT_FIELDS: readonly OwnField[] = [{ key: 'harness', label: 'settings.models.harness.label', type: 'select', help: 'settings.models.harness.help' }];

/** `ui`: how the selectors look on every device. */
export const UI_FIELDS: readonly OwnField[] = [
  {
    key: 'extremeEffort',
    label: 'settings.ui.extremeEffort.label',
    type: 'boolean',
    help: 'settings.ui.extremeEffort.help',
    default: false,
  },
];

/** `updates`: Volant Code's own. */
export const UPDATES_FIELDS: readonly OwnField[] = [
  {
    key: 'check',
    label: 'settings.updates.check.label',
    type: 'boolean',
    help: 'settings.updates.check.help',
    default: true,
  },
];

/** The `sessions` keys every harness shares; each harness declares its own under `harnesses.<id>`. */
export const SESSIONS_FIELDS: readonly OwnField[] = [
  { key: 'concurrency', label: 'settings.sessions.concurrency.label', type: 'integer', help: 'settings.sessions.concurrency.help', default: 2, min: 1, max: 10 },
  {
    key: 'autoStart',
    label: 'settings.sessions.autoStart.label',
    type: 'boolean',
    help: 'settings.sessions.autoStart.help',
    default: true,
  },
  { key: 'nodePath', label: 'settings.sessions.nodePath.label', type: 'path', help: 'settings.sessions.nodePath.help', default: 'node' },
  {
    key: 'artifactsFolder',
    label: 'settings.sessions.artifactsFolder.label',
    type: 'text',
    help: 'settings.sessions.artifactsFolder.help',
    default: '',
  },
];

export const TRIAGE_FIELDS: readonly OwnField[] = [
  { key: 'harness', label: 'settings.triage.harness.label', type: 'text', help: 'settings.triage.harness.help', default: '' },
  {
    key: 'model',
    label: 'settings.triage.model.label',
    type: 'model',
    help: 'settings.triage.model.help',
    default: '',
    companions: { harness: 'harness', effort: 'effort' },
  },
  { key: 'effort', label: 'settings.triage.effort.label', type: 'text', default: '' },
  { key: 'concurrency', label: 'settings.triage.concurrency.label', type: 'integer', help: 'settings.triage.concurrency.help', default: 2, min: 1 },
  { key: 'timeoutSeconds', label: 'settings.triage.timeoutSeconds.label', type: 'integer', help: 'settings.triage.timeoutSeconds.help', default: 180, min: 1, unit: 's' },
];

/** `web`; `allowedHosts` and `allowedLogins` also hold only host names and logins. */
export const WEB_FIELDS: readonly OwnField[] = [
  // Set only in settings.json: Settings shows no field for it.
  { key: 'port', label: 'settings.web.port.label', type: 'integer', help: 'settings.web.port.help', default: 47616, min: 0, max: 65535 },
  {
    key: 'iframeBrowser',
    label: 'settings.web.iframeBrowser.label',
    type: 'boolean',
    help: 'settings.web.iframeBrowser.help',
    default: false,
  },
  {
    key: 'allowedHosts',
    label: 'settings.web.allowedHosts.label',
    type: 'list',
    help: 'settings.web.allowedHosts.help',
  },
  {
    key: 'allowedLogins',
    label: 'settings.web.allowedLogins.label',
    type: 'list',
    help: 'settings.web.allowedLogins.help',
  },
  {
    key: 'tailscale',
    label: 'settings.web.tailscale.label',
    type: 'boolean',
    help: 'settings.web.tailscale.help',
    default: false,
  },
  {
    key: 'autoPair',
    label: 'settings.web.autoPair.label',
    type: 'boolean',
    help: 'settings.web.autoPair.help',
    default: false,
  },
  {
    key: 'messageTimes',
    label: 'settings.web.messageTimes.label',
    type: 'boolean',
    help: 'settings.web.messageTimes.help',
    default: false,
  },
  { key: 'focusMode', label: 'settings.web.focusMode.label', type: 'boolean', help: 'settings.web.focusMode.help', default: true },
  {
    key: 'dictation',
    label: 'settings.web.dictation.label',
    type: 'text',
    help: 'settings.web.dictation.help',
    default: 'browser-dictation',
  },
  {
    key: 'holdToTalk',
    label: 'settings.web.holdToTalk.label',
    type: 'boolean',
    help: 'settings.web.holdToTalk.help',
    default: false,
  },
  {
    key: 'holdToTalkKey',
    label: 'settings.web.holdToTalkKey.label',
    type: 'key',
    help: 'settings.web.holdToTalkKey.help',
    default: DEFAULT_HOLD_KEY,
  },
  {
    key: 'language',
    label: 'settings.web.language.label',
    type: 'select',
    help: 'settings.web.language.help',
    default: 'system',
    options: LANGUAGE_CHOICES,
    optionLabels: { system: 'settings.web.language.system.label', en: 'settings.web.language.en.label', 'en-XA': 'settings.web.language.pseudo.label' },
  },
];

/** `web.appearance`: the color scheme every device shows. */
export const APPEARANCE_FIELDS: readonly OwnField[] = [
  {
    key: 'scheme',
    label: 'settings.appearance.scheme.label',
    type: 'select',
    help: 'settings.appearance.scheme.help',
    default: 'system',
    options: SCHEME_CHOICES,
    optionLabels: { system: 'settings.appearance.scheme.system.label', light: 'settings.appearance.scheme.light.label', dark: 'settings.appearance.scheme.dark.label' },
  },
];

/** `web.appearance.theme.light` and `.dark`: the theme each color scheme shows by ID; empty for 2026's. */
export const THEME_FIELDS: readonly OwnField[] = BACKGROUND_SCHEMES.map((scheme) => ({
  key: scheme,
  label: scheme === 'light' ? 'settings.appearance.lightTheme.label' : 'settings.appearance.darkTheme.label',
  type: 'text',
  help: scheme === 'light' ? 'settings.appearance.lightTheme.help' : 'settings.appearance.darkTheme.help',
  default: '',
}));

/**
 * `web.background.light` and `web.background.dark`: how each color scheme's background image shows behind the page on every device. The
 * defaults keep muted text readable over a light or a dark picture (theme.test.ts); lower values show more of it.
 */
export const BACKGROUND_FIELDS: readonly OwnField[] = [
  { key: 'dim', label: 'settings.background.dim.label', type: 'integer', help: 'settings.background.dim.help', default: 60, min: 0, max: 90, unit: '%' },
  { key: 'blur', label: 'settings.background.blur.label', type: 'integer', help: 'settings.background.blur.help', default: 24, min: 0, max: 48, unit: 'px' },
];

/** A `repos` entry's keys: how work names the repository, its main checkout, and the branch its changes are compared against. */
export const REPO_FIELDS: readonly OwnField[] = [
  { key: 'name', label: 'settings.repos.name.label', type: 'text', help: 'settings.repos.name.help', hint: 'settings.repos.name.placeholder' },
  { key: 'folder', label: 'settings.repos.folder.label', type: 'text', help: 'settings.repos.folder.help', hint: 'settings.repos.folder.placeholder' },
  { key: 'base', label: 'settings.repos.base.label', type: 'text', help: 'settings.repos.base.help', hint: 'settings.repos.base.placeholder', default: '' },
  { key: 'commandFolder', label: 'settings.commandFolder.label', type: 'text', help: 'settings.commandFolder.help', hint: 'settings.commandFolder.placeholder', default: '' },
];

/**
 * The keys every source has, in the order they are checked; each source kind declares the rest. `kind` names a loaded source kind, `triagePlaybook` a triage playbook,
 * `namespace` a playbook namespace and `repository` a `repos` entry, which Settings offers as choices.
 */
export const SOURCE_FIELDS: readonly OwnField[] = [
  { key: 'repository', label: 'settings.sources.repository.label', type: 'text', help: 'settings.sources.repository.help', default: '' },
  { key: 'kind', label: 'settings.sources.kind.label', type: 'text', help: 'settings.sources.kind.help', default: '' },
  { key: 'pollIntervalSeconds', label: 'settings.sources.pollIntervalSeconds.label', type: 'integer', help: 'settings.sources.pollIntervalSeconds.help', default: 300, min: 10, unit: 's' },
  { key: 'triagePlaybook', label: 'settings.sources.triagePlaybook.label', type: 'text', default: '' },
  { key: 'setupPrompt', label: 'settings.sources.setupPrompt.label', type: 'text', help: 'settings.sources.setupPrompt.help', default: '' },
  { key: 'namespace', label: 'settings.sources.namespace.label', type: 'text', help: 'settings.sources.namespace.help', default: '' },
  {
    key: 'explorerFolders',
    label: 'settings.sources.explorerFolders.label',
    type: 'list',
    help: 'settings.sources.explorerFolders.help',
  },
];

/**
 * A schedule's keys. `day` is a weekday for a weekly schedule and a day of the month for a monthly one, so it is declared in both
 * forms; `playbook` names a task playbook and `repo` a `repos` entry, which Settings offers as choices.
 */
export const SCHEDULE_FIELDS: readonly OwnField[] = [
  { key: 'playbook', label: 'settings.schedules.playbook.label', type: 'text', help: 'settings.schedules.playbook.help' },
  { key: 'repo', label: 'settings.schedules.repo.label', type: 'text', help: 'settings.schedules.repo.help' },
  {
    key: 'every',
    label: 'settings.schedules.every.label',
    type: 'select',
    help: 'settings.schedules.every.help',
    options: SCHEDULE_PERIODS,
    optionLabels: { day: 'settings.schedules.every.day.label', week: 'settings.schedules.every.week.label', month: 'settings.schedules.every.month.label' },
  },
  {
    key: 'day',
    label: 'settings.schedules.day.label',
    type: 'select',
    // Listed from Monday, in the order people read a week.
    options: [...WEEKDAYS.slice(1), WEEKDAYS[0]],
    optionLabels: { mon: 'settings.schedules.day.mon.label', tue: 'settings.schedules.day.tue.label', wed: 'settings.schedules.day.wed.label', thu: 'settings.schedules.day.thu.label', fri: 'settings.schedules.day.fri.label', sat: 'settings.schedules.day.sat.label', sun: 'settings.schedules.day.sun.label' },
  },
  { key: 'day', label: 'settings.schedules.dayOfMonth.label', type: 'integer', help: 'settings.schedules.dayOfMonth.help', hint: 'settings.schedules.dayOfMonth.placeholder', min: 1, max: 31 },
  { key: 'at', label: 'settings.schedules.at.label', type: 'text', help: 'settings.schedules.at.help', hint: 'settings.schedules.at.placeholder' },
];
