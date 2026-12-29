import { describe, expect, it } from 'vitest';
import { manages, parseSettings as parseIssues } from '../settings.js';
import type { HarnessDeclarations } from '../../contract/harness.js';
import { HARNESSES, STUB_HARNESSES } from '../../harnesses/test/harnesses.js';

/** The project every entry of these tests names. */
const PROJECTS = { projects: { p: { name: 'Widgets' } } };
const PROJECT_SETTINGS = { p: { name: 'Widgets', managedBy: null } };

/** The parse with each issue as its message, as most of these tests read it; the paths and scopes have tests of their own. */
function parseSettings(text: string, harnesses: HarnessDeclarations) {
  const result = parseIssues(text, harnesses);

  return 'errors' in result ? { errors: result.errors.map((issue) => issue.message) } : result;
}

describe('parseSettings', () => {
  it('reads the settings each registered harness declares under its own ID, and takes the first harness as the default', () => {
    const read = (value: unknown) => {
      const result = parseSettings(JSON.stringify(value), STUB_HARNESSES);

      return 'settings' in result ? { harness: result.settings.models.default.harness, harnesses: result.settings.harnesses, sessions: result.settings.sessions } : result;
    };

    expect(read({})).toEqual({
      harness: 'acme',
      harnesses: { acme: { path: 'acme', mode: 'careful', fast: false, model: '' }, beta: { mode: 'careful' } },
      sessions: { concurrency: 2, nodePath: 'node', artifactsFolder: '', autoStart: true },
    });
    // Two harnesses declare `mode`; each keeps its own.
    expect(read({ models: { default: { harness: 'beta' } }, harnesses: { acme: { path: '/opt/acme', mode: 'bold', fast: true, model: 'acme-2' }, beta: { mode: 'careful' } } })).toMatchObject({
      harness: 'beta',
      harnesses: { acme: { path: '/opt/acme', mode: 'bold', fast: true, model: 'acme-2' }, beta: { mode: 'careful' } },
    });
    // The built-in harnesses' keys are not settings without them.
    expect(read({ models: { default: { harness: 'claude', model: 'x' } }, harnesses: { codex: {}, acme: { mode: 'wild', speed: 1, fast: 'yes', path: '' } }, sessions: { model: 'opus' } })).toEqual({
      errors: [
        'sessions.model is not a setting.',
        'models.default.model is not a setting.',
        'models.default.harness must be one of acme, beta.',
        'harnesses.codex is not a setting.',
        'harnesses.acme.speed is not a setting.',
        'harnesses.acme.path must be a path.',
        'harnesses.acme.mode must be one of careful, bold.',
        'harnesses.acme.fast must be true or false.',
      ],
    });
    expect(read({ harnesses: { acme: 'on' } })).toEqual({ errors: ['harnesses.acme must be an object.'] });
    expect(parseSettings('{}', [])).toMatchObject({ settings: { models: { default: { harness: '' } }, harnesses: {}, sessions: { concurrency: 2 } } });
    expect(parseSettings('{"models":{"default":{"harness":"acme"}}}', [])).toEqual({ errors: ['models.default.harness must be one of .'] });
  });

  it('refuses the keys harness settings had in sessions before each harness had its own object', () => {
    expect(parseSettings(JSON.stringify({ sessions: { provider: 'beta', acmePath: '/opt/acme', acme: { mode: 'bold' } } }), STUB_HARNESSES)).toEqual({
      errors: ['sessions.provider is not a setting.', 'sessions.acmePath is not a setting.', 'sessions.acme is not a setting.'],
    });
  });

  it('refuses a harness that does not triage as triage’s harness, with its reason', () => {
    const quiet: HarnessDeclarations = [...HARNESSES, ['quiet', { ...HARNESSES[0]![1], noTriage: () => 'Quiet does not triage yet.' }]];

    expect(parseIssues(JSON.stringify({ triage: { harness: 'quiet' } }), quiet)).toMatchObject({ errors: [expect.objectContaining({ path: 'triage.harness', message: 'Quiet does not triage yet.' })] });
  });

  it("reads a model setting as an ID or a followed family, keeping an older build's \"default\" as stored, and triage's harness, model and effort", () => {
    const read = parseSettings(JSON.stringify({ harnesses: { codex: { model: { follow: 'gpt-sol' } }, claude: { model: 'default' } }, triage: { harness: 'codex', model: { follow: 'gpt-luna' }, effort: 'low' } }), HARNESSES);

    expect(read).toMatchObject({ settings: { harnesses: { codex: { model: { follow: 'gpt-sol' } }, claude: { model: 'default' } }, triage: { harness: 'codex', model: { follow: 'gpt-luna' }, effort: 'low' } } });
    expect(parseIssues(JSON.stringify({ harnesses: { codex: { model: { follow: '' } }, claude: { model: 'x'.repeat(201) } }, triage: { harness: 'gemini', model: ['x'] } }), HARNESSES)).toMatchObject({
      errors: expect.arrayContaining([
        expect.objectContaining({ path: 'harnesses.codex.model', message: 'harnesses.codex.model must be a model ID or {"follow": family}.' }),
        expect.objectContaining({ path: 'triage.harness' }),
        expect.objectContaining({ path: 'harnesses.claude.model', message: 'harnesses.claude.model must be a model ID under 200 characters.' }),
        expect.objectContaining({ path: 'triage.model' }),
      ]),
    });
  });

  it('refuses a Models shown switch other than shown or hidden', () => {
    expect(parseIssues(JSON.stringify({ harnesses: { codex: { models: { 'gpt-6.1-sol': 'maybe' } } } }), HARNESSES)).toMatchObject({
      errors: [expect.objectContaining({ path: 'harnesses.codex.models.gpt-6.1-sol', message: 'harnesses.codex.models.gpt-6.1-sol must be one of shown, hidden.' })],
    });
  });

  it('fills defaults for an empty object', () => {
    expect(parseSettings('{}', HARNESSES)).toEqual({
      settings: {
        plugins: [],
        sessions: { concurrency: 2, nodePath: 'node', artifactsFolder: '', autoStart: true },
        models: { default: { harness: 'claude' } },
        harnesses: { claude: { model: '', effort: '', speed: '', providers: {}, models: {}, permissionMode: 'auto', mode: 'structured', enabled: true, path: '', codeMode: false }, codex: { enabled: true, path: '', model: '', effort: '', speed: '', providers: {}, models: {}, permissionMode: 'auto' } },
        triage: { harness: '', model: '', effort: '', concurrency: 2, timeoutSeconds: 180 },
        repos: [],
        sources: {},
        schedules: {},
        projects: {},
        web: { port: 47616, iframeBrowser: false, allowedHosts: [], allowedLogins: [], tailscale: false, autoPair: false, messageTimes: false, focusMode: true, dictation: 'browser-dictation', holdToTalk: false, holdToTalkKey: 'Ctrl+Space', language: 'system', appearance: { scheme: 'system', theme: { light: '', dark: '' } }, background: { light: { dim: 60, blur: 24 }, dark: { dim: 60, blur: 24 } } },
        ui: { extremeEffort: false },
        updates: { check: true },
      },
      warnings: [],
    });
  });

  it('allows all as a source name after volume reporting was removed', () => {
    expect(parseSettings(JSON.stringify({ ...PROJECTS, sources: { all: { projectKey: 'p', kind: 'zoho' } } }), HARNESSES)).toMatchObject({ settings: { sources: { all: { project: 'p', kind: 'zoho' } } } });
  });

  it("warns of each plugin entry it cannot read, and of the earlier list with the map to paste, leaving out only those plugins", () => {
    const parsed = (plugins: unknown) => {
      const result = parseSettings(JSON.stringify({ plugins }), HARNESSES);

      return 'settings' in result ? { plugins: result.settings.plugins, warnings: result.warnings.map((issue) => [issue.path, issue.message]) } : result;
    };
    const folderWarning = (id: string) => [`plugins.${id}.path`, `plugins.${id}.path must be the plugin's folder under your home folder, starting with ~, as "~/volant-plugins/${id}".`];

    expect(parsed(['~/plugins/forum.mjs'])).toEqual({ plugins: [], warnings: [['plugins', 'plugins now maps each plugin\'s ID to its folder. Replace the list with "plugins": { "<id>": { "path": "<folder>" } }.']] });
    expect(parsed('~/plugins')).toEqual({ plugins: [], warnings: [['plugins', 'plugins must map each plugin\'s ID to its folder, as "plugins": { "<id>": { "path": "~/<folder>" } }.']] });
    // An entry with keys alone is kept: an included plugin's settings, or a plugin the registry names as missing.
    expect(parsed({ 'Week Log': { path: '~/week-log' }, abs: { path: 'D:/plugins/abs' }, bare: '~/bare', none: {}, meter: { days: 3 }, 'week-log': { path: '~/volant-plugins/week-log', days: 3 } })).toEqual({
      plugins: [{ id: 'none', options: {} }, { id: 'meter', options: { days: 3 } }, { id: 'week-log', path: '~/volant-plugins/week-log', options: { days: 3 } }],
      warnings: [['plugins.Week Log', "plugins.Week Log: a plugin's ID must be lowercase letters, digits and hyphens."], folderWarning('abs'), ['plugins.bare', 'plugins.bare must be an object of the plugin\'s settings, as "bare": { "path": "~/volant-plugins/bare" }.']],
    });
  });

  it("reads Browse's added repositories as owner/name, once each, and warns of anything else", () => {
    const parsed = (pluginRepositories: unknown) => {
      const result = parseSettings(JSON.stringify({ pluginRepositories }), HARNESSES);

      return 'settings' in result ? { repositories: result.settings.pluginRepositories, warnings: result.warnings.map((issue) => [issue.path, issue.message]) } : result;
    };

    expect(parsed(['quietfern/volant-notes', 'QuietFern/Volant-Notes', 'https://github.com/a/b', 7])).toEqual({
      repositories: ['quietfern/volant-notes'],
      warnings: [['pluginRepositories[2]', 'Each of pluginRepositories names a GitHub repository as owner/name.'], ['pluginRepositories[3]', 'Each of pluginRepositories names a GitHub repository as owner/name.']],
    });
    expect(parsed('quietfern/volant-notes')).toEqual({ repositories: undefined, warnings: [['pluginRepositories', 'pluginRepositories must be a list of GitHub repositories, as ["octo/volant-notes"].']] });
  });

  it("reads off and a release pin, keeps them out of a plugin's own keys, and warns of an off or a pin it cannot read", () => {
    const release = { repository: 'https://github.com/octo/volant-forum', repoId: 7, tag: 'v1.0.0', commit: 'c'.repeat(40), sha256: 'a'.repeat(64) };
    const result = parseSettings(
      JSON.stringify({ plugins: { forum: { path: '~/plugins/forum', off: true, release, board: 7 }, desk: { path: '~/plugins/desk', off: false }, notes: { path: '~/plugins/notes', off: 'yes' }, pinned: { release }, torn: { release: { ...release, sha256: 'x' } } } }),
      HARNESSES,
    );

    expect('settings' in result ? [result.settings.plugins, result.warnings.map((issue) => issue.message)] : result).toEqual([
      [{ id: 'forum', path: '~/plugins/forum', release, off: true, options: { board: 7 } }, { id: 'desk', path: '~/plugins/desk', options: {} }, { id: 'pinned', release, options: {} }],
      ['plugins.notes.off must be true or false.', 'plugins.torn.release must be { repository, repoId, tag, commit, sha256 } as Volant Code wrote it. Install the plugin again.'],
    ]);
  });

  it('reads every value and passes source-specific keys through', () => {
    const result = parseSettings(
      JSON.stringify({
        plugins: { forum: { path: '~/plugins/forum' }, desk: { path: '~\\plugins\\desk', board: 7 } },
        sessions: { concurrency: 10, nodePath: 'C:/nodejs/node.exe', artifactsFolder: '.wip/artifacts', autoStart: false },
        // The retired models.generations loads without a warning.
        models: { default: { harness: 'codex' }, generations: 'every' },
        harnesses: { claude: { permissionMode: 'acceptEdits', model: 'opus', effort: 'high', mode: 'terminal', path: '/opt/claude/bin/claude', codeMode: true, models: { 'claude-opus-5': 'shown' } }, codex: { path: '/opt/codex/bin/codex', permissionMode: 'acceptEdits', model: 'gpt-6', speed: 'priority', providers: { google: 'hidden' } } },
        triage: { model: 'claude-sonnet-5', concurrency: 1, timeoutSeconds: 60 },
        repos: [{ name: 'acme/widgets', folder: 'D:/git/widgets', projectKey: 'p' }],
        ...PROJECTS,
        sources: {
          github: { projectKey: 'p', pollIntervalSeconds: 300, triagePlaybook: 'triage:github', setupPrompt: '/init-worktree {{ticket.sourceKey}}', repo: 'acme/widgets', logins: ['work-login'] },
        },
        web: { port: 0, iframeBrowser: true, allowedHosts: ['PC.tailnet.ts.net', 'pc.tailnet.ts.net '], allowedLogins: ['Alex@Example.com'], tailscale: true, messageTimes: true, focusMode: true, dictation: 'off', holdToTalk: true, holdToTalkKey: 'ctrl + shift + k', appearance: { scheme: 'light' }, background: { light: { dim: 75, blur: 30 }, dark: { dim: 30, blur: 0 } } },
      }), HARNESSES
    );

    expect(result).toEqual({
      settings: {
        plugins: [{ id: 'forum', path: '~/plugins/forum', options: {} }, { id: 'desk', path: '~\\plugins\\desk', options: { board: 7 } }],
        sessions: { concurrency: 10, nodePath: 'C:/nodejs/node.exe', artifactsFolder: '.wip/artifacts', autoStart: false },
        models: { default: { harness: 'codex' } },
        harnesses: { claude: { model: 'opus', effort: 'high', speed: '', providers: {}, models: { 'claude-opus-5': 'shown' }, permissionMode: 'acceptEdits', mode: 'terminal', enabled: true, path: '/opt/claude/bin/claude', codeMode: true }, codex: { enabled: true, path: '/opt/codex/bin/codex', model: 'gpt-6', effort: '', speed: 'priority', providers: { google: 'hidden' }, models: {}, permissionMode: 'acceptEdits' } },
        triage: { harness: '', model: 'claude-sonnet-5', effort: '', concurrency: 1, timeoutSeconds: 60 },
        repos: [{ name: 'acme/widgets', folder: 'D:/git/widgets', project: 'p' }],
        sources: {
          github: {
            project: 'p',
            kind: 'github',
            pollIntervalSeconds: 300,
            repository: '',
            triagePlaybook: 'triage:github',
            setupPrompt: '/init-worktree {{ticket.sourceKey}}',
            namespace: '',
            options: { repo: 'acme/widgets', logins: ['work-login'] },
          },
        },
        projects: PROJECT_SETTINGS,
        schedules: {},
        web: { port: 0, iframeBrowser: true, allowedHosts: ['pc.tailnet.ts.net'], allowedLogins: ['alex@example.com'], tailscale: true, autoPair: false, messageTimes: true, focusMode: true, dictation: 'off', holdToTalk: true, holdToTalkKey: 'Ctrl+Shift+K', language: 'system', appearance: { scheme: 'light', theme: { light: '', dark: '' } }, background: { light: { dim: 75, blur: 30 }, dark: { dim: 30, blur: 0 } } },
        ui: { extremeEffort: false },
        updates: { check: true },
      },
      warnings: [],
    });
  });

  it('reads Focus mode, defaults it to on, and refuses the retired foldReplyDetails key', () => {
    const fold = (web: Record<string, unknown>) => {
      const result = parseSettings(JSON.stringify({ web }), HARNESSES);

      return 'settings' in result ? result.settings.web.focusMode : result.errors;
    };

    expect(fold({})).toBe(true);
    expect(fold({ focusMode: false })).toBe(false);
    expect(fold({ focusMode: true })).toBe(true);
    expect(fold({ focusMode: 'yes' })).toEqual(['web.focusMode must be true or false.']);
    expect(fold({ foldReplyDetails: true })).toEqual(['web.foldReplyDetails is not a setting.']);
  });

  it('reads the hold-to-talk key in its usual form, and refuses one that types, that the page keeps for itself, or that names no key', () => {
    const read = (holdToTalkKey: unknown) => parseSettings(JSON.stringify({ web: { holdToTalkKey } }), HARNESSES);
    const refused = 'web.holdToTalkKey must be a key with Ctrl, Alt or Meta, such as Ctrl+Space, or an F-key. Enter, Esc, Tab, Backspace and Alt+Space are not allowed.';

    for (const [given, taken] of [['F8', 'F8'], ['cmd+space', 'Meta+Space'], ['Alt+Shift+1', 'Alt+Shift+1'], ['Control+Option+Backquote', 'Ctrl+Alt+Backquote']]) {
      expect(read(given), given).toMatchObject({ settings: { web: { holdToTalkKey: taken } } });
    }

    for (const given of ['Space', 'K', 'Shift+K', 'Ctrl+Enter', 'Ctrl+Escape', 'Ctrl+Tab', 'Alt+Space', 'Ctrl', 'Ctrl+Ctrl+K', 'Hyper+K', '', 'Ctrl+Space+K', 'Alt+Ctrl']) {
      expect(read(given), given).toEqual({ errors: [refused] });
    }

    expect(read(5)).toEqual({ errors: ['web.holdToTalkKey must be a string.'] });
  });

  it('reads the language, the pseudo-language too, and refuses one it does not have', () => {
    const read = (language: unknown) => parseSettings(JSON.stringify({ web: { language } }), HARNESSES);

    for (const language of ['system', 'en', 'en-XA']) expect(read(language)).toMatchObject({ settings: { web: { language } } });
    expect(read('tlh')).toEqual({ errors: ['web.language must be one of system, en, en-XA.'] });
  });

  it('reads Show extreme effort levels from ui.extremeEffort, off by default, and refuses another ui key or a value that is not true or false', () => {
    expect(parseSettings('{"ui":{"extremeEffort":true}}', HARNESSES)).toMatchObject({ settings: { ui: { extremeEffort: true } } });
    expect(parseSettings('{}', HARNESSES)).toMatchObject({ settings: { ui: { extremeEffort: false } } });
    expect(parseSettings('{"updates":{"check":false}}', HARNESSES)).toMatchObject({ settings: { updates: { check: false } } });
    expect(parseSettings('{"ui":{"extremeEffort":"yes","effort":1}}', HARNESSES)).toEqual({ errors: ['ui.effort is not a setting.', 'ui.extremeEffort must be true or false.'] });
  });

  it('refuses a web port outside 0 to 65535 and other web keys', () => {
    expect(parseSettings('{"web":{"port":65536,"host":"0.0.0.0"}}', HARNESSES)).toEqual({ errors: ['web.host is not a setting.', 'web.port must be a whole number from 0 to 65535.'] });
    expect(parseSettings('{"web":{"port":1.5}}', HARNESSES)).toEqual({ errors: ['web.port must be a whole number from 0 to 65535.'] });
    expect(parseSettings('{"web":{"iframeBrowser":"yes"}}', HARNESSES)).toEqual({ errors: ['web.iframeBrowser must be true or false.'] });
    expect(parseSettings('{"web":{"messageTimes":1}}', HARNESSES)).toEqual({ errors: ['web.messageTimes must be true or false.'] });
  });

  it("refuses a background or a scheme's that is not an object, Dim or Blur outside their ranges, and other background keys", () => {
    const errors = (web: unknown) => {
      const result = parseSettings(JSON.stringify({ web }), HARNESSES);

      return 'errors' in result ? result.errors : [];
    };

    expect(errors({ background: 'dusk.png' })).toEqual(['web.background must be an object.']);
    expect(errors({ background: { light: 'dusk.png' } })).toEqual(['web.background.light must be an object.']);
    // Dim and Blur sit under a scheme, so the shape before the schemes is refused.
    expect(errors({ background: { dim: 40 } })).toEqual(['web.background.dim is not a setting.']);
    expect(errors({ background: { dark: { dim: 91, blur: -1, fit: 'cover' } } })).toEqual(['web.background.dark.fit is not a setting.', expect.stringMatching(/^web\.background\.dark\.dim must be a whole number from 0 to 90\./), expect.stringMatching(/^web\.background\.dark\.blur must be a whole number from 0 to 48\./)]);
    expect(errors({ background: { light: { dim: 90, blur: 48 }, dark: { dim: 0, blur: 0 } } })).toEqual([]);
  });

  it('reads the color scheme as system, light or dark, system when unset, and refuses any other value or appearance key', () => {
    const read = (web: unknown) => {
      const result = parseSettings(JSON.stringify({ web }), HARNESSES);

      return 'settings' in result ? result.settings.web.appearance : result.errors;
    };

    const none = { light: '', dark: '' };

    expect(read({})).toEqual({ scheme: 'system', theme: none });

    for (const scheme of ['system', 'light', 'dark']) {
      expect(read({ appearance: { scheme } })).toEqual({ scheme, theme: none });
    }

    expect(read({ appearance: 'dark' })).toEqual(['web.appearance must be an object.']);
    expect(read({ appearance: { scheme: 'Dark' } })).toEqual(['web.appearance.scheme must be one of system, light, dark.']);
    expect(read({ appearance: { scheme: true } })).toEqual(['web.appearance.scheme must be a string.']);
    expect(read({ appearance: { accent: '#f00' } })).toEqual(['web.appearance.accent is not a setting.']);
  });

  it("reads each scheme's theme by ID, empty for 2026's, and refuses another key or a value that is not text", () => {
    const read = (theme: unknown) => {
      const result = parseSettings(JSON.stringify({ web: { appearance: { theme } } }), HARNESSES);

      return 'settings' in result ? result.settings.web.appearance.theme : result.errors;
    };

    expect(read({ dark: 'monokai' })).toEqual({ light: '', dark: 'monokai' });
    expect(read({ light: 'github-light-default', dark: '' })).toEqual({ light: 'github-light-default', dark: '' });
    expect(read({ dark: 3 })).toEqual(['web.appearance.theme.dark must be a string.']);
    expect(read({ contrast: 'high' })).toEqual(['web.appearance.theme.contrast is not a setting.']);
  });

  it("reads each scheme's Dim and Blur on its own, an unset scheme at the defaults", () => {
    const result = parseSettings(JSON.stringify({ web: { background: { dark: { dim: 40 } } } }), HARNESSES);

    expect('settings' in result ? result.settings.web.background : result).toEqual({ light: { dim: 60, blur: 24 }, dark: { dim: 40, blur: 24 } });
  });

  it('refuses a remote host with a port, a scheme, an IP address or one label, a login with spaces, and a tailscale that is not true or false', () => {
    const hosts = 'web.allowedHosts must be a list of host names such as pc.tailnet.ts.net, without a port.';

    for (const host of ['pc.tailnet.ts.net:443', 'https://pc.tailnet.ts.net', '100.64.0.1', 'localhost', '', '*.ts.net', 'pc..ts.net']) {
      expect(parseSettings(JSON.stringify({ web: { allowedHosts: [host] } }), HARNESSES)).toEqual({ errors: [hosts] });
    }

    expect(parseSettings('{"web":{"allowedHosts":"pc.tailnet.ts.net"}}', HARNESSES)).toEqual({ errors: [hosts] });
    expect(parseSettings('{"web":{"allowedLogins":["alex example"]}}', HARNESSES)).toEqual({ errors: ['web.allowedLogins must be a list of logins without spaces.'] });
    expect(parseSettings('{"web":{"tailscale":"yes"}}', HARNESSES)).toEqual({ errors: ['web.tailscale must be true or false.'] });
  });

  it('refuses web.remoteHosts and web.remoteLogins, the older names of web.allowedHosts and web.allowedLogins', () => {
    expect(parseSettings('{"web":{"remoteHosts":["pc.tail.ts.net"],"remoteLogins":["a@example.com"]}}', HARNESSES)).toEqual({ errors: ['web.remoteHosts is not a setting.', 'web.remoteLogins is not a setting.'] });
  });

  it('refuses the voice section, whose settings moved to web', () => {
    expect(parseSettings('{"voice":{"briefReplies":true,"needsYouSound":false}}', HARNESSES)).toEqual({ errors: ['settings.voice is not a setting.'] });
  });

  it('ignores the retired alerts section, whatever it holds, with a warning', () => {
    const warning = { path: 'alerts', message: "alerts is no longer a setting and is ignored: each device now chooses its alerts in the bell's panel, under \"This device\".", scope: 'warning' };

    expect(parseSettings('{"alerts":{"surface":"system","needsYouSound":false}}', HARNESSES)).toMatchObject({ warnings: [warning] });
    expect(parseSettings('{"alerts":"web"}', HARNESSES)).toMatchObject({ warnings: [warning] });
    expect(parseSettings('{}', HARNESSES)).toMatchObject({ warnings: [] });
  });

  it('fills defaults for a source that sets nothing', () => {
    expect(parseSettings(JSON.stringify({ ...PROJECTS, sources: { forum: { projectKey: 'p' } } }), HARNESSES)).toEqual({
      settings: expect.objectContaining({
        sources: { forum: { project: 'p', kind: 'forum', pollIntervalSeconds: 300, repository: '', triagePlaybook: '', setupPrompt: '', namespace: '', options: {} } },
      }),
      warnings: [],
    });
  });

  it('refuses sources.adhoc, whose folder moved to repos, and the old repoRoot keys', () => {
    expect(parseSettings(JSON.stringify({ sources: { adhoc: {} } }), HARNESSES)).toEqual({ errors: ['sources.adhoc: list its folder in Settings › Repositories.'] });
    expect(parseSettings(JSON.stringify({ ...PROJECTS, sources: { github: { projectKey: 'p', repoRoot: 'D:/git/widgets' } }, schedules: { nightly: { projectKey: 'p', playbook: 'ops:x', repoRoot: 'D:/git/widgets' } } }), HARNESSES)).toEqual({
      errors: [
        'sources.github.repoRoot is no longer a setting. List the folder in Settings › Repositories.',
        'schedules.nightly.repoRoot is no longer a setting. List the folder in Settings › Repositories.',
        'schedules.nightly.repo must name a repository in Settings › Repositories.',
      ],
    });
  });

  describe('repos', () => {
    /** `entries`, each object given project p. */
    const repos = (entries: unknown, rest: Record<string, unknown> = {}) =>
      parseIssues(JSON.stringify({ ...PROJECTS, repos: Array.isArray(entries) ? entries.map((entry) => (typeof entry === 'object' && entry !== null ? { projectKey: 'p', ...entry } : entry)) : entries, ...rest }), HARNESSES);

    it('reads each entry in order, and lets sources and schedules name one', () => {
      const listed = [
        { name: 'acme/app', folder: 'D:\\git\\app' },
        { name: 'acme/owner.github.io', folder: '/home/me/site' },
        { name: 'notes', folder: 'D:/notes' },
      ];

      expect(repos(listed, { sources: { desk: { projectKey: 'p', repository: 'notes' } }, schedules: { nightly: { projectKey: 'p', playbook: 'ops:x', repo: 'acme/app' } } })).toMatchObject({
        settings: { repos: listed, sources: { desk: { repository: 'notes', options: {} } }, schedules: { nightly: { repo: 'acme/app' } } },
      });
    });

    it('refuses a bad name, a repeated name or folder, a relative folder and other keys, each at its entry', () => {
      expect(
        repos([
          { name: 'acme/app', folder: 'D:/git/app' },
          { name: 'Acme/App', folder: 'D:/git/other' },
          { name: 'acme/app', folder: 'D:/git/third' },
          { name: 'site', folder: 'd:\\git\\app\\' },
          { name: 'a/b/c', folder: 'git/app', branch: 'main' },
          { name: '', folder: '' },
          'D:/git/app',
        ]),
      ).toEqual({
        errors: [
          { path: 'repos[1].name', message: 'repos[1].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', scope: 'file' },
          { path: 'repos[2].name', message: 'repos[2].name: acme/app is listed twice.', scope: 'file' },
          { path: 'repos[3].folder', message: 'repos[3].folder: d:\\git\\app\\ is already listed as acme/app.', scope: 'file' },
          { path: 'repos[4].branch', message: 'repos[4].branch is not a setting.', scope: 'file' },
          { path: 'repos[4].name', message: 'repos[4].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', scope: 'file' },
          { path: 'repos[4].folder', message: 'repos[4].folder must be an absolute path.', scope: 'file' },
          { path: 'repos[5].name', message: 'repos[5].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', scope: 'file' },
          { path: 'repos[5].folder', message: 'repos[5].folder must be an absolute path.', scope: 'file' },
          { path: 'repos[6]', message: 'repos[6] must be an object with a name and a folder.', scope: 'file' },
        ],
      });
      expect(repos({ app: 'D:/git/app' })).toEqual({ errors: [{ path: 'repos', message: 'repos must be a list of repositories, each with a name and a folder.', scope: 'file' }] });
    });

    it('reads the command folder of a repository and a project, empty or left out for none, and refuses a relative one', () => {
      const parsed = parseSettings(JSON.stringify({ projects: { p: { name: 'P', commandFolder: '/home/me/p' }, q: { name: 'Q', commandFolder: '' } }, repos: [{ name: 'a', folder: 'D:/a', commandFolder: 'D:/commands', projectKey: 'p' }, { name: 'b', folder: 'D:/b', commandFolder: '', projectKey: 'p' }] }), HARNESSES);

      expect(parsed).toMatchObject({ settings: { projects: { p: { commandFolder: '/home/me/p' } }, repos: [{ name: 'a', commandFolder: 'D:/commands' }, { name: 'b' }] } });
      expect('settings' in parsed && ['commandFolder' in parsed.settings.projects['q']!, 'commandFolder' in parsed.settings.repos[1]!]).toEqual([false, false]);
      expect(repos([{ name: 'a', folder: 'D:/a', commandFolder: 'commands' }])).toEqual({ errors: [{ path: 'repos[0].commandFolder', message: 'repos[0].commandFolder must be an absolute path, or empty.', scope: 'file' }] });
    });

    it('reads a base each entry compares its changes against, empty or left out for the default, and refuses one that is no branch name', () => {
      expect(repos([{ name: 'acme/app', folder: 'D:/git/app', base: 'origin/develop' }, { name: 'notes', folder: 'D:/notes', base: '' }, { name: 'site', folder: 'D:/site' }])).toMatchObject({
        settings: { repos: [{ name: 'acme/app', folder: 'D:/git/app', base: 'origin/develop' }, { name: 'notes', folder: 'D:/notes' }, { name: 'site', folder: 'D:/site' }] },
      });

      const message = (index: number) => `repos[${index}].base must be a branch as git names it, such as origin/develop, or empty for the remote's default branch.`;

      expect(repos([{ name: 'a', folder: 'D:/a', base: '--upload-pack=x' }, { name: 'b', folder: 'D:/b', base: 'main..x' }, { name: 'c', folder: 'D:/c', base: 5 }])).toEqual({
        errors: [0, 1, 2].map((index) => ({ path: `repos[${index}].base`, message: message(index), scope: 'file' })),
      });
    });

    it("refuses a source's repository or a schedule's repo that names no entry", () => {
      expect(repos([{ name: 'acme/app', folder: 'D:/git/app' }], { sources: { desk: { projectKey: 'p', repository: 'notes' } }, schedules: { nightly: { projectKey: 'p', playbook: 'ops:x', repo: 'acme/site' } } })).toEqual({
        errors: [
          { path: 'sources.desk.repository', message: 'sources.desk.repository names notes, which is not in Settings › Repositories.', scope: 'file' },
          { path: 'schedules.nightly.repo', message: 'schedules.nightly.repo names acme/site, which is not in Settings › Repositories.', scope: 'file' },
        ],
      });
    });
  });

  it('keeps plain relative folders without trailing slashes or repeats', () => {
    const parsed = parseSettings(JSON.stringify({ ...PROJECTS, sources: { github: { projectKey: 'p', explorerFolders: ['out/reports/', 'tmp', 'tmp'] } } }), HARNESSES);

    expect('settings' in parsed && parsed.settings.sources['github']).toMatchObject({ explorerFolders: ['out/reports', 'tmp'], options: {} });
  });

  it('refuses folders that are not plain or are hidden', () => {
    for (const folders of ['"out"', '["../x"]', '["/abs"]', '["C:/x"]', '["a\\\\b"]', '["a//b"]', '[".git"]', '["pkg/node_modules"]', '[""]', '[1]']) {
      expect(parseSettings(`{"projects":{"p":{"name":"Widgets"}},"sources":{"github":{"projectKey":"p","explorerFolders":${folders}}}}`, HARNESSES)).toEqual({ errors: [expect.stringMatching(/^sources\.github\.explorerFolders must be a list of folders relative to the worktree/)] });
    }
  });

  it('rejects invalid JSON and a non-object', () => {
    expect(parseSettings('{', HARNESSES)).toEqual({ errors: [expect.stringMatching(/^settings\.json is not valid JSON: /)] });
    expect(parseSettings('[]', HARNESSES)).toEqual({ errors: ['settings.json must contain a JSON object.'] });
  });

  it('lists every invalid value, and ignores the retired sessions.installHooks', () => {
    const result = parseSettings(
      JSON.stringify({
        extra: 1,
        sessions: { concurrency: 11, dailyLimit: 20, nodePath: '', installHooks: 'yes', autoStart: 'off', other: true },
        harnesses: { claude: { permissionMode: 'yolo', model: 3, path: 7, codeMode: 'on' }, codex: { permissionMode: 'plan', model: 1, sandbox: 'x' } },
        triage: { concurrency: 0, timeoutSeconds: 1.5 },
        ...PROJECTS,
        sources: { github: { projectKey: 'p', enabled: 'true', pollIntervalSeconds: 5 }, zoho: 'on' },
      }), HARNESSES
    );

    expect(result).toEqual({
      errors: [
        'settings.extra is not a setting.',
        'sessions.dailyLimit is not a setting.',
        'sessions.other is not a setting.',
        'sessions.concurrency must be a whole number from 1 to 10.',
        'sessions.nodePath must be a path.',
        'sessions.autoStart must be true or false.',
        // Each harness's settings, in the order it declares them, follow the shared ones.
        'harnesses.claude.model must be a model ID or {"follow": family}.',
        'harnesses.claude.permissionMode must be one of acceptEdits, auto, bypassPermissions.',
        'harnesses.claude.path must be a string.',
        'harnesses.claude.codeMode must be true or false.',
        'harnesses.codex.sandbox is not a setting.',
        'harnesses.codex.model must be a model ID or {"follow": family}.',
        'harnesses.codex.permissionMode must be one of acceptEdits, auto, bypassPermissions.',
        'triage.concurrency must be a whole number of at least 1.',
        'triage.timeoutSeconds must be a whole number of at least 1.',
        "sources.github.enabled is not a setting. Turn a source on or off in the list's header.",
        'sources.github.pollIntervalSeconds must be a whole number of at least 10.',
        'sources.zoho must be an object.',
        'sources.zoho.projectKey must name a project of the project picker in Settings.',
      ],
    });
  });

  it('takes a sessions.nodePath with forward slashes, and refuses one a shell would split or that is not node', () => {
    const nodePath = (value: string) => parseSettings(JSON.stringify({ sessions: { nodePath: value } }), HARNESSES);
    const refused = { errors: ['sessions.nodePath must be a path to node or node.exe with no spaces or shell characters.'] };

    expect(nodePath('C:\\nodejs\\node.exe')).toMatchObject({ settings: { sessions: { nodePath: 'C:/nodejs/node.exe' } } });
    expect(nodePath('/home/me/.nvm/versions/node/v24.18.0/bin/node')).toMatchObject({ settings: { sessions: { nodePath: '/home/me/.nvm/versions/node/v24.18.0/bin/node' } } });
    expect(nodePath('C:/Program Files/nodejs/node.exe')).toEqual(refused);
    expect(nodePath('/opt/node;rm/node')).toEqual(refused);
    expect(nodePath('$HOME/bin/node')).toEqual(refused);
    expect(nodePath('/usr/bin/bun')).toEqual(refused);
    expect(nodePath('/usr/bin/nodejs')).toEqual(refused);
  });

  it('takes a source\'s kind from its name unless it sets one, so one plugin can read several sources', () => {
    const result = parseSettings(JSON.stringify({ ...PROJECTS, sources: { github: { projectKey: 'p' }, 'widgets-dashboard': { projectKey: 'p', kind: 'github' } } }), HARNESSES);
    const sources = 'settings' in result ? result.settings.sources : {};

    expect(sources['github']?.kind).toBe('github');
    expect(sources['widgets-dashboard']).toMatchObject({ kind: 'github', options: {} });
  });

  it('rejects a source name that is not lowercase letters, digits and hyphens, or is a built-in source', () => {
    expect(parseSettings(JSON.stringify({ ...PROJECTS, sources: { 'Widgets Dashboard': { projectKey: 'p' }, schedule: {}, adhoc: { kind: 'github' }, kindless: { projectKey: 'p', kind: 3 } } }), HARNESSES)).toEqual({
      errors: [
        "sources.Widgets Dashboard: a source's name must be lowercase letters, digits and hyphens.",
        'sources.schedule: schedules are set under schedules.',
        'sources.adhoc: list its folder in Settings › Repositories.',
        'sources.kindless.kind must be a string.',
      ],
    });
  });

  it('rejects a section that is not an object', () => {
    expect(parseSettings('{"sessions":[]}', HARNESSES)).toEqual({ errors: ['sessions must be an object.'] });
    expect(parseSettings('{"harnesses":{"codex":"on"}}', HARNESSES)).toEqual({ errors: ['harnesses.codex must be an object.'] });
    expect(parseSettings('{"playbooks":[]}', HARNESSES)).toEqual({ errors: ['playbooks must be an object.'] });
  });

  it('accepts playbooks without reading them, so an invalid playbook does not reject the file', () => {
    expect(parseSettings(JSON.stringify({ ...PROJECTS, playbooks: { 'dev:x': { projectKey: 'p', reports: 'done' } } }), HARNESSES)).toEqual(parseSettings(JSON.stringify(PROJECTS), HARNESSES));
  });

  describe('projects', () => {
    const ID = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
    const projects = (entries: unknown) => parseSettings(JSON.stringify({ projects: entries }), HARNESSES);

    it("reads a project's name, trimmed, and the environment that manages it, its address in the form compared", () => {
      expect(projects({ 'acme-storefront': { name: ' ACME Storefront ', managedBy: { id: ID, address: 'HTTPS://Desktop.Example.ts.net/' } }, 'home-lab': { name: 'Home lab', managedBy: { id: ID } } })).toEqual({
        settings: expect.objectContaining({
          projects: {
            'acme-storefront': { name: 'ACME Storefront', managedBy: { id: ID, address: 'https://desktop.example.ts.net' } },
            'home-lab': { name: 'Home lab', managedBy: { id: ID, address: null } },
          },
        }),
        // Several projects are read with no warning; each page shows the one it chose.
        warnings: [],
      });
    });

    it('takes a project without managedBy as managed by no environment named', () => {
      expect(projects({ 'acme-storefront': { name: 'ACME Storefront' } })).toMatchObject({ settings: { projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: null } } } });
    });

    it("reads a project's autoStart of an earlier version with a warning, and refuses an entry that names no project or a repository of another project", () => {
      expect(projects({ p: { name: 'Widgets', autoStart: false } })).toMatchObject({ settings: { projects: { p: { name: 'Widgets', managedBy: null, autoStart: false } } }, warnings: [{ path: 'projects.p.autoStart', scope: 'warning', message: expect.stringContaining('is ignored') }] });
      expect(
        parseIssues(
          JSON.stringify({
            projects: { p: { name: 'Widgets' }, q: { name: 'Gadgets' } },
            repos: [{ name: 'widgets', folder: 'D:/git/widgets', projectKey: 'p' }, { name: 'notes', folder: 'D:/notes' }],
            playbooks: { 'ops:x': { projectKey: 'nowhere' } },
            sources: { desk: { projectKey: 'q', repository: 'widgets' } },
            schedules: { nightly: { projectKey: 'q', playbook: 'ops:y', repo: 'widgets' } },
          }),
          HARNESSES,
        ),
      ).toMatchObject({
        errors: [
          { path: 'repos[1].projectKey', message: 'repos[1].projectKey must name a project of the project picker in Settings.' },
          { path: 'playbooks.ops:x.projectKey', message: 'playbooks.ops:x.projectKey must name a project of the project picker in Settings.' },
          { path: 'sources.desk.repository', message: 'sources.desk.repository names widgets, which is in project p, not q.' },
          { path: 'schedules.nightly.repo', message: 'schedules.nightly.repo names widgets, which is in project p, not q.' },
        ],
      });
    });

    it.each<[string, unknown, string]>([
      ['a key that is not lowercase letters, digits and hyphens', { 'ACME store': { name: 'ACME' } }, "projects.ACME store: a project's key must be lowercase letters, digits and hyphens."],
      ['an empty name', { acme: { name: '  ' } }, 'projects.acme.name must be a name of 1 to 80 characters.'],
      ['no name', { acme: {} }, 'projects.acme.name must be a name of 1 to 80 characters.'],
      ['a name of 81 characters', { acme: { name: 'a'.repeat(81) } }, 'projects.acme.name must be a name of 1 to 80 characters.'],
      ['a key it does not know', { acme: { name: 'ACME', sources: [] } }, 'projects.acme.sources is not a setting.'],
      ['managedBy that is not an object', { acme: { name: 'ACME', managedBy: 'https://pc.example.ts.net' } }, 'projects.acme.managedBy must be an object.'],
      ['an ID that is not a UUID', { acme: { name: 'ACME', managedBy: { id: 'desktop' } } }, "projects.acme.managedBy.id must be an environment's ID, as Settings › This environment shows it."],
      ['an ID in capitals', { acme: { name: 'ACME', managedBy: { id: ID.toUpperCase() } } }, "projects.acme.managedBy.id must be an environment's ID, as Settings › This environment shows it."],
      ...['', 'http://pc.example.ts.net', 'https://100.64.0.1', 'https://pc.example.ts.net:8443', 'https://pc.example.ts.net/page/', 'https://pc.example.ts.net?x=1', 'https://user@pc.example.ts.net', 'https://pc'].map(
        (address): [string, unknown, string] => [`the address ${address}`, { acme: { name: 'ACME', managedBy: { id: ID, address } } }, "projects.acme.managedBy.address must be an environment's page address, such as https://pc.tailnet.ts.net, with no port or path."],
      ),
    ])('refuses %s', (_case, entries, message) => {
      expect(projects(entries)).toEqual({ errors: [message] });
    });
  });

  describe('schedules', () => {
    const listed = [
      { name: 'widgets', folder: 'D:/git/widgets', projectKey: 'p' },
      { name: 'research', folder: 'D:/git/research', projectKey: 'p' },
      { name: 'r', folder: 'D:/r', projectKey: 'p' },
    ];
    /** `entries`, each object given project p. */
    const schedules = (entries: Record<string, unknown>) =>
      parseSettings(JSON.stringify({ ...PROJECTS, repos: listed, schedules: Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, typeof entry === 'object' && entry !== null ? { projectKey: 'p', ...entry } : entry])) }), HARNESSES);

    it('reads daily, weekly and monthly schedules, and one without a period, with the time in minutes after midnight', () => {
      expect(
        schedules({
          daily: { playbook: 'ops:a', repo: 'widgets', every: 'day', at: '00:00' },
          weekly: { playbook: 'ops:b', repo: 'widgets', every: 'week', day: 'fri', at: '12:30' },
          monthly: { playbook: 'ops:c', repo: 'research', every: 'month', day: 31, at: '23:59' },
          'by-hand': { playbook: 'ops:d', repo: 'research' },
        }),
      ).toEqual({
        settings: expect.objectContaining({
          schedules: {
            daily: { project: 'p', playbook: 'ops:a', repo: 'widgets', every: 'day', day: null, at: 0 },
            weekly: { project: 'p', playbook: 'ops:b', repo: 'widgets', every: 'week', day: 'fri', at: 750 },
            monthly: { project: 'p', playbook: 'ops:c', repo: 'research', every: 'month', day: 31, at: 1439 },
            'by-hand': { project: 'p', playbook: 'ops:d', repo: 'research', every: null, day: null, at: null },
          },
        }),
        warnings: [],
      });
    });

    it.each([
      ['a missing playbook and repository', {}, ['schedules.x.playbook must name a task playbook.', 'schedules.x.repo must name a repository in Settings › Repositories.']],
      ['an unknown key', { playbook: 'ops:a', repo: 'r', when: 'often' }, ['schedules.x.when is not a setting.']],
      ['an unknown period', { playbook: 'ops:a', repo: 'r', every: 'year', at: '09:00' }, ['schedules.x.every must be one of day, week, month.']],
      ['a weekly schedule without a day', { playbook: 'ops:a', repo: 'r', every: 'week', at: '09:00' }, ['schedules.x.day must be one of mon, tue, wed, thu, fri, sat, sun.']],
      ['a weekly schedule with a day number', { playbook: 'ops:a', repo: 'r', every: 'week', day: 5, at: '09:00' }, ['schedules.x.day must be a string.']],
      ['a weekly schedule with a misspelled day', { playbook: 'ops:a', repo: 'r', every: 'week', day: 'friday', at: '09:00' }, ['schedules.x.day must be one of mon, tue, wed, thu, fri, sat, sun.']],
      ['a monthly schedule without a day', { playbook: 'ops:a', repo: 'r', every: 'month', at: '09:00' }, ['schedules.x.day must be a whole number from 1 to 31.']],
      ['a monthly schedule on day 32', { playbook: 'ops:a', repo: 'r', every: 'month', day: 32, at: '09:00' }, ['schedules.x.day must be a whole number from 1 to 31.']],
      ['a daily schedule with a day', { playbook: 'ops:a', repo: 'r', every: 'day', day: 'mon', at: '09:00' }, ['schedules.x.day applies only to a weekly or monthly schedule.']],
      ['a schedule without a time', { playbook: 'ops:a', repo: 'r', every: 'day' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time past midnight', { playbook: 'ops:a', repo: 'r', every: 'day', at: '24:00' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time without a leading zero', { playbook: 'ops:a', repo: 'r', every: 'day', at: '9:00' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time on a by-hand schedule', { playbook: 'ops:a', repo: 'r', at: '09:00' }, ['schedules.x.at applies only with every.']],
    ])('refuses %s', (_name, entry, errors) => {
      expect(schedules({ x: entry })).toEqual({ errors });
    });

    it('refuses a name that is not lowercase letters, digits and hyphens, and a schedule that is not an object', () => {
      expect(schedules({ 'Self Review': { playbook: 'ops:a', repo: 'r' }, y: 'weekly' })).toEqual({
        errors: ["schedules.Self Review: a schedule's name must be lowercase letters, digits and hyphens.", 'schedules.y must be an object.', 'schedules.y.playbook must name a task playbook.', 'schedules.y.repo must name a repository in Settings › Repositories.', 'schedules.y.projectKey must name a project of the project picker in Settings.'],
      });
    });
  });
});

describe('parseSettings issues', () => {
  it('gives each error the settings path it concerns, with the file as its scope', () => {
    const result = parseIssues(JSON.stringify({ extra: 1, web: [], triage: { concurrency: 0 }, harnesses: { codex: { sandbox: 'x' } }, ...PROJECTS, sources: { Bad: { projectKey: 'p' }, gh: { projectKey: 'p', repoRoot: 'D:/{owner}', enabled: true } }, schedules: { s: { projectKey: 'p', every: 'week' } } }), HARNESSES);

    expect(result).toEqual({
      errors: [
        { path: 'extra', message: 'settings.extra is not a setting.', scope: 'file' },
        { path: 'harnesses.codex.sandbox', message: 'harnesses.codex.sandbox is not a setting.', scope: 'file' },
        { path: 'triage.concurrency', message: 'triage.concurrency must be a whole number of at least 1.', scope: 'file' },
        { path: 'sources.Bad', message: "sources.Bad: a source's name must be lowercase letters, digits and hyphens.", scope: 'file' },
        { path: 'sources.gh.enabled', message: "sources.gh.enabled is not a setting. Turn a source on or off in the list's header.", scope: 'file' },
        { path: 'sources.gh.repoRoot', message: 'sources.gh.repoRoot is no longer a setting. List the folder in Settings › Repositories.', scope: 'file' },
        { path: 'schedules.s.playbook', message: 'schedules.s.playbook must name a task playbook.', scope: 'file' },
        { path: 'schedules.s.repo', message: 'schedules.s.repo must name a repository in Settings › Repositories.', scope: 'file' },
        { path: 'schedules.s.day', message: 'schedules.s.day must be one of mon, tue, wed, thu, fri, sat, sun.', scope: 'file' },
        { path: 'schedules.s.at', message: 'schedules.s.at must be a time from 00:00 to 23:59, such as 09:00.', scope: 'file' },
        { path: 'web', message: 'web must be an object.', scope: 'file' },
      ],
    });
    expect(parseIssues('[]', HARNESSES)).toEqual({ errors: [{ path: '', message: 'settings.json must contain a JSON object.', scope: 'file' }] });
    expect(parseIssues('{', HARNESSES)).toEqual({ errors: [{ path: '', message: expect.stringMatching(/^settings\.json is not valid JSON: /), scope: 'file' }] });
  });

  it("reads a harness's whole number, list and map fields by their type", () => {
    const typed: HarnessDeclarations = [
      [
        'acme',
        {
          ...STUB_HARNESSES[0]![1],
          settings: {
            fields: [
              { key: 'retries', label: 'Retries', type: 'integer', default: 3 },
              { key: 'limit', label: 'Limit', type: 'integer' },
              { key: 'hosts', label: 'Hosts', type: 'list', default: ['a.example'] },
              { key: 'aliases', label: 'Aliases', type: 'map' },
            ],
            permissionModes: [],
            launch: { permissionMode: '', model: '' },
          },
        },
      ],
    ];
    const acme = (value: unknown) => {
      const result = parseIssues(JSON.stringify({ harnesses: { acme: value } }), typed);

      return 'settings' in result ? result.settings.harnesses['acme'] : result;
    };

    expect(acme({})).toEqual({ retries: 3, limit: 0, hosts: ['a.example'], aliases: {} });
    expect(acme({ retries: 5, limit: -2, hosts: ['b.example', 'c.example'], aliases: { o: 'opus' } })).toEqual({ retries: 5, limit: -2, hosts: ['b.example', 'c.example'], aliases: { o: 'opus' } });
    expect(acme({ retries: '5', limit: 1.5, hosts: 'b.example', aliases: { o: 1 } })).toEqual({
      errors: [
        { path: 'harnesses.acme.retries', message: 'harnesses.acme.retries must be a whole number.', scope: 'file' },
        { path: 'harnesses.acme.limit', message: 'harnesses.acme.limit must be a whole number.', scope: 'file' },
        { path: 'harnesses.acme.hosts', message: 'harnesses.acme.hosts must be a list of strings.', scope: 'file' },
        { path: 'harnesses.acme.aliases', message: 'harnesses.acme.aliases must be an object of strings.', scope: 'file' },
      ],
    });
  });

  it("refuses a harness's whole number outside the range it declares, and takes one inside it", () => {
    const ranged: HarnessDeclarations = [
      [
        'acme',
        {
          ...STUB_HARNESSES[0]![1],
          settings: {
            fields: [
              { key: 'retries', label: 'Retries', type: 'integer', default: 3, min: 1, max: 5 },
              { key: 'wait', label: 'Wait', type: 'integer', default: 30, min: 10, unit: 's' },
            ],
            permissionModes: [],
            launch: { permissionMode: '', model: '' },
          },
        },
      ],
    ];
    const acme = (value: unknown) => parseSettings(JSON.stringify({ harnesses: { acme: value } }), ranged);

    expect(acme({ retries: 5, wait: 10 })).toMatchObject({ settings: { harnesses: { acme: { retries: 5, wait: 10 } } } });
    expect(acme({ retries: 6, wait: 9 })).toEqual({ errors: ['harnesses.acme.retries must be a whole number from 1 to 5.', 'harnesses.acme.wait must be a whole number of at least 10.'] });
    expect(acme({ retries: 0 })).toEqual({ errors: ['harnesses.acme.retries must be a whole number from 1 to 5.'] });
  });
});

describe('manages', () => {
  const HERE = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
  const THERE = '0a1b2c3d-4e5f-4c3d-9e5f-6f0d2c4e8a1b';
  const projects = {
    acme: { name: 'Acme', managedBy: { id: HERE, address: null } },
    'home-lab': { name: 'Home lab', managedBy: { id: THERE, address: 'https://laptop.example.ts.net' } },
    side: { name: 'Side', managedBy: null },
  };

  it('answers for each project: one naming this environment or leaving managedBy out is managed here, one naming another is not', () => {
    expect(manages(projects, 'acme', HERE)).toBe(true);
    expect(manages(projects, 'home-lab', HERE)).toBe(false);
    expect(manages(projects, 'side', HERE)).toBe(true);
    expect(manages(projects, 'home-lab', THERE)).toBe(true);
    expect(manages(projects, 'acme', THERE)).toBe(false);
  });

  it('manages a project settings do not name, and no project', () => {
    expect(manages(projects, 'other', HERE)).toBe(true);
    expect(manages({}, null, HERE)).toBe(true);
  });
});
