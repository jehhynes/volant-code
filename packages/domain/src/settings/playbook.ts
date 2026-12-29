import { t } from '@volant/shared/language/serverTexts';
import { playbookOptions, reportTools } from '../reports/reports.js';
import type { HarnessDeclarations } from '../contract/harness.js';
import type { PermissionMode, Harness } from '../model.js';
import { builtInSource } from '../sources/builtInSources.js';
import type { Issue } from '@volant/shared/settings/issue';
import { canonicalReport } from '@volant/shared/reports/reportArgs';
import { modelRefOf } from '@volant/shared/models';
import type { ModelRef } from '@volant/shared/models';
import { FOCUS_PAGES, type FocusPage } from '../contract/source.js';

/** The reports a task playbook can offer its session; stage and link are always offered. */
export const PLAYBOOK_REPORTS: readonly string[] = playbookOptions(reportTools()).map((option) => option.kind);

/** The fields both kinds have. */
interface PlaybookBase {
  /** `<namespace>:<name>`, its key under `playbooks` in settings.json. */
  name: string;
  description: string;
  /** A task playbook's prompt, or a triage playbook's classifier instructions. */
  template: string;
  /** The key of the project it belongs to, as settings.json names it (`projectKey`); left out of one built by hand, which every project may run. */
  project?: string;
}

/** A playbook triage chooses for work, which its sessions run. */
export interface TaskPlaybook extends PlaybookBase {
  kind: 'task';
  autoStart: boolean;
  requiresWorktree: boolean;
  /** The harness its sessions run in; null takes `models.default.harness`. */
  harness: Harness | null;
  /** Null takes the harness's `sessions` setting. */
  permissionMode: PermissionMode | null;
  /** Null takes the harness's own setting. */
  model: ModelRef | null;
  /** The model's effort and speed; null takes the harness's own. */
  effort: string | null;
  speed: string | null;
  /** Empty by default: the session's turn then ends finished, in Ready for review. */
  reports: string[];
  /** Approve sends the session's work, such as posting a reply or pushing a branch; the list marks the approval row `send`, else `review`. */
  approvalSends: boolean;
  /** Refuses the session's `done` until it reports `review` (`reviewGate`); left out while off, the default. */
  reviewBeforeDone?: true;
  /** Approve runs the review's prompt in a new task session (`approveInNewSession`), not as the operator's next message to the session that reported it; left out while off, the default. */
  approveInNewSession?: true;
  /** Playbooks whose work this one's work comes back to, such as `dev:review-pr` for `dev:review-pr-followup`; Rework counts them too. */
  returnOf: string[];
  /** The page its focus must be on; null lets triage choose any page or comment. */
  focus: FocusPage | null;
  /** Groups the work item's changes by intent when it enters Ready for review (`groupChanges`); left out while off, the default. */
  groupChanges?: true;
  /** The most of its sessions that hold a slot at once, besides `sessions.concurrency`; left out for no limit of its own. */
  concurrency?: number;
}

/** A source's classifier instructions, never chosen for work. */
export interface TriagePlaybook extends PlaybookBase {
  kind: 'triage';
  /** The classifier rates immediacy and severity; without it, triage stores neither. */
  rates: boolean;
}

export type Playbook = TaskPlaybook | TriagePlaybook;

export interface PlaybookError {
  /** The key under `playbooks`, which may not be a valid playbook name. */
  name: string;
  error: string;
}

/** A playbook, or why it is invalid and the key of the entry that is, such as `template`, where one is. */
export type PlaybookResult = { playbook: Playbook; warnings?: Issue[] } | { error: string; key?: string };

const SEGMENT = /^[a-z0-9][a-z0-9-]*$/;
/** The key that names an entry's project, settings' `PROJECT_ENTRY_KEY`. */
const PROJECT_KEY_FIELD = 'projectKey';
const TASK_KEYS = ['autoStart', 'requiresWorktree', 'harness', 'permissionMode', 'model', 'effort', 'speed', 'reports', 'approvalSends', 'reviewBeforeDone', 'approveInNewSession', 'returnOf', 'focus', 'groupChanges', 'concurrency'];
// `projectKey` is checked with the file's other entries (`parseSettings`).
const KEYS = ['description', 'kind', 'rates', 'template', PROJECT_KEY_FIELD, ...TASK_KEYS];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flag(entry: Json, key: string): boolean | { error: string; key: string } {
  const value = entry[key] ?? false;

  return typeof value === 'boolean' ? value : { error: t('settings.check.boolean.error', { field: key }), key };
}

function text(entry: Json, key: string): string | null | { error: string; key: string } {
  const value = entry[key] ?? null;

  return value === null || typeof value === 'string' ? value : { error: t('settings.check.string.error', { field: key }), key };
}

function list(entry: Json, key: string): string[] | { error: string; key: string } {
  const value = entry[key] ?? [];

  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : { error: t('settings.check.strings.error', { field: key }), key };
}

/**
 * Parses one entry under `playbooks` in settings.json. `name` is its key, `<namespace>:<name>`. `harnesses` are those it may name;
 * `defaultHarness` is `models.default.harness`, the harness of a playbook that names none, whose permission mode must suit it.
 */
export function parsePlaybook(name: string, value: unknown, harnesses: HarnessDeclarations, defaultHarness: Harness = harnesses[0]?.[0] ?? ''): PlaybookResult {
  if (!isPlaybookName(name)) {
    return { error: t('settings.check.playbook.name.error') };
  }

  if (!isObject(value)) {
    return { error: t('settings.check.playbook.object.error') };
  }

  const unknown = Object.keys(value).filter((key) => !KEYS.includes(key));

  if (unknown.length > 0) {
    return { error: t('settings.check.playbook.unknownKeys.error', { keys: unknown.join(', ') }) };
  }

  const strings = Object.fromEntries(['description', 'kind', 'harness', 'permissionMode', 'focus', 'template', 'effort', 'speed'].map((key) => [key, text(value, key)]));
  // "default", which older builds wrote for the harness's own model, reads as unset, as an empty one does.
  const named = value['model'] !== undefined && value['model'] !== null && value['model'] !== '' && value['model'] !== 'default';
  const model = named ? modelRefOf(value['model']) : undefined;

  if (named && (model === undefined || (typeof value['model'] === 'string' && value['model'].length > 200))) {
    return { error: t('settings.check.playbook.model.error'), key: 'model' };
  }

  const flags = Object.fromEntries(['autoStart', 'requiresWorktree', 'rates', 'approvalSends', 'reviewBeforeDone', 'approveInNewSession', 'groupChanges'].map((key) => [key, flag(value, key)]));
  const lists = Object.fromEntries(['reports', 'returnOf'].map((key) => [key, list(value, key)]));
  const invalid = [...Object.values(strings), ...Object.values(flags), ...Object.values(lists)].find((field) => field !== null && typeof field === 'object' && 'error' in field);

  if (invalid !== undefined) {
    return invalid as { error: string; key: string };
  }

  const description = strings['description'] as string | null;
  const kind = (strings['kind'] as string | null) ?? 'task';
  const harness = strings['harness'] as string | null;
  const permissionMode = strings['permissionMode'] as string | null;
  const focus = strings['focus'] as string | null;
  const template = (strings['template'] as string | null) ?? '';
  const [autoStart, requiresWorktree, rates, approvalSends, reviewBeforeDone, approveInNewSession, groupChanges] = ['autoStart', 'requiresWorktree', 'rates', 'approvalSends', 'reviewBeforeDone', 'approveInNewSession', 'groupChanges'].map((key) => flags[key] as boolean) as [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
  const listed = lists['reports'] as string[];
  // A report listed by an earlier name, such as `approval`, reads as its current one, which a save writes.
  const reports = [...new Set(listed.map(canonicalReport))];
  const renamed = [...new Set(listed.filter((entry) => canonicalReport(entry) !== entry))];

  if (description === null || description === '') {
    return { error: t('settings.check.playbook.noDescription.error'), key: 'description' };
  }

  if (/[\r\n]/.test(description)) {
    return { error: t('settings.check.playbook.oneLine.error'), key: 'description' };
  }

  if (kind !== 'task' && kind !== 'triage') {
    return { error: t('settings.check.playbook.kind.error'), key: 'kind' };
  }

  if (kind === 'task' && rates) {
    return { error: t('settings.check.playbook.rates.error'), key: 'rates' };
  }

  const ids = harnesses.map(([id]) => id);

  if (harness !== null && !ids.includes(harness)) {
    return { error: t('settings.check.playbook.harness.error', { choices: ids.join(', ') }), key: 'harness' };
  }

  const modes = [...new Set(harnesses.flatMap(([, declared]) => declared.settings.permissionModes))];

  if (permissionMode !== null && !modes.includes(permissionMode)) {
    return { error: t('settings.check.playbook.permissionMode.error', { choices: modes.join(', ') }), key: 'permissionMode' };
  }

  const runs = harnesses.find(([id]) => id === (harness ?? defaultHarness))?.[1];

  if (runs !== undefined && kind === 'task' && permissionMode !== null && !runs.settings.permissionModes.includes(permissionMode)) {
    const own = runs.settings.permissionModes.join(', ');

    return {
      error: harness === null ? t('settings.check.playbook.modeInherited.error', { harness: runs.label, choices: own }) : t('settings.check.playbook.modeOwn.error', { harness: runs.label, choices: own }),
    };
  }

  const unknownReports = reports.filter((entry) => !PLAYBOOK_REPORTS.includes(entry));

  if (unknownReports.length > 0) {
    return { error: t('settings.check.playbook.reports.error', { choices: PLAYBOOK_REPORTS.join(', '), unknown: unknownReports.join(', ') }), key: 'reports' };
  }

  if (kind === 'triage' && reports.length > 0) {
    return { error: t('settings.check.playbook.reportsTask.error'), key: 'reports' };
  }

  if (approvalSends && !reports.includes('review')) {
    return { error: t('settings.check.playbook.approvalSends.error'), key: 'approvalSends' };
  }

  if (approveInNewSession && !reports.includes('review')) {
    return { error: t('settings.check.playbook.approveInNew.error'), key: 'approveInNewSession' };
  }

  if (reviewBeforeDone && !(reports.includes('done') && reports.includes('review'))) {
    return { error: t('settings.check.playbook.reviewBeforeDone.error'), key: 'reviewBeforeDone' };
  }

  const returnOf = [...new Set(lists['returnOf'] as string[])];
  const badReturnOf = returnOf.filter((entry) => !isPlaybookName(entry) || entry === name);

  if (badReturnOf.length > 0) {
    return { error: t('settings.check.playbook.returnOf.error', { names: badReturnOf.join(', ') }), key: 'returnOf' };
  }

  if (kind === 'triage' && returnOf.length > 0) {
    return { error: t('settings.check.playbook.returnOfTask.error'), key: 'returnOf' };
  }

  if (focus !== null && !(FOCUS_PAGES as readonly string[]).includes(focus)) {
    return { error: t('settings.check.playbook.focus.error', { choices: FOCUS_PAGES.join(', ') }), key: 'focus' };
  }

  if (kind === 'triage' && focus !== null) {
    return { error: t('settings.check.playbook.focusTask.error'), key: 'focus' };
  }

  const concurrency = value['concurrency'] ?? null;

  if (concurrency !== null && !(Number.isSafeInteger(concurrency) && (concurrency as number) >= 1)) {
    return { error: t('settings.check.playbook.concurrency.error'), key: 'concurrency' };
  }

  if (template.trim() === '') {
    return { error: t('settings.check.playbook.noPrompt.error'), key: 'template' };
  }

  if (kind === 'triage') {
    const warnings = TASK_KEYS.filter((key) => Object.hasOwn(value, key)).map((key): Issue => {
      const path = `playbooks.${name}.${key}`;

      return { path, message: t('settings.check.playbook.ignored.note', { path }), scope: 'warning' };
    });

    return { playbook: { name, description, kind, rates, template }, ...(warnings.length > 0 ? { warnings } : {}) };
  }

  const reportsPath = `playbooks.${name}.reports`;
  const warnings = renamed.map((entry): Issue => ({ path: reportsPath, message: t('settings.check.playbook.renamedReport.note', { path: reportsPath, was: entry, name: canonicalReport(entry) }), scope: 'warning' }));

  return {
    ...(warnings.length > 0 ? { warnings } : {}),
    playbook: {
      name,
      description,
      kind,
      autoStart,
      requiresWorktree,
      harness: harness as Harness | null,
      permissionMode: permissionMode as PermissionMode | null,
      model: model ?? null,
      effort: (strings['effort'] as string | null) || null,
      speed: (strings['speed'] as string | null) || null,
      reports: PLAYBOOK_REPORTS.filter((entry) => reports.includes(entry)),
      approvalSends,
      ...(reviewBeforeDone ? { reviewBeforeDone: true as const } : {}),
      ...(approveInNewSession ? { approveInNewSession: true as const } : {}),
      returnOf,
      focus: focus as FocusPage | null,
      ...(groupChanges ? { groupChanges: true as const } : {}),
      ...(concurrency === null ? {} : { concurrency: concurrency as number }),
      template,
    },
  };
}

/** Whether `name` is a valid `<namespace>:<name>` playbook name. */
export function isPlaybookName(name: string): boolean {
  const [namespace = '', base = '', ...rest] = name.split(':');

  return rest.length === 0 && SEGMENT.test(namespace) && SEGMENT.test(base);
}

export interface PlaybookSet {
  playbooks: Map<string, Playbook>;
  errors: PlaybookError[];
  warnings: Issue[];
}

/**
 * Parses the `playbooks` object of settings.json, with the harnesses its entries may name; undefined has none. An invalid entry is left out and reported.
 * `parseSettings` rejects a `playbooks` value that is not an object.
 */
export function parsePlaybooks(value: unknown, harnesses: HarnessDeclarations, defaultHarness: Harness = harnesses[0]?.[0] ?? ''): PlaybookSet {
  const playbooks = new Map<string, Playbook>();
  const errors: PlaybookError[] = [];
  const warnings: Issue[] = [];

  // Sorted by name, so the classifier's list does not depend on the order of the keys in the file.
  for (const [name, entry] of Object.entries(isObject(value) ? value : {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const result = parsePlaybook(name, entry, harnesses, defaultHarness);

    if ('error' in result) {
      errors.push({ name, error: result.error });
    } else {
      const project = isObject(entry) && typeof entry[PROJECT_KEY_FIELD] === 'string' ? entry[PROJECT_KEY_FIELD] : null;

      playbooks.set(name, project === null ? result.playbook : { ...result.playbook, project });
      warnings.push(...(result.warnings ?? []));
    }
  }

  return { playbooks, errors, warnings };
}

/** The task playbook loaded as `name`, or null when none is or it is a triage playbook. */
export function taskPlaybook(playbooks: ReadonlyMap<string, Playbook>, name: string | null): TaskPlaybook | null {
  const playbook = name === null ? undefined : playbooks.get(name);

  return playbook?.kind === 'task' ? playbook : null;
}

/**
 * The task playbooks a start may choose, triage's choice among them: those of the work item's playbook namespace and its ticket's project, in
 * settings order. None for a work item without a playbook, such as an ad-hoc one, or a scheduled run, which keeps its schedule's.
 */
export function playbookChoices(playbook: string | null, source: string, project: string, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name' | 'project'>>): string[] {
  if (playbook === null || builtInSource(source)?.fixedPlaybook === true) {
    return [];
  }

  const namespace = namespaceOf(playbook);

  return [...playbooks.values()].filter((candidate) => candidate.kind === 'task' && namespaceOf(candidate.name) === namespace && inProject(candidate, project)).map((candidate) => candidate.name);
}

/** Whether a playbook may run work of `project`: one of that project, or one that names none, or any for work whose project is not known. */
export function inProject(playbook: Pick<Playbook, 'project'>, project: string | undefined): boolean {
  return project === undefined || playbook.project === undefined || playbook.project === project;
}

function namespaceOf(playbook: string): string {
  return playbook.split(':')[0]!;
}


/** Why a playbook that settings moved to another project no longer runs the ticket's work. */
export function movedPlaybook(name: string): string {
  return t('work.playbookMovedChoose.error', { playbook: name });
}

/**
 * Why the operator's `chosen` playbook cannot replace triage's `triaged` one for work of `project`, the ticket's, or null when it can; keeping
 * `triaged` is refused once settings moved it to another project.
 */
export function playbookRefusal(triaged: string | null, source: string, chosen: string | null, project: string, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name' | 'project'>>): string | null {
  if (chosen === null || chosen === triaged) {
    const kept = triaged === null ? undefined : playbooks.get(triaged);

    return kept === undefined || inProject(kept, project) ? null : movedPlaybook(triaged!);
  }

  if (playbookChoices(triaged, source, project, playbooks).includes(chosen)) {
    return null;
  }

  return triaged === null || builtInSource(source)?.fixedPlaybook === true ? t('work.playbookFixed.error') : t('work.playbookNotTask.error', { playbook: chosen, namespace: namespaceOf(triaged) });
}
