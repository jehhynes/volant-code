// The settings.json sections the server owns: one declaration of each key, which the server's parse and the web page's Settings
// both read. Sources' and harnesses' own keys come from their declarations (`SourcePlugin.settings.fields`, `HarnessSettings.fields`).
import { SCHEME_CHOICES } from '@volant/shared/settings/backgroundScheme';
import type { Field } from '@volant/shared/settings/field';
import { DEFAULT_HOLD_KEY } from '@volant/shared/settings/keyCombo';

/**
 * Which surface raises needs-you alerts, so one event alerts once: `auto` the installed web page while one is open, else a system
 * notification; `web` any open web page, the installed one first, else a system notification; `system` a system notification.
 */
export const ALERT_SURFACES = ['auto', 'web', 'system'] as const;

export type AlertSurface = (typeof ALERT_SURFACES)[number];

/** Weekday names in `Date.getDay()` order. */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_PERIODS = ['day', 'week', 'month'] as const;

export type SchedulePeriod = (typeof SCHEDULE_PERIODS)[number];

/** `models.default`'s keys. `harness`'s choices are the registered harnesses. */
export const MODELS_DEFAULT_FIELDS: readonly Field[] = [{ key: 'harness', label: 'Default harness', type: 'select', help: 'The harness playbook and ad-hoc sessions run in.' }];

/** `models`' own keys besides `default`. */
export const MODELS_FIELDS: readonly Field[] = [
  {
    key: 'generations',
    label: 'Generations, for every harness',
    type: 'select',
    default: 'newest',
    options: ['newest', 'every'],
    optionLabels: { newest: 'Newest generation of each family', every: 'Every generation' },
    help: "Image models and each harness's hidden models never show. A hidden model still runs where a playbook or a default names it.",
  },
];

/** The `sessions` keys every harness shares; each harness declares its own under `harnesses.<id>`. */
export const SESSIONS_FIELDS: readonly Field[] = [
  { key: 'concurrency', label: 'Session concurrency', type: 'integer', help: '1 to 10. A start waits as queued while this many sessions run.', default: 2, min: 1, max: 10 },
  {
    key: 'autoStart',
    label: 'Auto-start',
    type: 'boolean',
    help: "Work from triage or a schedule starts by itself when its playbook says so. When off, it waits in Not started for Start. The default for a project that sets none; the switch in the list header sets the project's own.",
    default: true,
  },
  { key: 'nodePath', label: 'Node.js path', type: 'path', help: 'The Node.js that hooks and session reports run: its full path, with no spaces, when the agents’ PATH does not include it.', default: 'node' },
  { key: 'installHooks', label: 'Install hooks', type: 'boolean', help: 'Add Volant Code’s hooks to each agent’s settings, so the list shows when a session waits for you.', default: true },
  {
    key: 'artifactsFolder',
    label: 'Artifact folder',
    type: 'text',
    help: 'Where a session writes an artifact nobody gave a place, such as .wip/artifacts: relative to its working folder, or absolute; each work item writes in w<ID> under it, which ignores itself in git. Empty leaves it to the agent’s own scratch folder. Either way, an artifact lists only once a reply names it.',
    default: '',
    hint: 'Agent’s scratch folder',
  },
];

export const TRIAGE_FIELDS: readonly Field[] = [
  { key: 'harness', label: 'Harness', type: 'text', help: 'The harness triage runs in; empty for the default harness.', default: '' },
  {
    key: 'model',
    label: 'Harness and model',
    type: 'model',
    help: "The harness and model triage runs with. Left as the default, triage runs in the default harness with that harness's own default model, not its session settings.",
    default: '',
    hint: "The harness's default",
    companions: { harness: 'harness', effort: 'effort' },
  },
  { key: 'effort', label: 'Effort', type: 'text', default: '', hint: "The model's default" },
  { key: 'concurrency', label: 'Triage concurrency', type: 'integer', default: 2, min: 1 },
  { key: 'timeoutSeconds', label: 'Triage timeout', type: 'integer', help: 'A triage that takes longer fails, and its ticket waits for the next poll.', default: 180, min: 1, unit: 's' },
];

export const ALERTS_FIELDS: readonly Field[] = [
  {
    key: 'surface',
    label: 'Show alerts in',
    type: 'select',
    help: 'Where a work item that starts needing you is announced, once. A page announces only after you allow its notifications, which it asks at your first click in it.',
    default: 'auto',
    options: ALERT_SURFACES,
    optionLabels: { auto: 'Installed app, else a notification', web: 'Any open page, else a notification', system: 'Notifications only' },
  },
  { key: 'needsYouSound', label: 'Alert sound', type: 'boolean', help: 'A short sound when another work item starts needing you.', default: true },
];

/** `web`; `allowedHosts` and `allowedLogins` also hold only host names and logins. */
export const WEB_FIELDS: readonly Field[] = [
  { key: 'port', label: 'Web UI port', type: 'integer', help: 'The port the web UI is served on, read at server start; 0 serves it only on the local control port.', default: 47616, min: 0, max: 65535 },
  {
    key: 'iframeBrowser',
    label: 'Embedded browser tabs',
    type: 'boolean',
    help: 'Open links in tabs inside the page, in Chrome or Edge 145 or later with the browser extension below. Reload the page after a change.',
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
    help: 'Give a pairing code to a paired environment that asks for one of its devices, so the device signs in here without typing a code.',
    default: false,
  },
  {
    key: 'messageTimes',
    label: 'Show message times and notes',
    type: 'boolean',
    help: "Every message shows its time and its marks, such as dictated. When off, only the first message after each day's divider shows its time.",
    default: false,
  },
  { key: 'foldReplyDetails', label: 'Collapse reply details', type: 'boolean', help: "Collapse a reply's details under a fade until you open it; the newest reply shows in full.", default: false },
  {
    key: 'holdToTalk',
    label: 'Hold to talk (experimental)',
    type: 'boolean',
    help: "On a touch screen, a round mic button in the bottom right corner of the screen while the message box is hidden, as on another tab. Hold it and speak, release to send what you said to the open work item's session; slide away from it to cancel. While the message box shows, use its own mic.",
    default: false,
  },
  {
    key: 'holdToTalkKey',
    label: 'Hold to talk key',
    type: 'key',
    help: "Hold this key and speak, release to send. While the message box shows, your words go into it and release sends the box; otherwise they show on a line in the bottom right corner and go alone to the open work item's session. Esc cancels; a quick press turns dictation on or off. It does nothing while you type in another field, in a menu or dialog, or in the console. Click the field and press the keys to change it. On some Windows keyboard layouts Ctrl+Space switches the input language; choose another key if it does.",
    default: DEFAULT_HOLD_KEY,
  },
];

/** `web.appearance`: the colour scheme every device shows. */
export const APPEARANCE_FIELDS: readonly Field[] = [
  {
    key: 'scheme',
    label: 'Colour scheme',
    type: 'select',
    help: "System follows each device's light or dark setting, live.",
    default: 'system',
    options: SCHEME_CHOICES,
    optionLabels: { system: 'System', light: 'Light', dark: 'Dark' },
  },
];

/**
 * `web.background.light` and `web.background.dark`: how each colour scheme's background image shows behind the page on every device. The
 * defaults keep muted text readable over a light or a dark picture (theme.test.ts); lower values show more of it.
 */
export const BACKGROUND_FIELDS: readonly Field[] = [
  { key: 'dim', label: 'Dim', type: 'integer', help: "Fades the image towards the page's colour.", default: 60, min: 0, max: 90, unit: '%' },
  { key: 'blur', label: 'Blur', type: 'integer', help: "Softens the image's detail, so it does not compete with text.", default: 24, min: 0, max: 48, unit: 'px' },
];

/** A `repos` entry's keys: how work names the repository, its main checkout, and the branch its changes are compared against. */
export const REPO_FIELDS: readonly Field[] = [
  { key: 'name', label: 'Name', type: 'text', help: 'owner/name as the source names the repository, such as acme/app; any short name for one no source names.', hint: 'e.g. acme/app' },
  { key: 'folder', label: 'Folder', type: 'text', help: "The repository's main checkout, as an absolute path.", hint: 'e.g. D:\\git\\app' },
  { key: 'base', label: 'Base', type: 'text', help: 'The branch changes are compared against; empty for the remote\'s default branch.', hint: 'origin default', default: '' },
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
    help: "One per line, relative to the worktree, such as out/reports: folders git ignores that the Changes tab's Explore still shows, muted. .wip always shows, and so does a folder a session named an artifact in; .git and node_modules never do.",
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
    help: "Only by hand runs it only when you run it from New session's More options.",
    options: SCHEDULE_PERIODS,
    optionLabels: { '': 'Only by hand', day: 'Every day', week: 'Every week', month: 'Every month' },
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
