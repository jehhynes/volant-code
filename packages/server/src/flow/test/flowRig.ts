import type { HarnessModels } from '@volant/shared/models';
import { handle } from '../flow.js';
import type { FlowAction, FlowEvent, FlowResult } from '../flow.js';
import type { ModeSupport, SessionLaunch } from '../../../../domain/src/contract/harness.js';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { SessionMode } from '../../../../domain/src/model.js';
import { harnessValues, sessionViewOf } from '../../../../domain/src/harnesses/harness.js';
import type { PolledTicket, SourceIdentity } from '../../../../domain/src/contract/source.js';
import { parsePlaybook } from '../../../../domain/src/settings/playbook.js';
import { reportTools } from '../../../../domain/src/reports/reports.js';
import type { Playbook } from '../../../../domain/src/settings/playbook.js';
import { parseSettings } from '../../../../domain/src/settings/settings.js';
import type { Settings } from '../../../../domain/src/settings/settings.js';
import { Store } from '../../db/store.js';
import { BUILT_IN_SESSIONS, HARNESSES, harnessSettings } from '../../../../domain/src/harnesses/test/harnesses.js';
import { githubLinkKinds } from '@volant/github/links';
import { linkKey, linkKindRegistry } from '../../../../domain/src/links/linkKinds.js';
import { migrated } from '../../db/test/migrated.js';

const LINK_KINDS = linkKindRegistry(githubLinkKinds);
const defaults = parseSettings('{}', HARNESSES);
if ('errors' in defaults) throw new Error(JSON.stringify(defaults.errors));
const DEFAULT_SETTINGS = defaults.settings;

/** The model each harness's settings name, as the server fills them in from its list, so every start launches one. */
export const SETTINGS_MODELS: Readonly<Record<string, string>> = { claude: 'claude-opus-5-5', codex: 'gpt-5.5' };

export const T0 = Date.UTC(2026, 9, 3, 12, 0, 0);
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const REPORT = 'node "C:/home/.volant/server.js" report';

const PLAYBOOKS: Record<string, unknown> = {
  'triage:github': { description: 'GitHub triage', kind: 'triage', template: 'Classify the GitHub issue.' },
  'triage:zoho': { description: 'Zoho triage', kind: 'triage', rates: true, template: 'Triage the support case.' },
  'dev:develop': { description: 'Plan and build the change', autoStart: true, requiresWorktree: true, reports: ['done', 'worktree'], template: '/plan-feature {{ticket.sourceKey}}' },
  // Approve runs its review's prompt in a new session, as the approval tests that use it expect.
  'dev:question': { description: 'Answer a question', permissionMode: 'acceptEdits', model: 'opus', reports: ['review'], approveInNewSession: true, template: 'Answer {{ticket.title}}.\n{{ticket.context}}' },
  'support:defect': { description: 'Research a defect', autoStart: true, reports: ['done'], template: 'Research {{ticket.sourceKey}} in {{ticket.url}}.' },
};

export function playbooks(names: string[] = Object.keys(PLAYBOOKS), extra: Record<string, unknown> = {}): Map<string, Playbook> {
  const all = { ...PLAYBOOKS, ...extra };
  const result = new Map<string, Playbook>();

  for (const name of [...names, ...Object.keys(extra)]) {
    const parsed = parsePlaybook(name, all[name], HARNESSES);

    if ('error' in parsed) {
      throw new Error(`${name}: ${parsed.error}`);
    }

    result.set(name, parsed.playbook);
  }

  return result;
}

/** The identity a source kind gives a source whose default repository is `repo`, as GitHub's does. */
export function defaultRepositoryIdentity(repo: string): SourceIdentity {
  return { defaultRepository: { repository: repo, setting: 'repo' }, labels: [], claims: [] };
}

/** The rig's settings: `harness` is the default harness, and `harnesses` patches each harness's own values. Claude's mode is terminal unless patched. */
export function settings(
  patch: { sessions?: Partial<Settings['sessions']>; harness?: string; harnesses?: Readonly<Record<string, Readonly<Record<string, unknown>>>>; triage?: Partial<Settings['triage']>; schedules?: Settings['schedules']; repos?: Settings['repos'] } = {},
): Settings {
  return {
    plugins: [],
    sessions: { ...DEFAULT_SETTINGS.sessions, ...patch.sessions },
    models: { default: { harness: patch.harness ?? DEFAULT_SETTINGS.models.default.harness } },
    harnesses: Object.fromEntries(Object.entries(DEFAULT_SETTINGS.harnesses).map(([id, values]) => [id, { ...values, model: SETTINGS_MODELS[id] ?? '', ...(id === 'claude' && { mode: 'terminal' }), ...patch.harnesses?.[id] }])),
    triage: { ...DEFAULT_SETTINGS.triage, ...patch.triage },
    repos: patch.repos ?? [
      { name: 'widgets', folder: 'D:/git/widgets' },
      { name: 'support', folder: 'D:/git/support' },
      { name: 'research', folder: 'D:/git/research' },
    ],
    sources: {
      github: { project: 'p', kind: 'github', pollIntervalSeconds: 300, repository: 'widgets', triagePlaybook: 'triage:github', setupPrompt: '/init-worktree {{ticket.sourceKey}}', namespace: '', options: {} },
      zoho: { project: 'p', kind: 'zoho', pollIntervalSeconds: 300, repository: 'support', triagePlaybook: 'triage:zoho', setupPrompt: '', namespace: 'support', options: {} },
    },
    schedules: patch.schedules ?? {},
    projects: {},
    web: DEFAULT_SETTINGS.web,
    ui: DEFAULT_SETTINGS.ui,
    updates: DEFAULT_SETTINGS.updates,
  };
}

export function issue(key: string, assigned = true): PolledTicket {
  return { sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title: `Issue ${key}`, url: `https://github.com/acme/widgets/issues/${key}`, assigned, pool: false, sortAt: null, enteredAt: null };
}

/** Drives the flow against an in-memory store with a settable clock and sequential session IDs. */
export class Rig {
  readonly store: Store;
  now = T0;
  /** Why a session takes no message from the page, by its ID; one not here takes one. */
  readonly noMessages = new Map<string, string>();
  settings: Settings;
  playbooks: Map<string, Playbook>;
  /** This environment's ID; left out, it manages the project. */
  environment?: string;
  /** The report tools; a test registers its own beside the built-ins. */
  readonly reports = reportTools();
  #sessions = 0;
  #uuids = 0;
  /** The built-in harnesses' session parts. */
  readonly #harnesses = BUILT_IN_SESSIONS;
  /** Sessions whose conversation holds an unanswered question card, as the server reads it. */
  readonly questionCards = new Set<string>();
  /** The sessions whose agent has background tasks running. */
  readonly background = new Set<string>();
  /** Each harness's model list, which starts resolve against; none by default. */
  readonly modelLists = new Map<string, HarnessModels>();
  /** The sessions the server's resume guard holds leftover pids for. */
  readonly guarded = new Set<string>();
  /** Why each harness here is not Ready, which refuses a start that continues work (`StartKind` `continue`), as a child's. */
  readonly unready = new Map<string, string>();
  /** Folders a test removed: a worktree here no longer counts as linked nor takes a session; every other folder exists. */
  readonly goneFolders = new Set<string>();
  /** Modes a test declares for a built-in harness in place of its own; one that switches keeps its mode setting in `harnesses.<harness>.mode`. */
  readonly #modes: Readonly<Record<string, ModeSupport>>;

  /**
   * `store`: one opened from a file; an in-memory one by default. `sessions`: how many sessions an earlier rig
   * started in that store, so new session IDs follow theirs.
   */
  constructor(options: { settings?: Settings; playbooks?: Map<string, Playbook>; store?: Store; sessions?: number; modes?: Readonly<Record<string, ModeSupport>> } = {}) {
    this.#modes = options.modes ?? {};
    this.store = options.store ?? migrated.open();
    this.#sessions = options.sessions ?? 0;
    this.settings = options.settings ?? settings();
    this.playbooks = options.playbooks ?? playbooks();
  }

  /** The built-in harnesses' choices for a new session, with this rig's UUIDs; none for another harness. */
  prepare(harness: string, mode: SessionMode): SessionLaunch {
    const kind = this.#harnesses[harness];

    return kind === undefined ? {} : kind.prepare(harnessValues(this.settings.harnesses, harness), () => `uuid-${++this.#uuids}`, mode);
  }

  /** The settings a harness declares, with its mode setting while a test has it switch modes. */
  harnessSettings(harness: string): HarnessSettings | undefined {
    const declared = harnessSettings(harness);

    if (declared === undefined || this.#modes[harness]?.run !== 'switch') {
      return declared;
    }

    const field = { key: 'mode', label: 'Mode', type: 'select', default: 'terminal', options: ['terminal', 'structured'] } as const;
    const fields = declared.fields.some((one) => one.key === field.key) ? declared.fields : [...declared.fields, field];

    return { ...declared, fields, launch: { ...declared.launch, mode: field.key } };
  }


  send(event: FlowEvent): FlowResult {
    return this.store.transaction(() =>
      handle(this.store, event, { ...(this.environment === undefined ? {} : { environment: this.environment }), now: this.now, harnessWaits: {}, settings: this.settings, playbooks: this.playbooks, report: REPORT, reports: this.reports, newSessionId: () => `s${++this.#sessions}`, prepare: (harness, mode) => this.prepare(harness, mode), modes: (harness) => this.#modes[harness] ?? this.#harnesses[harness]?.modes, harnessRefusal: (harness, kind) => (this.#harnesses[harness] === undefined ? 'Choose Claude or Codex.' : kind === 'continue' ? (this.unready.get(harness) ?? null) : null), stopTarget: (session) => this.#harnesses[session.harness]?.stopTarget(session) ?? null, view: (session) => sessionViewOf(HARNESSES, session), harnessSettings: (harness) => this.harnessSettings(harness), modelList: (harness) => this.modelLists.get(harness) ?? null, backgroundWork: (session) => this.background.has(session.id), questionCard: (id) => this.questionCards.has(id), guarded: (id) => this.guarded.has(id), linkKey: (url) => linkKey(LINK_KINDS, url), refusesMessages: (session) => this.noMessages.get(session.id) ?? null, isFolder: (path) => !this.goneFolders.has(path) }),
    );
  }

  /** Sends an event that must not be refused, returning its actions. */
  act(event: FlowEvent): FlowAction[] {
    const result = this.send(event);

    if (result.refused !== null) {
      throw new Error(`Refused: ${result.refused}`);
    }

    return result.actions;
  }

  poll(...tickets: PolledTicket[]): FlowAction[] {
    return this.act({ type: 'poll', source: 'github', tickets });
  }

  /** Succeeds the triage of the given action with the playbook. */
  triaged(action: FlowAction | undefined, playbook: string): FlowAction[] {
    if (action?.type !== 'triage') {
      throw new Error(`Expected a triage action, got ${JSON.stringify(action)}`);
    }

    return this.act({ type: 'triage-succeeded', triageId: action.triageId, context: `Context ${action.ticket.sourceKey}`, playbook, immediacy: null, severity: null, model: 'claude-sonnet-5' });
  }

  started(action: FlowAction | undefined, shortId = 'abc12345'): string {
    if (action?.type !== 'start-session') {
      throw new Error(`Expected a start-session action, got ${JSON.stringify(action)}`);
    }

    // A held Claude session's ID and launch are chosen before its start.
    this.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: action.nativeSessionId ?? null, shortId, ...(action.launchId === undefined ? {} : { launchId: action.launchId }) });

    return action.sessionId;
  }

  /** Makes a started Claude session one Volant Code does not hold in its terminal holder, as an earlier server ran it. */
  legacy(sessionId: string): string {
    this.store.sessions.updateSession(sessionId, { harnessRecord: null, launchId: null });

    return sessionId;
  }

  report(sessionId: string, report: Extract<FlowEvent, { type: 'report' }>['report']): FlowResult {
    return this.send({ type: 'report', sessionId, report });
  }

  item(id: number) {
    return this.store.work.workItem(id)!;
  }

  /** The work item's approval, or null. */
  approval(id: number) {
    return this.store.work.approval(id);
  }

  status(id: number): string {
    return this.item(id).status;
  }
}
