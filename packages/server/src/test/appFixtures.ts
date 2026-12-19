import { sendLegacyPrompt } from './legacyPrompt.js';
import { soleProject } from '@volant/domain/settings/settings';
import type { LegacyPrompt } from './legacyPrompt.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join, resolve } from 'node:path';
import { CLAUDE, claude, heldRecord } from '@volant/claude';
import type { Exec } from '@volant/claude';
import { CODEX, codex } from '@volant/codex';
import type { SessionRunner } from '@volant/domain/contract/harness';
import type { Contributions } from '../contributions.js';
import { Store } from '../db/store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { listenHttp } from '../routes/http.js';
import type { RouteContext, RouteHandler } from '../routes/routeHandler.js';
import type { ScopeSource } from '../access/pageScopes.js';
import { declared } from '../routes/test/declared.js';
import { SOURCE_SET } from '@volant/shared/routes/listHeaderRoutes';
import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, SETTINGS_SHAPE } from '@volant/shared/routes/settingsRoutes';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, reportBody } from '../sessions/report.js';
import { appServerRunner, tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { ServiceParts, Services } from '../root.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { migrated } from './migrated.js';
import { caller } from './servicesFixtures.js';

/** The server's answer to a declared route's body, as its router passes the body on once the caller's access and page key check out. */
/** By default the caller is this computer's page that holds the body's `pageKey`; a scoped route is checked against the app's pages' scopes. */
/** A Settings route's body as the current page sends it, with the settings shape it edits unless the body names one. */
export const currentPage = (path: string, body: unknown): unknown =>
  SETTINGS_PATHS.has(path) && typeof body === 'object' && body !== null && !('shape' in body) ? { shape: SETTINGS_SHAPE, ...body } : body;
const SETTINGS_PATHS: ReadonlySet<string> = new Set([SETTINGS_READ.path, SETTINGS_CHECK.path, SETTINGS_SAVE.path]);
/** The route handler at `path`, answering as the current page does. */
export const pageRoute = (routes: readonly RouteHandler[], path: string): RouteHandler => {
  const handler = routes.find((one) => one.route.path === path)!;

  return { ...handler, answer: (body, context) => handler.answer(currentPage(path, body), context) };
};
export const routeOf =
  (app: { routes?: readonly RouteHandler[] | undefined; page?: { scopes: ScopeSource } | undefined }, path: string) =>
  (body: unknown, context: RouteContext = { key: String((body as { pageKey?: unknown } | null)?.pageKey ?? ''), remote: false }) => {
    const handler = app.routes!.find((one) => one.route.path === path)!;

    return handler.answer(currentPage(path, body), context.scopes === undefined && app.page !== undefined ? { ...context, scopes: app.page.scopes } : context).then((reply) => declared(handler.route, reply));
  };
/** A page's source icon, which turns a source on or off as the list header posts it. */
export const toggleSource = (app: ServerApp, body: Record<string, unknown>) => routeOf(app, SOURCE_SET.path)(body);






export let temp: ReturnType<typeof tempHome>;
export let closers: (() => void | Promise<void>)[] = [];

/** Gives each test of the calling file a new home with a database at the current schema, and runs its closers after it. A test file calls it, so a worker without isolation runs it per file. */
export function useAppHome(): void {
  beforeEach(() => {
    temp = tempHome();
    // The server's database at the current schema, copied, so starting the app does not create it.
    mkdirSync(join(temp.home, '.volant'), { recursive: true });
    migrated.write(join(temp.home, '.volant', 'volant.db'));
    // No test may start the real Codex. Outside Windows the default `codex` is found on PATH, also while a test's settings fail to load.
    const path = (process.env['PATH'] ?? '').split(delimiter).filter((dir) => !['codex', 'codex.cmd', 'codex.exe'].some((name) => existsSync(join(dir, name))));
    // Detection finds the fake Claude Code and Codex first on PATH, which `noCli` answers as installed and signed in.
    const bin = join(temp.home, 'bin');

    mkdirSync(bin);
    for (const name of ['claude', 'codex']) {
      writeFileSync(join(bin, process.platform === 'win32' ? `${name}.exe` : name), '', { mode: 0o755 });
    }

    vi.stubEnv('PATH', [bin, ...path].join(delimiter));
  });

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close();
    }

    vi.unstubAllEnvs();
    temp.remove();
  });
}

/** What a fake harness program answers detection's checks: a supported version, signed in. */
const PROBES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  claude: { '--version': `${CLAUDE.program.minVersion!} (Claude Code)\n`, 'auth status --json': '{"loggedIn":true,"authMethod":"claude.ai"}\n' },
  codex: { '--version': `codex-cli ${CODEX.program.minVersion!}\n`, 'login status': 'Logged in using ChatGPT\n' },
};

/** Answers Node.js and harness detection, including Claude's initialize-only model read. */
export const noCli: Exec = async (file, args, options) => {
  if (file === 'node' && args.join(' ') === '--version') {
    return { code: 0, stdout: 'v24.0.0\n', stderr: '', missing: false, timedOut: false };
  }

  const probe = PROBES[basename(file).replace(/\.exe$/i, '')]?.[args.join(' ')];

  if (probe !== undefined) {
    return { code: 0, stdout: probe, stderr: '', missing: false, timedOut: false };
  }

  if (/^claude(?:\.exe)?$/.test(basename(file)) && options.stdin === '{"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}\n') {
    const models = [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }];

    return { code: 0, stdout: JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'models', response: { models } } }), stderr: '', missing: false, timedOut: false };
  }

  throw new Error(`unexpected call ${file} ${args.join(' ')}`);
};

/**
 * The built-in harnesses with fakes for Codex: an app-server start gives the session a thread at once, and the hooks' trust exchange answers
 * trusted, so no test starts a real `codex`; `runner`, when given, runs Claude's held sessions.
 */
export function fakeHarnesses(runner?: SessionRunner): Contributions['harnesses'] {
  return [
    ['claude', claude(runner === undefined ? {} : { runner })],
    ['codex', codex({ thread: appServerRunner(), trust: async () => null })],
  ];
}

/** An unstarted ad-hoc work item a typed prompt made before New session replaced it (`legacyPrompt`), in the settings' first project; returns its ID. */
export function promptRow(app: { services: Services; store: Store }, prompt: string, legacy: Partial<LegacyPrompt> = {}): number {
  return sendLegacyPrompt(app.store, app.services.flow, { prompt, repoRoot: 'D:/scratch', project: soleProject(app.services.config.current().settings.projects) ?? '', ...legacy });
}

/**
 * An unstarted ad-hoc work item in `cwd` given a running held Claude session, as a start leaves it, with the ad-hoc reports and no process; returns
 * the session's ID.
 */
export function runningSession(app: { services: Services; store: Store }, cwd: string, id = 'held-1'): string {
  const store = app.store;

  promptRow(app, 'Prepare fix', { repoRoot: cwd });
  const ticket = store.work.tickets('adhoc').at(-1)!;

  store.sessions.insertSession({
    id, workItemId: store.work.workItemsForTicket(ticket.id)[0]!.id, kind: 'task', harness: 'claude', cwd, state: 'running', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0,
    endedAt: null, released: false, releasing: false, question: null, reports: ['stage', 'worktree', 'done', 'review', 'link'], retiredIds: [], nativeSessionId: `${id}-native`,
    shortId: `${id}-short`, harnessRecord: heldRecord(true), launchId: 'launch-1',
  });

  return id;
}

/** The fields the report command adds to a report body for session `sessionId` from its own process: its variables and its credential. */
export function fromSession(app: { store: Store }, sessionId: string): { environment: Record<string, string>; credential: string | null } {
  const [environment, credential] = caller(app.store, sessionId);

  return { environment, credential };
}

/** Claude's model as settings name it, so detection fills in none while a test reads or writes settings.json. */
export const CHOSEN = { claude: { model: 'claude-opus-5-5', effort: 'medium' } };

/** The project `inProject` puts settings in. */
export const TEST_PROJECT = { key: 'p', name: 'Test project' };

/**
 * `settings` as a migrated install holds them: each entry of `sources`, `schedules`, `playbooks` and `repos` without a `projectKey` names
 * `TEST_PROJECT`, which settings with such entries but no `projects` gain.
 */
export function inProject<T extends Record<string, unknown>>(settings: T): T {
  const isEntry = (entry: unknown): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry);
  const stamp = (entry: unknown): unknown => (isEntry(entry) && !('projectKey' in entry) ? { ...entry, projectKey: TEST_PROJECT.key } : entry);
  const next: Record<string, unknown> = { ...settings };
  let entries = 0;

  for (const section of ['sources', 'schedules', 'playbooks']) {
    const value = settings[section];

    if (isEntry(value)) {
      entries += Object.keys(value).length;
      next[section] = Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, stamp(entry)]));
    }
  }

  if (Array.isArray(settings['repos'])) {
    entries += settings['repos'].length;
    next['repos'] = settings['repos'].map(stamp);
  }

  return (settings['projects'] !== undefined || entries === 0 ? next : { ...next, projects: { [TEST_PROJECT.key]: { name: TEST_PROJECT.name } } }) as T;
}

/** Writes settings.json: a string as it is, an object `inProject`, since the test database is past the startup step that stamps projects. */
export function writeSettings(settings: unknown): void {
  mkdirSync(join(temp.home, '.volant'), { recursive: true });
  writeFileSync(join(temp.home, '.volant', 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(inProject(settings as Record<string, unknown>)));
}


export async function start(log: (line: string) => void = () => {}, exec: Exec = noCli, includedFolder: string | null = null) {
  // The server installs hooks at its start, so the Codex hooks' trust exchange is stubbed too.
  const app = await createServerApp({ contributions: { harnesses: fakeHarnesses(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log, deps: { exec }, includedFolder });
  closers.push(() => app.close());
  // Detection, which startup runs, has found the fake programs.
  await app.services.detection.all();

  return app;
}

/** Makes a new work item start needing the operator: built once, then moved to the operator's turn and built again; resolves its ID. */
export const needingIn = (app: Awaited<ReturnType<typeof start>>) => async (title: string): Promise<number> => {
  // The in-thread snapshot builder runs at the setImmediate a change asks for and publishes in the microtasks after it, before this one.
  const published = () => new Promise((done) => setImmediate(done));

  promptRow(app, title);
  await app.activity.settled();
  await published();

  const id = (app.services.snapshot() as { workItems: { id: number; ticket: { title: string } }[] }).workItems.find((one) => one.ticket.title === title)!.id;
  const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

  writer.work.updateWorkItem(id, { status: 'in-review' });
  writer.close();
  promptRow(app, `${title} (rebuild)`);
  await app.activity.settled();
  await published();
  return id;
};
