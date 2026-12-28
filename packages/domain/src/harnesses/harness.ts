import { english } from '@volant/shared/language/texts';
import type { ModeSupport, HarnessDeclaration, HarnessSessionView, HarnessValues, HarnessDeclarations, SessionModes } from '../contract/harness.js';
import type { ConversationAdapter } from '../contract/conversation.js';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { Field } from '@volant/shared/settings/field';
import { SESSION_MODES } from '@volant/shared/sessionMode';
import { SHOWN_VALUES } from '@volant/shared/models';
import type { Session, SessionMode } from '../model.js';
import type { Settings } from '../settings/settings.js';

/**
 * The permission modes every harness offers, under one ID each, which each harness maps to its own setting (operator decision 2026-12-18):
 * edits in the workspace without asking and other actions asked first; actions judged safe run and risky ones are asked or reviewed; no prompts.
 */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions'] as const;

export type PermissionModeId = (typeof PERMISSION_MODES)[number];

/** The key of every harness's path override, `harnesses.<id>.path`, which detection reads; empty, or its bare command, for detection's own lookup. */
export const PATH_KEY = 'path';
/** The key of every harness's on switch, `harnesses.<id>.enabled`; only an explicit `false` turns it off. */
export const ENABLED_KEY = 'enabled';

/** The fields every harness declares for its program: its on switch and its path override, which stays local-only (`advanced`). */
export function programFields(name: string): Field[] {
  return [
    { key: ENABLED_KEY, label: english.t('settings.harness.enabled.label'), type: 'boolean', default: true, help: english.t('settings.harness.enabled.help', { harness: name }) },
    { key: PATH_KEY, label: english.t('settings.harness.path.label', { harness: name }), type: 'text', default: '', hint: english.t('settings.harness.path.placeholder'), help: english.t('settings.harness.path.help'), advanced: true },
  ];
}

/** The keys of every harness's effort, speed and Models shown switches, by model ID and by model provider ID. */
export const EFFORT_KEY = 'effort';
export const SPEED_KEY = 'speed';
export const MODELS_KEY = 'models';
export const PROVIDERS_KEY = 'providers';
/** The key of the model each harness declares: an ID or `{ follow }`, empty until the server fills it in from the harness's list. */
export const MODEL_KEY = 'model';

/** The keys a harness's `model` field is edited with, as one Model and harness selector scoped to the harness. */
export const MODEL_COMPANIONS = { effort: EFFORT_KEY, speed: SPEED_KEY } as const;

/** The fields every harness declares for its models: its effort and speed, and its Models shown switches, which only the cards and settings.json set. */
export function modelFields(): Field[] {
  return [
    { key: EFFORT_KEY, label: english.t('settings.harness.effort.label'), type: 'text', default: '' },
    { key: SPEED_KEY, label: english.t('settings.harness.speed.label'), type: 'text', default: '' },
    { key: PROVIDERS_KEY, label: english.t('settings.harness.providers.label'), type: 'map', options: SHOWN_VALUES },
    { key: MODELS_KEY, label: english.t('settings.harness.models.label'), type: 'map', options: SHOWN_VALUES },
  ];
}

/**
 * The settings a harness's detection reads, as one key: all but its switch and its model settings, so changing those never detects it again.
 * The server's reload and the page's wait after a save both compare it.
 */
export function detectionInputs(values: HarnessValues): string {
  const skipped = new Set([ENABLED_KEY, MODEL_KEY, EFFORT_KEY, SPEED_KEY, MODELS_KEY, PROVIDERS_KEY]);

  return JSON.stringify(Object.entries(values).filter(([key]) => !skipped.has(key)).sort(([a], [b]) => a.localeCompare(b)));
}

/** Whether harness `id`'s switch is on in its values. */
export function harnessEnabled(values: HarnessValues): boolean {
  return values[ENABLED_KEY] !== false;
}

/** Harness `id`'s path override from its values; empty for none. */
export function pathOverride(values: HarnessValues): string {
  return typeof values[PATH_KEY] === 'string' ? (values[PATH_KEY] as string) : '';
}

export function harnessDescriptor([id, { label, icon, color }]: readonly [string, HarnessDeclaration]): HarnessDescriptor {
  return { id, label, icon, ...(color && { color }) };
}

/** The values of the fields harness `id` declares, from its settings.json object (`harnesses.<id>`); none for a harness settings did not read. */
export function harnessValues(harnesses: Settings['harnesses'], id: string): HarnessValues {
  return harnesses[id] ?? {};
}

/** The modes a session runs in now: both for `together`, else its one mode. */
export function activeModes(modes: SessionModes): readonly SessionMode[] {
  return modes.run === 'together' ? SESSION_MODES : [modes.mode];
}

/** Why a session whose terminal mode is not active has no console. */
export const NO_TERMINAL = 'This session runs structured, so it has no console.';

/** Why the page has no console for a session as its harness shows it: its view's reason, or that its terminal mode is not active; null when it has one. */
export function noConsoleOf(view: Pick<HarnessSessionView, 'noConsole' | 'modes'>): string | null {
  return view.noConsole ?? (activeModes(view.modes).includes('terminal') ? null : NO_TERMINAL);
}

/** Whether a session as its harness shows it runs in `mode` now. */
export function runsIn(view: Pick<HarnessSessionView, 'modes'>, mode: SessionMode): boolean {
  return activeModes(view.modes).includes(mode);
}

/** A session's modes as its harness declares them, for a session whose own view cannot say; a `switch` session is taken as terminal and refuses to switch. */
function declaredModes(support: ModeSupport, refusal: string): SessionModes {
  return support.run === 'switch' ? { run: 'switch', mode: 'terminal', switchRefusal: refusal } : support;
}

/** Why a view's modes do not match its harness's declaration, or null. */
function modesMismatch(support: ModeSupport, modes: SessionModes): string | null {
  if (modes.run !== support.run) {
    return `its view runs ${modes.run} but the harness declares ${support.run}`;
  }

  return support.run === 'only' && modes.run === 'only' && modes.mode !== support.mode ? `its view runs only ${modes.mode} but the harness declares only ${support.mode}` : null;
}

/**
 * `session` as its harness shows it; a session of a harness that is not registered, or whose view does not match the modes its harness
 * declares, is shown with nothing the server can do with it. `defect` hears such a mismatch, a defect of the harness.
 */
export function sessionViewOf(harnesses: HarnessDeclarations, session: Session, defect?: (reason: string) => void): HarnessSessionView {
  const harness = harnesses.find(([id]) => id === session.harness)?.[1];

  if (harness !== undefined) {
    const view = harness.view(session);
    const mismatch = modesMismatch(harness.modes, view.modes);

    if (mismatch === null) {
      return view;
    }

    defect?.(`Harness ${session.harness} showed session ${session.id} in modes it does not declare: ${mismatch}.`);
    const why = `${harness.label} showed this session in modes it does not declare`;

    return { ...nothing(session, `${why}, so this session takes no messages here.`, `${why}, so this session has no console here.`), modes: declaredModes(harness.modes, `${why}.`), limitContinues: null };
  }

  // No harness declares the session's modes; a session with no console and no messages runs in none the page uses.
  return { ...nothing(session, `Volant Code has no harness ${session.harness}, so this session takes no messages here.`, `Volant Code has no harness ${session.harness}, so this session has no console here.`), modes: { run: 'only', mode: 'terminal' }, limitContinues: null };
}

/** A session the server can do nothing with, for why not. */
function nothing(session: Session, noMessages: string, noConsole: string): Omit<HarnessSessionView, 'modes' | 'limitContinues'> {
  return { displayId: session.shortId, messageResumes: false, waitsOn: session.state === 'waiting' ? 'question' : null, pending: [], held: false, noMessages, noConsole };
}

/**
 * Why a registered harness does not have the members its declared modes need, or null; the server refuses to start on one. Structured mode
 * needs native requests, their answers and interrupt; switching needs `switchMode`; switching needs `settings.launch.mode` to name a
 * select field of the `SessionMode` values whose default is one of them.
 */
export function checkModes(kind: Pick<HarnessDeclaration, 'label' | 'modes' | 'settings'> & { switchMode?: unknown }, adapter: Pick<ConversationAdapter, 'requests' | 'answer' | 'interrupt'>): string | null {
  const { modes, label } = kind;
  const structured = modes.run !== 'only' || modes.mode === 'structured';

  if (structured && (typeof adapter.requests !== 'function' || typeof adapter.answer !== 'function')) {
    return `${label} runs structured sessions, but its conversation adapter has no requests and answer.`;
  }

  if (structured && typeof adapter.interrupt !== 'function') {
    return `${label} runs structured sessions, but its conversation adapter has no interrupt.`;
  }

  if (modes.run !== 'switch') {
    return null;
  }

  if (typeof kind.switchMode !== 'function') {
    return `${label} switches modes, but it has no switchMode.`;
  }

  const key = kind.settings.launch.mode;
  const field = key === undefined ? undefined : kind.settings.fields.find((one) => one.key === key);
  const options = field?.options ?? [];

  if (field?.type !== 'select' || options.length !== SESSION_MODES.length || !SESSION_MODES.every((mode) => options.includes(mode)) || !SESSION_MODES.some((mode) => mode === field.default)) {
    return `${label} switches modes, but settings.launch.mode does not name a select field of ${SESSION_MODES.join(' and ')} with one of them as its default.`;
  }

  return null;
}

/**
 * The mode a new session of a harness starts in: its one mode, `structured` for `together`, which drives it, and for `switch` the operator's
 * choice, else its `launch.mode` setting.
 */
export function startMode(support: ModeSupport, values: HarnessValues, settings: HarnessSettings, chosen: SessionMode | null): SessionMode {
  if (support.run !== 'switch') {
    return support.run === 'only' ? support.mode : 'structured';
  }

  const setting = settings.launch.mode === undefined ? undefined : values[settings.launch.mode];

  return chosen ?? SESSION_MODES.find((mode) => mode === setting) ?? 'terminal';
}

/** Why a message cannot reach a session's process; `CANNOT_RESUME` where a resume cannot bring it back either. */
export const SESSION_ENDED = 'Session ended.';
/** Why an ended session takes no message, which cannot resume it. */
export const CANNOT_RESUME = "Session ended; it can't be resumed.";
/** Why an ended session cannot resume: only its work item's latest session continues the work. */
export const NOT_LATEST = 'A newer session of this work item started; this one cannot resume.';

