import { BUILT_IN_PLUGINS, TEST_PLUGINS } from '../../test/sourcePlugins.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkIssues, checkSettings, fileVersion, loadConfig, readSettingsFile, saveSettings, sourceIssues } from '../config.js';
import { pluginSet } from '../../sources/plugins.js';
import { loadedPlugin } from '../../test/sourcePlugins.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import type { SourcePlugin } from '@volant/domain/contract/source';
import { tempHome } from '../../test/helpers.js';

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

const configDir = () => join(temp.home, '.volant');
const settingsFile = () => join(temp.home, '.volant', 'settings.json');

function write(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

/** A plugin module's export, which checks one key. */
const FORUM: SourcePlugin = {
  kind: 'forum',
  label: 'Forum',
  settings: {
    fields: [{ key: 'userId', label: 'User ID', type: 'text' }],
    parse: (options) => (typeof options['userId'] === 'string' ? { value: options, issues: [] } : { value: null, issues: [{ path: 'userId', text: 'must be set.' }] }),
  },
  create: () => {
    throw new Error('not built in this test');
  },
};

const FORUM_PLUGINS = pluginSet([loadedPlugin('forum', [FORUM])], BUILT_IN_PLUGINS);

const GITHUB = { repo: 'o/r', logins: ['me'], project: { owner: 'o', number: 3 }, assignedStatuses: ['Dev'] };

/**
 * `value` in project p, which each of its sources, schedules, playbooks and repos entries names in `projectKey` unless it names its own.
 */
function inProject<T extends Record<string, unknown>>(value: T): T {
  const stamp = (entry: unknown) => (typeof entry === 'object' && entry !== null && !Array.isArray(entry) && !('projectKey' in entry) ? { ...entry, projectKey: 'p' } : entry);
  const sections = ['sources', 'schedules', 'playbooks'].filter((key) => typeof value[key] === 'object' && value[key] !== null && !Array.isArray(value[key]));
  const repos = value['repos'];

  return {
    projects: { p: { name: 'Widgets' } },
    ...value,
    ...Object.fromEntries(sections.map((key) => [key, Object.fromEntries(Object.entries(value[key] as Record<string, unknown>).map(([name, entry]) => [name, stamp(entry)]))])),
    ...(Array.isArray(repos) ? { repos: repos.map(stamp) } : {}),
  };
}

const TASK = { description: 'Develop it', requiresWorktree: true, template: '/plan-feature {{ticket.sourceKey}}' };

describe('checkSettings', () => {
  it('passes valid settings, and a disabled source whose own keys are incomplete', () => {
    expect(checkSettings(inProject({ sessions: { concurrency: 3 }, sources: { github: GITHUB, zoho: {} } }), BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual([]);
  });

  it('checks a second source of one kind by its kind and names it in errors', () => {
    expect(checkSettings(inProject({ sources: { github: GITHUB, 'widgets-dashboard': { kind: 'github', repo: 'nope' } } }), BUILT_IN_HARNESSES, new Set(['github', 'widgets-dashboard']), undefined, TEST_PLUGINS)).toEqual([
      'sources.widgets-dashboard.repo must be set to owner/name.',
    ]);
  });

  it('refuses a source named after another kind, including a plugin kind, and two GitHub sources on one board, even when off', () => {
    expect(
      checkSettings(
        inProject({
          sources: {
            github: GITHUB,
            zoho: { kind: 'github' },
            forum: { kind: 'github' },
            'desk-again': { kind: 'zoho' },
            personal: { kind: 'github', project: { owner: 'O', number: 3 } },
            other: { kind: 'github', project: { owner: 'o', number: 4 } },
          },
        }),
        BUILT_IN_HARNESSES,
        new Set(),
        {},
        FORUM_PLUGINS,
      ),
    ).toEqual([
      'sources.zoho: zoho is a source kind, so a source of kind github needs another name.',
      'sources.forum: forum is a source kind, so a source of kind github needs another name.',
      'sources.personal.project: sources.github already reads project o/3.',
    ]);
  });

  it('reports the file errors that reject it whole', () => {
    expect(checkSettings({ sessions: { concurrency: 11, extra: 1 } }, BUILT_IN_HARNESSES, new Set(), undefined, TEST_PLUGINS)).toEqual(['sessions.extra is not a setting.', 'sessions.concurrency must be a whole number from 1 to 10.']);
  });

  it("reports an enabled source's own keys, unknown sources and unknown template variables", () => {
    expect(
      checkSettings(inProject({
        sources: {
          github: { ...GITHUB, repo: 'nope', setupPrompt: '/init {{ticket.key}}' },
          forum: { setupPrompt: '{{x}}' },
          jira: {},
        },
      }), BUILT_IN_HARNESSES, new Set(['github', 'forum', 'jira']), {}, FORUM_PLUGINS),
    ).toEqual([
      'sources.github.setupPrompt: Unknown template variable: ticket.key.',
      'sources.github.repo must be set to owner/name.',
      'sources.forum.setupPrompt: Unknown template variable: x.',
      'sources.forum.userId must be set.',
      'sources.jira: Volant Code has no source kind jira.',
    ]);
  });

  it('refuses a sources.adhoc section once, with no source kind or keys for it, even when a toggle was stored for it', () => {
    expect(checkSettings({ sources: { adhoc: { repoRoot: 'D:/scratch', setupPrompt: '{{x}}', userId: 3 } } }, BUILT_IN_HARNESSES, new Set(['adhoc']), {}, FORUM_PLUGINS)).toEqual([
      'sources.adhoc: list its folder in Settings › Repositories.',
    ]);
  });

  it('warns of each plugin that failed to load, and of a source of the kind it would have given, which stays off', () => {
    const plugins = pluginSet([loadedPlugin('broken', 'it could not be loaded: Cannot find module.'), loadedPlugin('forum2', [FORUM])], BUILT_IN_PLUGINS);

    expect(checkIssues(inProject({ sources: { jira: {} } }), BUILT_IN_HARNESSES, new Set(['jira']), {}, plugins)).toEqual([
      { path: 'sources.jira', message: 'sources.jira: Volant Code has no source kind jira. plugins.broken: it could not be loaded: Cannot find module.', scope: 'warning' },
      { path: 'plugins.broken', message: 'plugins.broken: it could not be loaded: Cannot find module.', scope: 'warning' },
    ]);
  });

  it('reports a schedule whose playbook is missing, is a triage playbook, or needs a worktree', () => {
    const schedule = (playbook: string) => ({ playbook, repo: 'widgets', every: 'week', day: 'mon', at: '09:00' });

    expect(
      checkSettings(inProject({
        repos: [{ name: 'widgets', folder: 'D:/git/widgets' }],
        schedules: { ok: schedule('ops:cleanup'), gone: schedule('ops:gone'), triage: schedule('triage:github'), worktree: schedule('dev:develop') },
        playbooks: { 'ops:cleanup': { description: 'Clean up', template: '/cleanup-worktrees' }, 'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' }, 'dev:develop': TASK },
      }), BUILT_IN_HARNESSES, new Set(), undefined, TEST_PLUGINS),
    ).toEqual([
      'schedules.gone.playbook names ops:gone, which is not a task playbook.',
      'schedules.triage.playbook names triage:github, which is not a task playbook.',
      'schedules.worktree.playbook names dev:develop, which needs a worktree that a schedule cannot set up.',
    ]);
  });

  it("reports each playbook's errors and unknown template variables under its name", () => {
    expect(
      checkSettings(inProject({
        playbooks: {
          'dev:develop': TASK,
          'dev:x': { ...TASK, description: '', template: '{{nope}}' },
          'dev:y': { ...TASK, reports: 'done' },
          'triage:x': { description: 'Triage', kind: 'triage', template: 'Pick:\n{{playbooks}}\n' },
          'triage:y': { description: 'Triage', kind: 'triage', template: '{{ticket.sourceKey}}' },
          'dev:z': { ...TASK, template: '{{playbooks}}' },
          'Dev:x': TASK,
        },
      }), BUILT_IN_HARNESSES, new Set(), undefined, TEST_PLUGINS),
    ).toEqual([
      'playbooks.dev:x: description is required.',
      'playbooks.dev:x: Unknown template variable: nope.',
      'playbooks.dev:y: reports must be a list of strings.',
      'playbooks.triage:y: Unknown template variable: ticket.sourceKey.',
      'playbooks.dev:z: Unknown template variable: playbooks.',
      'playbooks.Dev:x: The namespace and the name must be lowercase letters, digits and hyphens.',
    ]);
  });

  it('rejects a playbooks value that is not an object', () => {
    expect(checkSettings({ playbooks: [TASK] }, BUILT_IN_HARNESSES, new Set(), undefined, TEST_PLUGINS)).toEqual(['playbooks must be an object.']);
  });
});

describe('sourceIssues', () => {
  it('builds each issue of the source’s own parse from its full settings path and the plugin’s text, as issues that disable the source', () => {
    expect(sourceIssues('github', 'github', GITHUB, TEST_PLUGINS)).toEqual([]);
    expect(sourceIssues('zoho', 'zoho', { orgId: '1' }, TEST_PLUGINS)).toEqual([{ message: 'sources.zoho.agentId must be set to your Zoho agent ID, as a string.', path: 'sources.zoho.agentId', scope: 'source' }]);
    expect(sourceIssues('tools', 'github', { ...GITHUB, project: {} }, TEST_PLUGINS)).toEqual([{ message: 'sources.tools.project must give owner and number.', path: 'sources.tools.project', scope: 'source' }]);
    expect(sourceIssues('tools', 'github', { ...GITHUB, labels: { dashboard: 'dash' } }, TEST_PLUGINS)).toEqual([
      { message: 'sources.tools.labels.dashboard must name a repository as owner/name.', path: 'sources.tools.labels.dashboard', scope: 'source' },
    ]);
    expect(sourceIssues('forum', 'forum', { userId: '7' }, FORUM_PLUGINS)).toEqual([]);
    expect(sourceIssues('forum', 'forum', {}, FORUM_PLUGINS)).toEqual([{ message: 'sources.forum.userId must be set.', path: 'sources.forum.userId', scope: 'source' }]);
    expect(sourceIssues('forum', 'forum', { userId: '7' }, TEST_PLUGINS)).toEqual([{ message: 'sources.forum: Volant Code has no source kind forum.', path: 'sources.forum', scope: 'source' }]);
  });

  it('gives every issue a parse gives', () => {
    const two = pluginSet([loadedPlugin('forum', [{ ...FORUM, settings: { fields: [], parse: () => ({ value: null, issues: [{ path: 'board', text: 'must be set.' }, { path: 'limit.max', text: 'must be a number.' }] }) } }])], BUILT_IN_PLUGINS);

    expect(sourceIssues('help', 'forum', {}, two)).toEqual([
      { message: 'sources.help.board must be set.', path: 'sources.help.board', scope: 'source' },
      { message: 'sources.help.limit.max must be a number.', path: 'sources.help.limit.max', scope: 'source' },
    ]);
  });

  it('places the issue for an empty key at that key, as the file names it', () => {
    expect(sourceIssues('work', 'github', { ...GITHUB, '': 1 }, TEST_PLUGINS)).toEqual([{ message: 'sources.work. is not a setting.', path: 'sources.work.', scope: 'source' }]);
  });

  it.each([
    ['no issues', {}],
    ['no value', { issues: [] }],
    ['a value with issues', { value: {}, issues: [{ path: 'board', text: 'must be set.' }] }],
    ['an issue without a path', { value: null, issues: [{ text: 'must be set.' }] }],
    ['an issue whose path is not text', { value: null, issues: [{ path: 1, text: 'must be set.' }] }],
    ['an issue without a text', { value: null, issues: [{ path: 'board' }] }],
    ['an issue whose text is blank', { value: null, issues: [{ path: 'board', text: ' ' }] }],
    ['an issue with a whole message and no text', { value: null, issues: [{ path: 'board', message: 'board must be set.' }] }],
    ['a missing issue', { value: null, issues: new Array(1) }],
    ['no answer', undefined],
  ])("refuses a plugin's parse that gives %s", (_name, answer) => {
    const odd = pluginSet([loadedPlugin('forum', [{ ...FORUM, settings: { fields: [], parse: () => answer as never } }])], BUILT_IN_PLUGINS);

    expect(sourceIssues('forum', 'forum', {}, odd)).toEqual([
      { message: "sources.forum: the forum plugin's settings.parse must give a value and no issues, or null and issues that each give a path and a text.", path: 'sources.forum', scope: 'source' },
    ]);
  });

  it("gives a plugin's parse that throws as an issue on the source", () => {
    const throwing = pluginSet([loadedPlugin('forum', [{ ...FORUM, settings: { fields: [], parse: () => { throw new Error('no board'); } } }])], BUILT_IN_PLUGINS);

    expect(sourceIssues('forum', 'forum', {}, throwing)).toEqual([{ message: "sources.forum: the forum plugin's settings.parse failed: no board", path: 'sources.forum', scope: 'source' }]);
  });
});

describe('readSettingsFile', () => {
  it('gives an empty object and no version without a settings file', () => {
    expect(readSettingsFile(configDir())).toEqual({ path: settingsFile(), version: null, value: {}, error: null });
  });

  it('reports settings that are not JSON', () => {
    write(settingsFile(), '{ nope');

    const file = readSettingsFile(configDir());

    expect(file).toMatchObject({ value: null, version: fileVersion('{ nope') });
    expect(file.error).toMatch(/^settings\.json is not valid JSON: /);
  });
});

describe('loadConfig', () => {
  it('keeps every other setting when a plugin fails to load, at startup and on reload, warning of it and leaving out only its kind\'s sources', () => {
    const settings = inProject({ plugins: { board: { path: '~/plugins/board' } }, sessions: { concurrency: 4 }, sources: { work: { kind: 'github', ...GITHUB }, board: {} } });
    const cases = [
      pluginSet([loadedPlugin('board', 'it could not be loaded: Cannot find module')], BUILT_IN_PLUGINS),
      pluginSet([loadedPlugin('board', 'its default export is not a source plugin.')], BUILT_IN_PLUGINS),
      pluginSet([loadedPlugin('one', [FORUM]), loadedPlugin('two', [FORUM])], BUILT_IN_PLUGINS),
    ];
    write(settingsFile(), JSON.stringify(settings));
    const valid = loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, undefined, TEST_PLUGINS);

    for (const plugins of cases) {
      for (const previous of [undefined, valid]) {
        const config = loadConfig(configDir(), BUILT_IN_HARNESSES, previous, {}, plugins);

        expect(config.settingsError).toBeNull();
        expect(config.settingsWarnings).toEqual(plugins.errors.map((issue) => issue.message));
        expect(config.settings.sessions.concurrency).toBe(4);
        expect(Object.keys(config.settings.sources)).toEqual(['work', 'board']);
      }

      expect(checkSettings(settings, BUILT_IN_HARNESSES, new Set(['work', 'board']), {}, plugins)).toEqual([]);
      expect(sourceIssues('board', 'board', {}, plugins)).toEqual([{ path: 'sources.board', message: `sources.board: ${['Volant Code has no source kind board.', ...plugins.errors.map((issue) => issue.message)].join(' ')}`, scope: 'warning' }]);
    }

    // So a save goes through on a computer that cannot load the plugin.
    const saved = saveSettings(configDir(), { ...settings, sessions: { concurrency: 5 } }, fileVersion(JSON.stringify(settings)), BUILT_IN_HARNESSES, new Set(['work', 'board']), {}, cases[0]);
    expect(saved).toEqual({ errors: [], version: expect.any(String) });
  });

  it('reads the playbooks from settings.json and leaves out invalid ones', () => {
    write(settingsFile(), JSON.stringify(inProject({ playbooks: { 'dev:develop': TASK, 'dev:bad': { description: 'x' } } })));

    const config = loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, undefined, TEST_PLUGINS);

    expect([...config.playbooks.keys()]).toEqual(['dev:develop']);
    expect(config.playbooks.get('dev:develop')).toMatchObject({ requiresWorktree: true, template: '/plan-feature {{ticket.sourceKey}}' });
    expect(config.playbookErrors).toEqual([{ name: 'dev:bad', error: 'The prompt template is empty.' }]);
    expect(config.settingsError).toBeNull();
  });

  it('loads retired permission modes as their replacements, writes them back, and warns once', () => {
    const settings = inProject({ harnesses: { codex: { permissionMode: 'dontAsk' } }, playbooks: { 'dev:develop': TASK, 'dev:plan': { ...TASK, harness: 'claude', permissionMode: 'plan' } } });

    write(settingsFile(), JSON.stringify(settings));

    const config = loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, undefined, TEST_PLUGINS);

    expect(config.settingsError).toBeNull();
    expect(config.settings.harnesses['codex']).toMatchObject({ permissionMode: 'auto' });
    expect(config.playbooks.get('dev:plan')).toMatchObject({ permissionMode: 'acceptEdits' });
    expect(config.settingsWarnings).toEqual([
      'Plan, Manual, Default and Do not ask are no longer permission modes. settings.json now names Accept edits or Auto instead: harnesses.codex.permissionMode dontAsk → auto; playbooks.dev:plan.permissionMode plan → acceptEdits.',
    ]);
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ ...settings, harnesses: { codex: { permissionMode: 'auto' } }, playbooks: { ...settings.playbooks, 'dev:plan': { ...settings.playbooks['dev:plan'], permissionMode: 'acceptEdits' } } });
    expect(loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, undefined, TEST_PLUGINS).settingsWarnings).toEqual([]);
    // A draft that names a retired mode is refused, so Settings never saves one.
    expect(checkSettings(settings, BUILT_IN_HARNESSES, new Set(), undefined, TEST_PLUGINS)).toEqual(['harnesses.codex.permissionMode must be one of acceptEdits, auto, bypassPermissions.']);
  });

  it('keeps the previous settings and playbooks when the file is invalid, and has none without a file', () => {
    write(settingsFile(), JSON.stringify(inProject({ sessions: { concurrency: 3 }, playbooks: { 'dev:develop': TASK } })));

    const valid = loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, undefined, TEST_PLUGINS);

    write(settingsFile(), JSON.stringify({ sessions: { concurrency: 0 }, playbooks: {} }));

    const invalid = loadConfig(configDir(), BUILT_IN_HARNESSES, valid, undefined, TEST_PLUGINS);

    expect(invalid.settings.sessions.concurrency).toBe(3);
    expect([...invalid.playbooks.keys()]).toEqual(['dev:develop']);
    expect(invalid.settingsError).toBe('sessions.concurrency must be a whole number from 1 to 10.');

    write(settingsFile(), '{ nope');
    expect([...loadConfig(configDir(), BUILT_IN_HARNESSES, valid, undefined, TEST_PLUGINS).playbooks.keys()]).toEqual(['dev:develop']);
  });
});

describe('labels and default repositories between sources', () => {
  it('refuses a label that names a source or repeats for another repository', () => {
    expect(
      checkSettings(inProject({ sources: { github: { ...GITHUB, labels: { 'o/dash': 'dash', 'o/x': 'personal', 'o/y': 'gh' } }, personal: { kind: 'github', labels: { 'o/other': 'dash', 'O/Dash': 'dash' } } } }), BUILT_IN_HARNESSES, new Set(), undefined, TEST_PLUGINS),
    ).toEqual(['sources.github.labels.o/x: personal is already the name of a source.', 'sources.github.labels.o/y: gh is already the name of a source.', 'sources.personal.labels.o/other: dash is already the label of o/dash.']);
  });

  it("refuses a default repository other than the one the source's tickets record, at check, save and load, and allows one for a source without tickets", () => {
    const moved = inProject({ sources: { github: { ...GITHUB, repo: 'O/Elsewhere' } } });
    const error = 'sources.github.repo cannot change from o/r while the source has tickets. Add another source for o/elsewhere.';

    expect(checkSettings(moved, BUILT_IN_HARNESSES, new Set(), { github: 'o/r' }, TEST_PLUGINS)).toEqual([error]);
    expect(checkSettings(inProject({ sources: { github: { ...GITHUB, repo: 'O/R' } } }), BUILT_IN_HARNESSES, new Set(), { github: 'o/r' }, TEST_PLUGINS)).toEqual([]);
    expect(checkSettings(moved, BUILT_IN_HARNESSES, new Set(), { personal: 'o/r' }, TEST_PLUGINS)).toEqual([]);

    write(settingsFile(), JSON.stringify(inProject({ sources: { github: GITHUB } })));
    const valid = loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, { github: 'o/r' }, TEST_PLUGINS);
    write(settingsFile(), JSON.stringify(moved));
    expect(loadConfig(configDir(), BUILT_IN_HARNESSES, valid, { github: 'o/r' }, TEST_PLUGINS)).toMatchObject({ settingsError: error, settings: valid.settings });
    expect(saveSettings(configDir(), moved, fileVersion(readFileSync(settingsFile(), 'utf8')), BUILT_IN_HARNESSES, new Set(), { github: 'o/r' }, TEST_PLUGINS)).toEqual({ errors: [error], version: null });
  });
});

describe("a plugin's describe", () => {
  it('accepts a plugin that describes no default repository, and rejects one that names its default repository home', () => {
    const plugins = pluginSet([loadedPlugin('forum', [{ ...FORUM, describe: () => ({ defaultRepository: null, labels: [], claims: [] }) }])], BUILT_IN_PLUGINS);
    const named = pluginSet([loadedPlugin('forum', [{ ...FORUM, describe: () => ({ home: { repository: 'acme/app', setting: 'userId' }, labels: [], claims: [] }) as never }])], BUILT_IN_PLUGINS);
    const value = inProject({ sources: { forum: { userId: '1' } } });

    expect(checkSettings(value, BUILT_IN_HARNESSES, new Set(), {}, plugins)).toEqual([]);
    expect(checkSettings(value, BUILT_IN_HARNESSES, new Set(), {}, named)).toEqual(["sources.forum: the forum plugin's describe must give defaultRepository, labels and claims."]);
    write(settingsFile(), JSON.stringify(value));
    expect(loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, {}, plugins)).toMatchObject({
      settingsError: null,
      settings: { sources: { forum: { identity: { defaultRepository: null, labels: [], claims: [] } } } },
    });
  });

  it('rejects the file when describe throws or gives a malformed identity, and loads the identity of one that answers', () => {
    const withDescribe = (describe: NonNullable<SourcePlugin['describe']>) => pluginSet([loadedPlugin('forum', [{ ...FORUM, describe }])], BUILT_IN_PLUGINS);
    const value = inProject({ sources: { forum: { userId: '1' } } });

    expect(checkSettings(value, BUILT_IN_HARNESSES, new Set(), {}, withDescribe(() => { throw new Error('no default repository'); }))).toEqual(["sources.forum: the forum plugin's describe failed: no default repository"]);
    expect(checkSettings(value, BUILT_IN_HARNESSES, new Set(), {}, withDescribe(() => ({ defaultRepository: 'acme/app' }) as never))).toEqual(["sources.forum: the forum plugin's describe must give defaultRepository, labels and claims."]);

    const identity = { defaultRepository: { repository: 'acme/app', setting: 'userId' }, labels: [{ repository: 'acme/tools', label: 'tools', setting: 'userId' }], claims: [] };

    write(settingsFile(), JSON.stringify(value));
    expect(loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, {}, withDescribe(() => identity)).settings.sources['forum']!.identity).toEqual(identity);
    expect(loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, {}, FORUM_PLUGINS).settings.sources['forum']!.identity).toEqual({ defaultRepository: null, labels: [], claims: [] });
  });

  it('loads the one answer it checked, with repositories in lowercase and only the declared fields', () => {
    const answers = [
      { defaultRepository: { repository: 'Acme/App', setting: 'userId', extra: () => null }, labels: [{ repository: 'Acme/Tools', label: 'tools', setting: 'userId' }], claims: [] },
      { defaultRepository: { repository: 'acme/other', setting: 'userId' }, labels: [], claims: [] },
    ];
    let calls = 0;
    const plugins = pluginSet([loadedPlugin('forum', [{ ...FORUM, describe: () => answers[Math.min(calls++, 1)] as never }])], BUILT_IN_PLUGINS);

    write(settingsFile(), JSON.stringify(inProject({ sources: { forum: { userId: '1' } } })));

    expect(loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, { forum: 'acme/app' }, plugins)).toMatchObject({
      settingsError: null,
      settings: { sources: { forum: { identity: { defaultRepository: { repository: 'acme/app', setting: 'userId' }, labels: [{ repository: 'acme/tools', label: 'tools', setting: 'userId' }], claims: [] } } } },
    });
    expect(Object.keys(loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, { forum: 'acme/other' }, plugins).settings.sources['forum']!.identity!.defaultRepository!)).toEqual(['repository', 'setting']);
    expect(calls).toBe(2);
  });
});

describe('loadConfig between sources', () => {
  it('keeps the last valid settings when two GitHub sources read one board', () => {
    write(settingsFile(), JSON.stringify(inProject({ sources: { github: GITHUB } })));
    const valid = loadConfig(configDir(), BUILT_IN_HARNESSES, undefined, undefined, TEST_PLUGINS);
    write(settingsFile(), JSON.stringify(inProject({ sources: { github: GITHUB, personal: { kind: 'github', project: GITHUB.project } } })));
    const invalid = loadConfig(configDir(), BUILT_IN_HARNESSES, valid, undefined, TEST_PLUGINS);

    expect(invalid.settingsError).toBe('sources.personal.project: sources.github already reads project o/3.');
    expect(Object.keys(invalid.settings.sources)).toEqual(['github']);
  });
});

describe('saveSettings', () => {
  it('writes formatted JSON over the version it was read at, and creates a missing file', () => {
    expect(saveSettings(configDir(), { sessions: { concurrency: 1 } }, null, BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: [], version: readSettingsFile(configDir()).version });
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{\n  "sessions": {\n    "concurrency": 1\n  }\n}\n');

    const version = readSettingsFile(configDir()).version;

    expect(saveSettings(configDir(), inProject({ sources: { github: GITHUB } }), version, BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: [], version: readSettingsFile(configDir()).version });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(inProject({ sources: { github: GITHUB } }));
  });

  it('refuses a file changed since it was read, and invalid settings, leaving the file alone', () => {
    write(settingsFile(), '{}');

    expect(saveSettings(configDir(), { triage: {} }, fileVersion('{"old": 1}'), BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: ['settings.json changed on disk after Settings read it. Discard your changes to load the changed file.'], version: null });
    expect(saveSettings(configDir(), { triage: {} }, null, BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: ['settings.json changed on disk after Settings read it. Discard your changes to load the changed file.'], version: null });
    expect(saveSettings(configDir(), { triage: { timeoutSeconds: 0 } }, fileVersion('{}'), BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: ['triage.timeoutSeconds must be a whole number of at least 1.'], version: null });
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{}');
  });

  it('writes valid playbooks, and refuses an invalid one, leaving the file alone', () => {
    write(settingsFile(), '{}');

    expect(saveSettings(configDir(), inProject({ playbooks: { 'dev:develop': { ...TASK, template: '{{nope}}' } } }), fileVersion('{}'), BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({
      errors: ['playbooks.dev:develop: Unknown template variable: nope.'],
      version: null,
    });
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{}');
    expect(saveSettings(configDir(), inProject({ playbooks: { 'dev:develop': TASK } }), fileVersion('{}'), BUILT_IN_HARNESSES, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: [], version: readSettingsFile(configDir()).version });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(inProject({ playbooks: { 'dev:develop': TASK } }));
  });
});
