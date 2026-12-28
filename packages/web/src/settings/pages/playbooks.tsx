import { playbookOptions, reportTools } from '@volant/domain/reports/reports';
import { type Json, type JsonObject, clone } from '@volant/shared/routes/settingsRoutes';
import { t } from '../../language/pageTexts.js';
import { Errors } from '../fieldRows.js';
import { type Field, SEGMENT, type Section, type SectionView, defaultHarness, fieldView, getAt, isObject, json, readField, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { autoStartAllowed } from './sessions.js';
import { type NavEntry, type PageButton, type PageView, type SettingsPage, add, fieldMessage, group, item, named, newPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';
import { modelRefOf, storedModelRef } from '@volant/shared/models';
import { canonicalReport } from '@volant/shared/reports/reportArgs';
import { PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import type { ModelPreference } from '@volant/shared/models';

/** A task playbook entry of settings.json's `playbooks` object. */
interface TaskPlaybookFields {
  kind: 'task';
  description: string;
  autoStart: boolean;
  requiresWorktree: boolean;
  /** The most of its sessions that hold a slot at once; text that is not a whole number is kept, so the server's check names the field. */
  concurrency: number | string | null;
  permissionMode: string | null;
  /** A model setting's value: an ID or `{ follow }`. */
  model: string | { follow: string } | null;
  effort: string | null;
  speed: string | null;
  reports: string[];
  approvalSends: boolean;
  /** Refuses the session's done until it reports review; only beside both reports. */
  reviewBeforeDone: boolean;
  /** Approve runs a review's prompt in a new session, not in the session that reported it; only beside review. */
  approveInNewSession: boolean;
  /** Groups the work item's changes by intent when it enters Ready for review. */
  groupChanges: boolean;
  returnOf: string[];
  template: string;
  harness: string | null;
  focus: string | null;
}

/** A triage playbook entry: the classifier's instructions, which the server reads without the task keys. */
interface TriagePlaybookFields {
  kind: 'triage';
  description: string;
  rates: boolean;
  template: string;
}

/** A playbook whose `kind`, `written`, the server does not know: its page shows the fields every playbook has, so the kind can be fixed. */
interface UnknownKindPlaybookFields {
  kind: 'unknown';
  written: string;
  description: string;
  template: string;
}

export type PlaybookFields = TaskPlaybookFields | TriagePlaybookFields | UnknownKindPlaybookFields;

export const EMPTY_PLAYBOOK: TaskPlaybookFields = { description: '', kind: 'task', autoStart: false, requiresWorktree: false, concurrency: null, permissionMode: null, model: null, effort: null, speed: null, reports: [], approvalSends: false, reviewBeforeDone: false, approveInNewSession: false, groupChanges: false, returnOf: [], template: '', harness: null, focus: null };

/** The New playbook page's namespace, name and playbook. */
export interface NewPlaybook {
  namespace: string;
  name: string;
  playbook: PlaybookFields;
}

export const emptyNewPlaybook = (): NewPlaybook => ({ namespace: '', name: '', playbook: EMPTY_PLAYBOOK });

const newPlaybookName = (draft: NewPlaybook): string => `${draft.namespace.trim()}:${draft.name.trim()}`;

/** The reports a task session can send, as checkbox labels and tooltips, in the order the page writes them. */
const REPORT_FIELDS: ReadonlyArray<{ kind: string; label: string; help: string }> = playbookOptions(reportTools());

/** The reports a task playbook can list. */
const REPORT_KINDS = REPORT_FIELDS.map((report) => report.kind);

const AUTO_START_HELP = 'Start the session after triage while its project’s auto-start is on. A ticket worked before starts only when it has activity newer than its earlier work item. When off, the work item waits in Not started for you to start it.';
const REQUIRES_WORKTREE_HELP = 'Run in the ticket’s worktree. If it has none, run the source’s worktree setup prompt first. When off, run in the folder of the ticket’s repository.';
const CONCURRENCY_HELP = 'At least 1. A start of this playbook waits as queued while this many of its sessions run, besides Settings › Sessions’ limit. Empty for no limit of its own. An approved work item’s start waits for neither.';
const FOCUS_HELP = 'The page the work item’s Read first link opens for this playbook’s work, at the earliest comment there that asks for it.';
const RETURN_OF_HELP = 'One playbook per line, such as dev:review-pr for dev:review-pr-followup. Rework also counts the ticket’s earlier work items with these playbooks.';
const APPROVAL_SENDS_HELP = 'Approve posts or pushes the session’s work. When off, you publish it yourself, such as by pasting a reply, and Approve finishes up.';
const REVIEW_BEFORE_DONE_HELP = 'The session’s done is refused until it reports review after the work item last started or reopened. Needs Done and Review.';
const APPROVE_IN_NEW_SESSION_HELP = 'Approve runs the review’s prompt in a new session, which has no memory of the one that reported it. When off, Approve sends the prompt to that session as your next message. Needs Review.';
const RATES_HELP = 'Triage stores urgency (its immediacy field) and severity, which these instructions must define. When off, it stores neither.';

/** Whether a playbook listing `reports` can ask for a review before done: it lists both. */
const gateable = (reports: readonly string[]): boolean => reports.includes('done') && reports.includes('review');

/** Every field of its kind with its value, in one order, for reading one by key and comparing playbooks. */
function playbookJson(playbook: PlaybookFields): JsonObject {
  if (playbook.kind === 'triage') {
    return { description: playbook.description, kind: playbook.kind, rates: playbook.rates, template: playbook.template };
  }

  if (playbook.kind === 'unknown') {
    return { description: playbook.description, kind: playbook.written, template: playbook.template };
  }

  return {
    description: playbook.description,
    kind: playbook.kind,
    autoStart: playbook.autoStart,
    requiresWorktree: playbook.requiresWorktree,
    concurrency: playbook.concurrency,
    permissionMode: playbook.permissionMode,
    model: playbook.model,
    effort: playbook.effort,
    speed: playbook.speed,
    reports: [...playbook.reports],
    approvalSends: playbook.approvalSends,
    reviewBeforeDone: playbook.reviewBeforeDone,
    approveInNewSession: playbook.approveInNewSession,
    groupChanges: playbook.groupChanges,
    returnOf: [...playbook.returnOf],
    focus: playbook.focus,
    harness: playbook.harness,
    template: playbook.template,
  };
}

/** Whether two playbooks have the same fields. */
const samePlaybook = (a: PlaybookFields, b: PlaybookFields | null): boolean => b !== null && JSON.stringify(playbookJson(a)) === JSON.stringify(playbookJson(b));

/** The entry the page writes: defaults left out, except `autoStart` and `requiresWorktree` on a task playbook, in `PLAYBOOK_KEYS` order. */
function playbookEntry(playbook: PlaybookFields): JsonObject {
  if (playbook.kind === 'triage') {
    return { description: playbook.description, kind: playbook.kind, ...(playbook.rates ? { rates: true } : {}), template: playbook.template };
  }

  if (playbook.kind === 'unknown') {
    return playbookJson(playbook);
  }

  return {
    description: playbook.description,
    autoStart: playbook.autoStart,
    requiresWorktree: playbook.requiresWorktree,
    ...(playbook.concurrency === null ? {} : { concurrency: playbook.concurrency }),
    ...(playbook.reports.length ? { reports: [...playbook.reports] } : {}),
    ...(playbook.approvalSends ? { approvalSends: true } : {}),
    ...(playbook.reviewBeforeDone ? { reviewBeforeDone: true } : {}),
    ...(playbook.approveInNewSession ? { approveInNewSession: true } : {}),
    ...(playbook.groupChanges ? { groupChanges: true } : {}),
    ...(playbook.returnOf.length ? { returnOf: [...playbook.returnOf] } : {}),
    ...(playbook.focus === null ? {} : { focus: playbook.focus }),
    ...(playbook.harness === null ? {} : { harness: playbook.harness }),
    ...(playbook.permissionMode === null ? {} : { permissionMode: playbook.permissionMode }),
    ...(playbook.model === null ? {} : { model: playbook.model }),
    ...(playbook.effort === null ? {} : { effort: playbook.effort }),
    ...(playbook.speed === null ? {} : { speed: playbook.speed }),
    template: playbook.template,
  };
}

/** A playbook with one field changed from its input; a field of the other kind changes nothing. */
export function applyPlaybookField(playbook: PlaybookFields, key: string, input: string, checked = false): PlaybookFields {
  switch (key) {
    case 'description':
    case 'template':
      return { ...playbook, [key]: input };
    case 'kind':
      // A playbook of the other kind keeps its description and prompt; the server reads none of the old kind's keys.
      return input === playbook.kind ? playbook : input === 'triage' ? { kind: 'triage', description: playbook.description, rates: false, template: playbook.template } : { ...EMPTY_PLAYBOOK, description: playbook.description, template: playbook.template };
  }

  if (playbook.kind === 'triage') {
    return key === 'rates' ? { ...playbook, rates: checked } : playbook;
  }

  if (playbook.kind === 'unknown') {
    return playbook;
  }

  if (key.startsWith('reports.') && REPORT_KINDS.includes(key.slice('reports.'.length))) {
    const kind = key.slice('reports.'.length);
    const listed = [...playbook.reports.filter((report) => report !== kind), ...(checked ? [kind] : [])];
    const reports = REPORT_KINDS.filter((report) => listed.includes(report));

    // The server accepts approvalSends and approveInNewSession only beside the review report, and reviewBeforeDone only beside done and
    // review, so the draft drops them with the report.
    return { ...playbook, reports, approvalSends: playbook.approvalSends && reports.includes('review'), reviewBeforeDone: playbook.reviewBeforeDone && gateable(reports), approveInNewSession: playbook.approveInNewSession && reports.includes('review') };
  }

  const orNull = (text: string): string | null => (text === '' ? null : text);

  switch (key) {
    case 'autoStart':
    case 'requiresWorktree':
    case 'approvalSends':
    case 'reviewBeforeDone':
    case 'approveInNewSession':
    case 'groupChanges':
      return { ...playbook, [key]: checked };
    case 'harness':
    case 'focus':
    case 'permissionMode':
    case 'model':
    case 'effort':
    case 'speed':
      return { ...playbook, [key]: orNull(input) };
    case 'concurrency':
      return { ...playbook, concurrency: (readField('integer', input) as number | string | undefined) ?? null };
    case 'returnOf':
      return { ...playbook, returnOf: [...new Set(input.split(/[\n,]/).map((line) => line.trim()).filter((line) => line !== ''))] };
    default:
      return playbook;
  }
}

/** A task playbook's Model and harness as its selector edits it: each field it sets. */
export function playbookChoice(playbook: PlaybookFields): ModelPreference {
  if (playbook.kind !== 'task') return {};

  const model = modelRefOf(playbook.model);

  return { ...(playbook.harness === null ? {} : { harness: playbook.harness }), ...(model === undefined ? {} : { model }), ...(playbook.effort === null ? {} : { effort: playbook.effort }), ...(playbook.speed === null ? {} : { speed: playbook.speed }) };
}

/** A task playbook with its Model and harness replaced by `choice`, a field it leaves out unset so it inherits. */
export function withPlaybookChoice(playbook: PlaybookFields, choice: ModelPreference): PlaybookFields {
  return playbook.kind !== 'task'
    ? playbook
    : { ...playbook, harness: choice.harness ?? null, model: choice.model === undefined ? null : storedModelRef(choice.model), effort: choice.effort ?? null, speed: choice.speed ?? null };
}

/** A column of a namespace's playbook table: a playbook field path, its header and tooltip, and the header it sits under. */
interface TableColumn {
  path: string;
  label: string;
  help: string;
  group: string | null;
}

interface TableCell {
  checked: boolean;
  enabled: boolean;
}

/** The checkbox columns of a namespace's playbook table: the task columns when it has a task playbook, Rates when it has a triage one. */
function tableColumns(playbooks: readonly PlaybookFields[], autoStart: boolean): TableColumn[] {
  const kinds = new Set(playbooks.map((playbook) => playbook.kind));
  const columns: TableColumn[] = [];

  if (kinds.has('task')) {
    columns.push({ path: 'autoStart', label: 'Auto-start', help: autoStart ? AUTO_START_HELP : t('settings.autoStartHeld.note'), group: 'Start' });
    columns.push({ path: 'requiresWorktree', label: 'Needs a worktree', help: REQUIRES_WORKTREE_HELP, group: 'Start' });

    for (const report of REPORT_FIELDS) {
      columns.push({ path: `reports.${report.kind}`, label: report.label, help: report.help, group: 'Reports' });

      if (report.kind === 'review') {
        columns.push({ path: 'approvalSends', label: 'Approve publishes', help: APPROVAL_SENDS_HELP, group: 'Reports' });
        columns.push({ path: 'reviewBeforeDone', label: 'Review before done', help: REVIEW_BEFORE_DONE_HELP, group: 'Reports' });
        columns.push({ path: 'approveInNewSession', label: 'Approve in a new session', help: APPROVE_IN_NEW_SESSION_HELP, group: 'Reports' });
      }
    }
  }

  if (kinds.has('triage')) {
    columns.push({ path: 'rates', label: 'Rate priority', help: RATES_HELP, group: null });
  }

  return columns;
}

/** A playbook field's value; a `reports.<kind>` field is whether a task playbook lists that report. */
function playbookFieldValue(playbook: PlaybookFields, path: string): Json | undefined {
  return path.startsWith('reports.') ? playbook.kind === 'task' && playbook.reports.includes(path.slice('reports.'.length)) : playbookJson(playbook)[path];
}

/**
 * A playbook's checkbox in a table column, or null when the column does not apply to its kind. Sends and Approve in a new session are enabled
 * only with Review, Review before done only with Done and Review, and Auto-start only while `sessions.autoStart` (`autoStart`) is on, shown
 * off otherwise.
 */
function tableCell(playbook: PlaybookFields, path: string, autoStart: boolean): TableCell | null {
  if (playbook.kind === 'triage') {
    return path === 'rates' ? { checked: playbook.rates, enabled: true } : null;
  }

  if (playbook.kind === 'unknown' || path === 'rates') {
    return null;
  }

  if (path === 'approvalSends' || path === 'approveInNewSession') {
    return { checked: playbook[path], enabled: playbook.reports.includes('review') };
  }

  if (path === 'reviewBeforeDone') {
    return { checked: playbook.reviewBeforeDone, enabled: gateable(playbook.reports) };
  }

  if (path === 'autoStart' && !autoStart) {
    return { checked: false, enabled: false };
  }

  return { checked: playbookFieldValue(playbook, path) === true, enabled: true };
}

/** The keys of a playbook entry, which the server accepts and the page has fields for, in the order it writes them. */
const PLAYBOOK_KEYS = [PROJECT_ENTRY_KEY, 'description', 'kind', 'autoStart', 'requiresWorktree', 'concurrency', 'reports', 'approvalSends', 'reviewBeforeDone', 'approveInNewSession', 'groupChanges', 'returnOf', 'focus', 'rates', 'harness', 'permissionMode', 'model', 'effort', 'speed', 'template'];

/**
 * An entry's fields, or null and why it cannot be read: it is not an object, has a key the server does not know, or a key has the wrong JSON
 * type. Absent and null keys take their defaults; a triage playbook's task keys, which the server ignores, are left out.
 */
export function readPlaybook(node: Json | undefined): { fields: PlaybookFields | null; error: string | null } {
  if (!isObject(node)) {
    return { fields: null, error: 'A playbook must be an object.' };
  }

  const unknown = Object.keys(node).filter((key) => !PLAYBOOK_KEYS.includes(key));

  if (unknown.length > 0) {
    return { fields: null, error: `Unknown keys: ${unknown.join(', ')}.` };
  }

  let error: string | null = null;
  const textOf = (key: string): string | null => {
    const value = node[key];

    if (value === undefined || value === null) {
      return null;
    }

    if (typeof value === 'string') {
      return value;
    }

    error ??= `${key} must be a string.`;
    return null;
  };
  const flag = (key: string): boolean => {
    const value = node[key];

    if (value === undefined || value === null) {
      return false;
    }

    if (typeof value === 'boolean') {
      return value;
    }

    error ??= `${key} must be true or false.`;
    return false;
  };
  const list = (key: string): string[] => {
    const value = node[key];

    if (value === undefined || value === null) {
      return [];
    }

    if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
      return value as string[];
    }

    error ??= `${key} must be a list of strings.`;
    return [];
  };
  const concurrencyOf = (): number | string | null => {
    const value = node['concurrency'];

    if (value === undefined || value === null) return null;
    if (typeof value === 'number' || typeof value === 'string') return value;
    error ??= 'concurrency must be a whole number of at least 1.';
    return null;
  };
  const modelOf = (): string | { follow: string } | null => {
    const value = node['model'];

    const ref = modelRefOf(value);

    // Empty and an older build's "default" read as unset, so a save never writes them back.
    if (value === undefined || value === null || (typeof value === 'string' && ref === undefined)) return null;
    if (typeof value === 'string') return value;

    if (ref !== undefined && 'follow' in ref) return { follow: ref.follow };
    error ??= 'model must be a model ID or {"follow": family}.';
    return null;
  };
  const kind = textOf('kind') ?? 'task';
  const task: TaskPlaybookFields = {
    kind: 'task',
    description: textOf('description') ?? '',
    autoStart: flag('autoStart'),
    requiresWorktree: flag('requiresWorktree'),
    concurrency: concurrencyOf(),
    permissionMode: textOf('permissionMode'),
    model: modelOf(),
    effort: textOf('effort'),
    speed: textOf('speed'),
    // A report listed by an earlier name, such as `approval`, reads as its current one, so a save writes that.
    reports: [...new Set(list('reports').map(canonicalReport))],
    approvalSends: flag('approvalSends'),
    reviewBeforeDone: flag('reviewBeforeDone'),
    approveInNewSession: flag('approveInNewSession'),
    groupChanges: flag('groupChanges'),
    returnOf: list('returnOf'),
    template: textOf('template') ?? '',
    harness: textOf('harness'),
    focus: textOf('focus'),
  };
  const rates = flag('rates');

  const base = { description: task.description, template: task.template };

  return error !== null ? { fields: null, error } : { fields: kind === 'task' ? task : kind === 'triage' ? { kind, ...base, rates } : { kind: 'unknown', written: kind, ...base }, error: null };
}

/** A playbook page's fields; what shows depends on its kind, its reports and its harness. */
export function playbookFields(state: EditorState, playbook: PlaybookFields): Field[] {
  const fields: Field[] = [
    { path: 'description', label: 'Description', kind: 'text', help: 'Tells triage when to choose this playbook. One line.' },
    {
      path: 'kind',
      label: 'Kind',
      kind: 'select',
      help: 'A triage playbook holds a source’s classifier instructions and is never chosen for work.',
      options: [
        { value: 'task', label: 'Task' },
        { value: 'triage', label: 'Triage' },
      ],
    },
  ];

  if (playbook.kind === 'triage') {
    fields.push({ path: 'rates', label: 'Rate priority', kind: 'boolean', help: RATES_HELP });
    fields.push({ path: 'template', label: 'Classifier instructions', kind: 'prompt', help: 'The classifier’s system prompt. {{playbooks}} inserts the task playbooks as “- name: description” lines; without it, triage appends them.' });
    return fields;
  }

  const prompt: Field = {
    path: 'template',
    label: 'Prompt',
    kind: 'prompt',
    help: `Variables: ${state.config.templateVariables.map((name) => `{{${name}}}`).join(' ')}. Volant Code adds the commands for the checked reports, with stage and link.`,
  };

  if (playbook.kind === 'unknown') {
    return [...fields, prompt];
  }

  const setting = (path: string): string | null => {
    const value = getAt(state.value ?? undefined, path);

    return typeof value === 'string' && value !== '' ? value : null;
  };
  const fallback = setting('models.default.harness') ?? defaultHarness(state) ?? '';
  const runs = playbook.harness ?? fallback;
  // The harness's own settings give the mode and model a playbook that sets none runs with; a harness the server does not offer has none.
  const declared = state.config.harnessSettings[runs];
  const modeField = declared?.fields.find((entry) => entry.key === declared.launch.permissionMode);
  const mode = (declared === undefined ? null : setting(`harnesses.${runs}.${declared.launch.permissionMode}`)) ?? (typeof modeField?.default === 'string' ? modeField.default : '');
  const modes = declared?.permissionModes ?? [];

  // Each on/off setting is a switch row with its description, as on every other page.
  fields.push({ path: 'autoStart', label: 'Auto-start', kind: 'boolean', ...(autoStartAllowed(state) ? { help: AUTO_START_HELP } : { help: t('settings.autoStartHeld.note'), disabled: true }) });
  fields.push({ path: 'requiresWorktree', label: 'Needs a worktree', kind: 'boolean', help: REQUIRES_WORKTREE_HELP });
  fields.push({ path: 'concurrency', label: 'Session concurrency', kind: 'integer', help: CONCURRENCY_HELP, hint: 'No limit' });
  fields.push(...REPORT_FIELDS.map((report): Field => ({ path: `reports.${report.kind}`, label: report.label, kind: 'boolean', help: report.help })));

  if (playbook.reports.includes('review')) {
    fields.push({ path: 'approvalSends', label: 'Approve publishes', kind: 'boolean', help: APPROVAL_SENDS_HELP });
  }

  if (gateable(playbook.reports)) {
    fields.push({ path: 'reviewBeforeDone', label: 'Review before done', kind: 'boolean', help: REVIEW_BEFORE_DONE_HELP });
  }

  if (playbook.reports.includes('review')) {
    fields.push({ path: 'approveInNewSession', label: 'Approve in a new session', kind: 'boolean', help: APPROVE_IN_NEW_SESSION_HELP });
  }

  fields.push({ path: 'groupChanges', label: 'Group changes when ready for review', kind: 'boolean', help: "When a work item on this playbook enters Ready for review, its changes are grouped by intent in the background with Settings › Triage's model, once, unless already grouped." });
  fields.push({ path: 'model', label: 'Model and harness', kind: 'model', help: 'The harness this playbook’s sessions run in, and its model, effort and speed. Each part left unset takes the harness and its choice in Models and harnesses.', companions: { harness: 'harness', effort: 'effort', speed: 'speed' } });
  // The selector's companions, which carry their errors to it.
  fields.push(...(['harness', 'effort', 'speed'] as const).map((path): Field => ({ path, label: path, kind: 'text', help: '' })));
  fields.push({
    path: 'permissionMode',
    label: 'Permission mode',
    kind: 'select',
    help: modeField?.help ?? '',
    options: withCurrent([{ value: '', label: `From Models and harnesses: ${mode}` }, ...modes.map((entry) => ({ value: entry, label: entry }))], playbook.permissionMode ?? undefined),
  });
  fields.push({ path: 'returnOf', label: 'Rework of', kind: 'list', help: RETURN_OF_HELP });
  fields.push({
    path: 'focus',
    label: 'Page to open',
    kind: 'select',
    help: FOCUS_HELP,
    options: withCurrent(
      [
        { value: '', label: 'Any page' },
        { value: 'ticket', label: 'The ticket' },
        { value: 'pr', label: 'The pull request' },
      ],
      playbook.focus ?? undefined,
    ),
  });
  fields.push(prompt);
  return fields;
}

/** A copy of `root` with a playbook entry set, or removed when `entry` is undefined; an edited entry keeps its place. */
export function withPlaybook(root: JsonObject, name: string, entry: Json | undefined): JsonObject {
  const copy = clone(root);
  const playbooks: JsonObject = isObject(copy['playbooks']) ? copy['playbooks'] : (copy['playbooks'] = {});

  if (entry === undefined) {
    delete playbooks[name];
  } else {
    playbooks[name] = clone(entry);
  }

  return copy;
}

function playbookDirty(state: EditorState, name: string): boolean {
  return state.draft !== null && json(state.playbookEntry(name)) !== json(state.fileEntry(name));
}

/** The playbooks of a namespace, sorted. */
function namespacePlaybooks(state: EditorState, space: string): string[] {
  return state.playbookNames.filter((name) => name.split(':')[0] === space);
}

/** Why the new playbook's name cannot be used, or null. */
function newNameError(state: EditorState): string | null {
  if (!SEGMENT.test(state.newPlaybook.namespace.trim()) || !SEGMENT.test(state.newPlaybook.name.trim())) {
    return 'Namespace and name must be lowercase letters, digits and hyphens.';
  }

  return state.entryError('playbooks', newPlaybookName(state.newPlaybook));
}

/** One playbook's check error at the key it names, or none: as its page lists it, without the `playbooks.<name>: ` it starts with, and as its field shows it. */
interface PlaybookIssue {
  key: string | null;
  message: string;
  field: string;
}

/** The check errors of one playbook. */
export function playbookIssues(state: EditorState, name: string): PlaybookIssue[] {
  const path = `playbooks.${name}`;
  const prefix = `${path}: `;

  return state.errors
    .filter((issue) => issue.scope === 'playbook' && (issue.path === path || issue.path.startsWith(`${path}.`)))
    .map((issue) => ({ key: issue.path === path ? null : issue.path.slice(path.length + 1), message: issue.message.startsWith(prefix) ? issue.message.slice(prefix.length) : issue.message, field: fieldMessage(issue) }));
}

/** The check errors of one playbook, as {@link playbookIssues} words them. */
function playbookErrors(state: EditorState, name: string): string[] {
  return playbookIssues(state, name).map((issue) => issue.message);
}

/** Drafts a playbook changed by `changeOf`; false when its entry cannot be read or nothing changed. */
export function setPlaybook(current: EditorState | null, name: string, changeOf: (playbook: PlaybookFields) => PlaybookFields): boolean {
  const value = current?.value ?? null;
  const playbook = current?.playbookValue(name) ?? null;

  if (current === null || value === null || playbook === null) {
    return false;
  }

  const next = changeOf(playbook);

  if (samePlaybook(next, playbook)) {
    return false;
  }

  // The entry keeps its project, which no field shows.
  const drafted = getAt(value, `playbooks.${name}`);
  const project = isObject(drafted) && typeof drafted[PROJECT_ENTRY_KEY] === 'string' ? { [PROJECT_ENTRY_KEY]: drafted[PROJECT_ENTRY_KEY] } : {};
  let entry: JsonObject = { ...project, ...playbookEntry(next) };
  const file = current.fileEntry(name);
  const onDisk = readPlaybook(file).fields;
  const fileProject = isObject(file) && typeof file[PROJECT_ENTRY_KEY] === 'string' ? { [PROJECT_ENTRY_KEY]: file[PROJECT_ENTRY_KEY] } : {};

  // Undoing an edit restores the entry as the file holds it, so the playbook is no longer marked unsaved.
  if (onDisk !== null && JSON.stringify({ ...fileProject, ...playbookEntry(onDisk) }) === JSON.stringify(entry)) {
    entry = clone(file as JsonObject);
  }

  current.setDraft(withPlaybook(value, name, entry));
  return true;
}

export const PLAYBOOKS: SettingsPage = {
  category: 'project',
  key: 'playbooks',
  holds: (page) => page === 'new-playbook' || named(page, 'playbook:') !== null || named(page, 'namespace:') !== null,
  entry: (state) => {
    const entries: NavEntry[] = state.namespaces.map((space) =>
      group(
        state,
        `namespace:${space}`,
        space,
        namespacePlaybooks(state, space).map((name) => item(state, `playbook:${name}`, name.includes(':') ? name.slice(name.indexOf(':') + 1) : name)),
        { page: `namespace:${space}`, label: `All ${space} playbooks` },
      ),
    );

    entries.push(add(state, 'New playbook', 'new-playbook'));
    return group(state, 'playbooks', t('settings.playbooks.page.label'), entries, undefined, 'playbooks');
  },
  view: (state, page) => {
    const space = named(page, 'namespace:');

    if (space !== null) {
      return namespacePage(state, space);
    }

    const name = named(page, 'playbook:');

    return name === null ? newPlaybookPage(state) : playbookPage(state, name);
  },
  dirty: (state, page) => {
    const space = named(page, 'namespace:');
    const name = named(page, 'playbook:');

    return space !== null ? namespacePlaybooks(state, space).some((one) => playbookDirty(state, one)) : name !== null && playbookDirty(state, name);
  },
  errors: (state, page) => {
    const space = named(page, 'namespace:');
    const name = named(page, 'playbook:');
    const erred = (one: string): boolean => playbookErrors(state, one).length > 0 || (state.hasPlaybook(one) && state.playbookValue(one) === null);

    return space !== null ? namespacePlaybooks(state, space).some(erred) : name !== null && erred(name);
  },
  create: (state, value) => {
    if (newNameError(state) !== null) {
      state.show('new-playbook');
      return null;
    }

    const name = newPlaybookName(state.newPlaybook);
    const entry = state.inProject(playbookEntry(state.newPlaybook.playbook));

    state.newPlaybook = emptyNewPlaybook();
    state.hold('new-playbook');
    return { value: withPlaybook(value, name, entry), page: `playbook:${name}` };
  },
  name: (state, part, text) => {
    state.newPlaybook = { ...state.newPlaybook, [part === 'namespace' ? 'namespace' : 'name']: text };
  },
};

/** A namespace's playbooks, one row each, with a checkbox per column; a null cell does not apply to the row's kind or unreadable entry. */
export interface PlaybookTable {
  columns: TableColumn[];
  rows: Array<{ name: string; label: string; description: string; cells: Array<TableCell | null>; dirty: boolean; errors: string[] }>;
}

function newPlaybookPage(state: EditorState): PageView {
  const draft = state.newPlaybook;
  const { loose, sections } = playbookSections(state, draft.playbook, []);

  return {
    ...newPage('New playbook'),
    errors: loose,
    sections,
    newName: {
      label: 'Name',
      help: 'Lowercase letters, digits and hyphens. Create adds the playbook to settings.json when you save.',
      placeholder: 'develop',
      name: draft.name,
      namespace: draft.namespace,
      namespaces: state.namespaces,
      error: state.waits('new-playbook', true) ? null : newNameError(state),
    },
  };
}

function playbookPage(state: EditorState, name: string): PageView {
  const blank = { notes: [], sections: [] };

  if (!state.hasPlaybook(name)) {
    return { title: name, lede: null, buttons: [], errors: [], message: 'This playbook no longer exists.', ...blank };
  }

  const buttons: PageButton[] = [{ command: 'delete', label: 'Remove playbook…', danger: true }];
  const issues = playbookIssues(state, name);
  const read = readPlaybook(state.playbookEntry(name));

  if (read.fields === null) {
    return { title: name, lede: null, buttons, errors: issues.length > 0 ? issues.map((issue) => issue.message) : [read.error!], message: FIX_ENTRY, ...blank };
  }

  const { loose, sections } = playbookSections(state, read.fields, issues);

  return { title: name, lede: null, buttons, notes: [], errors: loose, message: null, sections };
}

const FIX_ENTRY = 'Fix this entry in settings.json in an editor, or delete it.';

/**
 * A playbook page's sections: what it is for, when it starts, what it reports, what it runs as and its prompt, then the rarely changed kind,
 * returns and focus page under Advanced; a triage playbook's are what it is for, its instructions and its kind.
 */
function playbookPageSections(state: EditorState, playbook: PlaybookFields): Section[] {
  const fields = playbookFields(state, playbook);
  const pick = (test: (path: string) => boolean): Field[] => fields.filter((field) => test(field.path));
  const of = (...paths: string[]): Field[] => paths.flatMap((path) => fields.filter((field) => field.path === path));

  if (playbook.kind === 'triage') {
    return [
      { heading: 'About', fields: of('description', 'rates') },
      { heading: 'Classifier instructions', fields: of('template') },
      { heading: 'Advanced', advanced: true, fields: of('kind') },
    ];
  }

  return [
    { heading: 'About', fields: of('description') },
    { heading: 'Start', fields: of('autoStart', 'requiresWorktree', 'concurrency') },
    { heading: 'Review', fields: of('groupChanges') },
    { heading: 'Reports', fields: pick((path) => path.startsWith('reports.') || path === 'approvalSends' || path === 'reviewBeforeDone' || path === 'approveInNewSession') },
    { heading: 'Run as', fields: of('model', 'harness', 'effort', 'speed', 'permissionMode') },
    { heading: 'Prompt', fields: of('template') },
    { heading: 'Advanced', advanced: true, fields: of('kind', 'returnOf', 'focus') },
  ];
}

/** The errors that name no field, and the playbook's sections with the errors that name each field. */
function playbookSections(state: EditorState, playbook: PlaybookFields, issues: readonly PlaybookIssue[]): { loose: string[]; sections: SectionView[] } {
  const sections = playbookPageSections(state, playbook);
  const paths = sections.flatMap((section) => section.fields.map((field) => field.path));
  const loose = issues.filter((issue) => issue.key === null || !paths.includes(issue.key)).map((issue) => issue.message);
  const views = sections.map((section) => ({
    heading: section.heading,
    advanced: section.advanced === true,
    summary: section.fields.map((field) => field.label).join(', '),
    dimmed: false,
    fields: section.fields.map((field) => fieldView(field, playbookFieldValue(playbook, field.path), issues.filter((issue) => issue.key === field.path).map((issue) => issue.field))),
  }));

  return { loose, sections: views };
}

/** A namespace's playbooks as a table of their checkboxes, each row with its own errors. */
function namespacePage(state: EditorState, space: string): PageView {
  const names = namespacePlaybooks(state, space);
  const base = { title: `${space} playbooks`, lede: null, buttons: [], notes: [], errors: [], sections: [] };

  if (names.length === 0) {
    return { ...base, message: 'This namespace has no playbooks.' };
  }

  const playbooks = names.map((name) => ({ name, read: readPlaybook(state.playbookEntry(name)) }));
  const allowed = autoStartAllowed(state);
  const columns = tableColumns(playbooks.map((entry) => entry.read.fields).filter((fields): fields is PlaybookFields => fields !== null), allowed);
  const rows = playbooks.map((entry) => {
    const errors = playbookErrors(state, entry.name);

    return {
      name: entry.name,
      label: entry.name.slice(entry.name.indexOf(':') + 1),
      description: entry.read.fields?.description ?? '',
      cells: columns.map((column) => (entry.read.fields === null ? null : tableCell(entry.read.fields, column.path, allowed))),
      dirty: playbookDirty(state, entry.name),
      errors: errors.length === 0 && entry.read.error !== null ? [entry.read.error] : errors,
    };
  });

  return { ...base, message: null, table: { columns, rows } };
}

/** A namespace's playbooks as rows of checkboxes under grouped column headers; a row's name opens its page. */
export function Table({ table, on }: { table: PlaybookTable; on: Handlers }) {
  const groups: Array<{ group: string | null; span: number }> = [];

  for (const column of table.columns) {
    const last = groups[groups.length - 1];

    if (last !== undefined && last.group === column.group) {
      last.span++;
    } else {
      groups.push({ group: column.group, span: 1 });
    }
  }

  return (
    <div class="settings-table-scroll">
      <table class="settings-table">
        <thead>
          {table.columns.some((column) => column.group !== null) ? (
            <tr>
              <th></th>
              {groups.map((one) => (
                <th colSpan={one.span} class={one.group === null ? undefined : 'settings-table-group'}>
                  {one.group ?? ''}
                </th>
              ))}
            </tr>
          ) : null}
          <tr>
            <th class="settings-table-name">Name</th>
            {table.columns.map((column) => (
              <th data-tip={column.help}>{column.label}</th>
            ))}
          </tr>
        </thead>
        {table.rows.map((row) => (
          <tbody data-playbook={row.name}>
            <tr>
              <td class="settings-table-name">
                <button type="button" class="link" data-tip={row.description === '' ? undefined : row.description} onClick={() => on.navigate(`playbook:${row.name}`)}>
                  {row.label}
                </button>
                {row.dirty ? (
                  <span class="settings-dirty" data-tip="Unsaved changes" aria-label="Unsaved changes">
                    ●
                  </span>
                ) : null}
              </td>
              {row.cells.map((cell, index) => (
                <td>
                  {cell === null ? null : (
                    <label class="settings-box">
                      <input
                        type="checkbox"
                        aria-label={`${row.label}: ${table.columns[index]!.label}`}
                        checked={cell.checked}
                        disabled={!cell.enabled}
                        onChange={(event) => on.editCell(row.name, table.columns[index]!.path, (event.currentTarget as HTMLInputElement).checked)}
                      />
                    </label>
                  )}
                </td>
              ))}
            </tr>
            {row.errors.length === 0 ? null : (
              <tr>
                <td colSpan={table.columns.length + 1}>
                  <Errors errors={row.errors} />
                </td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
    </div>
  );
}
