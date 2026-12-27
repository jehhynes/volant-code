// The settings.json sections the server owns: one declaration of each key, which the server's parse and the web page's Settings
// both read. Sources' and harnesses' own keys come from their declarations (`SourcePlugin.settings.fields`, `HarnessSettings.fields`).
import { BACKGROUND_SCHEMES, SCHEME_CHOICES } from '@volant/shared/settings/backgroundScheme';
import { LANGUAGE_CHOICES, LANGUAGES } from '@volant/shared/language/language';
import type { Field } from '@volant/shared/settings/field';
import { DEFAULT_HOLD_KEY } from '@volant/shared/settings/keyCombo';

/** Weekday names in `Date.getDay()` order. */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_PERIODS = ['day', 'week', 'month'] as const;

export type SchedulePeriod = (typeof SCHEDULE_PERIODS)[number];

/** `models.default`'s keys. `harness`'s choices are the registered harnesses. */
export const MODELS_DEFAULT_FIELDS: readonly Field[] = [{ key: 'harness', label: 'Harness', type: 'select', help: 'The harness playbook and ad-hoc sessions run in.' }];

/** `ui`: how the selectors look on every device. */
export const UI_FIELDS: readonly Field[] = [
  {
    key: 'extremeEffort',
    label: 'Show extreme effort levels',
    type: 'boolean',
    help: 'Offer the effort levels above High, such as Max, in every Model and harness selector. Off by default.',
    default: false,
  },
];

/** `updates`: Volant Code's own. */
export const UPDATES_FIELDS: readonly Field[] = [
  {
    key: 'check',
    label: 'Check for updates',
    type: 'boolean',
    help: 'Asks the npm registry once a day for a newer version, which the bell then offers. It installs nothing by itself, and the request says nothing of you or your work. On by default.',
    default: true,
  },
];

/** The `sessions` keys every harness shares; each harness declares its own under `harnesses.<id>`. */
export const SESSIONS_FIELDS: readonly Field[] = [
  { key: 'concurrency', label: 'Session concurrency', type: 'integer', help: '1 to 10. A start waits as queued while this many sessions run; an approved work item’s start does not.', default: 2, min: 1, max: 10 },
  {
    key: 'autoStart',
    label: 'Auto-start',
    type: 'boolean',
    help: "Lets work from triage or a schedule start by itself on this environment, for each project and playbook that turns it on. Off, it waits in Not started, and the list header's switch hides unless another environment allows it. On by default.",
    default: true,
  },
  { key: 'nodePath', label: 'Node.js path', type: 'path', help: 'The Node.js that hooks and session reports run: its full path, with no spaces, when the agents’ PATH does not include it.', default: 'node' },
  {
    key: 'artifactsFolder',
    label: 'Artifact folder',
    type: 'text',
    help: 'Where a session writes an artifact nobody gave a place, each work item in w<ID> under it, which every session may read. Empty for ~/.volant/artifacts. A relative folder, such as .wip/artifacts, is in the session’s working folder, so only sessions in the same worktree share it.',
    default: '',
  },
];

export const TRIAGE_FIELDS: readonly Field[] = [
  { key: 'harness', label: 'Harness', type: 'text', help: 'The harness triage runs in; empty for the one in Models and harnesses.', default: '' },
  {
    key: 'model',
    label: 'Model and harness',
    type: 'model',
    help: 'The model and harness triage runs with. Each part left unset takes the harness, model and effort in Models and harnesses.',
    default: '',
    companions: { harness: 'harness', effort: 'effort' },
  },
  { key: 'effort', label: 'Effort', type: 'text', default: '' },
  { key: 'concurrency', label: 'Triage concurrency', type: 'integer', help: 'At least 1. A triage waits while this many run.', default: 2, min: 1 },
  { key: 'timeoutSeconds', label: 'Triage timeout', type: 'integer', help: 'A triage that takes longer fails, and its ticket waits for the next poll.', default: 180, min: 1, unit: 's' },
];

/** `web`; `allowedHosts` and `allowedLogins` also hold only host names and logins. */
export const WEB_FIELDS: readonly Field[] = [
  // Set only in settings.json: Settings shows no field for it.
  { key: 'port', label: 'Web UI port', type: 'integer', help: 'The port the web UI is served on, read at server start; 0 serves it only on the local control port.', default: 47616, min: 0, max: 65535 },
  {
    key: 'iframeBrowser',
    label: 'Embedded browser tabs',
    type: 'boolean',
    help: 'Open links in tabs inside the page, in Chrome or Edge 145 or later with the browser extension. Reload the page after a change.',
    default: false,
  },
  {
    key: 'allowedHosts',
    label: 'Allowed hosts',
    type: 'list',
    help: "One per line, such as pc.tailnet.ts.net: other names the page answers to. Without Tailscale they are needed; with it, this computer's name needs no line. A change that drops a device ends its streams.",
  },
  {
    key: 'allowedLogins',
    label: 'Allowed logins',
    type: 'list',
    help: "One per line, such as you@example.com: the Tailscale logins whose devices may pair; others on your tailnet are refused. With Tailscale, this computer's owner needs no line.",
  },
  {
    key: 'tailscale',
    label: 'Tailscale',
    type: 'boolean',
    help: 'Let your devices open the page through your tailnet, with tailscale serve pointing to its port; never Tailscale Funnel. Read again on each change.',
    default: false,
  },
  {
    key: 'autoPair',
    label: 'Auto pairing',
    type: 'boolean',
    help: 'Give a pairing code to any paired environment that asks for one of its devices, so the device signs in here without typing a code.',
    default: false,
  },
  {
    key: 'messageTimes',
    label: 'Show message times and notes',
    type: 'boolean',
    help: 'Every message shows its time, Copy and marks, such as dictated. When off, they show only while the message is hovered or has the focus, except under a message whose delivery is held or not confirmed.',
    default: false,
  },
  { key: 'focusMode', label: 'Focus mode', type: 'boolean', help: "Collapse each reply's details and each finished turn's updates to one line until you open them; the newest reply shows in full.", default: true },
  {
    key: 'dictation',
    label: 'Dictation',
    type: 'text',
    help: "What turns speech into words for the mics on every device: a dictation plugin that is on, or Off for no mics. A page whose environment does not run the plugin chosen shows no mics.",
    default: 'browser-dictation',
  },
  {
    key: 'holdToTalk',
    label: 'Hold to talk (experimental)',
    type: 'boolean',
    help: 'On a touch screen, a round mic in the bottom right corner while the message box is hidden: hold it and speak, release to send. Off by default.',
    default: false,
  },
  {
    key: 'holdToTalkKey',
    label: 'Hold to talk key',
    type: 'key',
    help: 'Hold it and speak, release to send; a quick press turns dictation on or off. Click the field and press the keys to change it. Ctrl+Space by default.',
    default: DEFAULT_HOLD_KEY,
  },
  {
    key: 'language',
    label: 'Language',
    type: 'select',
    help: "The language every device shows; a page changes when it reloads. System follows each browser's language.",
    default: 'system',
    options: LANGUAGE_CHOICES,
    optionLabels: { system: 'System', ...LANGUAGES },
  },
];

/** `web.appearance`: the color scheme every device shows. */
export const APPEARANCE_FIELDS: readonly Field[] = [
  {
    key: 'scheme',
    label: 'Color scheme',
    type: 'select',
    help: "System follows each device's light or dark setting, live.",
    default: 'system',
    options: SCHEME_CHOICES,
    optionLabels: { system: 'System', light: 'Light', dark: 'Dark' },
  },
];

/** `web.appearance.theme.light` and `.dark`: the theme each color scheme shows by ID; empty for 2026's. */
export const THEME_FIELDS: readonly Field[] = BACKGROUND_SCHEMES.map((scheme) => ({
  key: scheme,
  label: scheme === 'light' ? 'Light theme' : 'Dark theme',
  type: 'text',
  help: `The theme every device shows in the ${scheme} scheme: a bundled one, or a .css file in the themes folder beside settings.json, which you can edit; Reload shows an edit.`,
  default: '',
}));

/**
 * `web.background.light` and `web.background.dark`: how each color scheme's background image shows behind the page on every device. The
 * defaults keep muted text readable over a light or a dark picture (theme.test.ts); lower values show more of it.
 */
export const BACKGROUND_FIELDS: readonly Field[] = [
  { key: 'dim', label: 'Dim', type: 'integer', help: "Fades the image toward the page's color.", default: 60, min: 0, max: 90, unit: '%' },
  { key: 'blur', label: 'Blur', type: 'integer', help: "Softens the image's detail, so it does not compete with text.", default: 24, min: 0, max: 48, unit: 'px' },
];

/** The help of `commandFolder`, on a repository and on a project. */
export const COMMAND_FOLDER_HELP = 'A folder of prompt files, such as fix-bug.md or fix-bug/SKILL.md, that a session\'s message box lists when you type /.';

/** A `repos` entry's keys: how work names the repository, its main checkout, and the branch its changes are compared against. */
export const REPO_FIELDS: readonly Field[] = [
  { key: 'name', label: 'Name', type: 'text', help: 'owner/name as the source names the repository, such as acme/app; any short name for one no source names.', hint: 'e.g. acme/app' },
  { key: 'folder', label: 'Folder', type: 'text', help: "The repository's main checkout, as an absolute path.", hint: 'e.g. D:\\git\\app' },
  { key: 'base', label: 'Base', type: 'text', help: 'The branch changes are compared against; empty for the remote\'s default branch.', hint: 'origin default', default: '' },
  { key: 'commandFolder', label: 'Command folder', type: 'text', help: COMMAND_FOLDER_HELP, hint: 'none', default: '' },
];

/**
 * The keys every source has, in the order they are checked; each source kind declares the rest. `kind` names a loaded source kind, `triagePlaybook` a triage playbook,
 * `namespace` a playbook namespace and `repository` a `repos` entry, which Settings offers as choices.
 */
export const SOURCE_FIELDS: readonly Field[] = [
  { key: 'repository', label: 'Repository', type: 'text', help: 'The repository its tickets run in when they have no worktree, for a source whose tickets name none.', default: '' },
  { key: 'kind', label: 'Kind', type: 'text', help: "The plugin that reads the source. Changing it drops the old plugin's settings.", default: '' },
  { key: 'pollIntervalSeconds', label: 'Poll every', type: 'integer', help: 'At least 10.', default: 300, min: 10, unit: 's' },
  { key: 'triagePlaybook', label: 'Triage playbook', type: 'text', default: '' },
  { key: 'setupPrompt', label: 'Worktree setup prompt', type: 'text', help: 'Runs before a playbook that requires a worktree, when the ticket has none.', default: '' },
  { key: 'namespace', label: 'Namespace', type: 'text', help: 'Triage chooses among this namespace’s task playbooks.', default: '' },
  {
    key: 'explorerFolders',
    label: 'Ignored folders to show',
    type: 'list',
    help: "One per line, relative to the worktree, such as out/reports: folders git ignores whose files the Files tab still lists, muted. .wip always shows, and so does a folder a session named an artifact in; .git and node_modules never do.",
  },
];

/**
 * A schedule's keys. `day` is a weekday for a weekly schedule and a day of the month for a monthly one, so it is declared in both
 * forms; `playbook` names a task playbook and `repo` a `repos` entry, which Settings offers as choices.
 */
export const SCHEDULE_FIELDS: readonly Field[] = [
  { key: 'playbook', label: 'Playbook', type: 'text', help: 'The task playbook each run starts. It cannot need a worktree.' },
  { key: 'repo', label: 'Repository', type: 'text', help: 'The repository its sessions run in.' },
  {
    key: 'every',
    label: 'Runs',
    type: 'select',
    help: 'A schedule without a period does not run.',
    options: SCHEDULE_PERIODS,
    optionLabels: { day: 'Every day', week: 'Every week', month: 'Every month' },
  },
  {
    key: 'day',
    label: 'Day',
    type: 'select',
    // Listed from Monday, in the order people read a week.
    options: [...WEEKDAYS.slice(1), WEEKDAYS[0]],
    optionLabels: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' },
  },
  { key: 'day', label: 'Day of the month', type: 'integer', help: '1 to 31. A month without that day runs on its last day.', hint: 'e.g. 1', min: 1, max: 31 },
  { key: 'at', label: 'Time', type: 'text', help: 'Local time, 24-hour. A run missed while the server was stopped starts once when it starts again.', hint: 'e.g. 09:00' },
];
