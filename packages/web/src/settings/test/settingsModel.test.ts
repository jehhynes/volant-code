import { parseConfig, type Issue } from '@volant/shared/routes/settingsRoutes';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAt, readField, setAt, withCurrent, withoutEmptyHarnesses } from '../fields.js';
import { EMPTY_PLAYBOOK, playbookFields, playbookIssues } from '../pages/playbooks.js';
import { sourceFields } from '../pages/sources.js';
import { EditorState, bar, nav, pageView } from '../settingsModel.js';
import { errorField, errorPages, pageSections, settingsPage, settingsPaths } from '../settingsPage.js';
import { HARNESS_SETTINGS } from './harnessSettings.js';
import { SOURCE_FIELDS, config, issue } from './settingsConfig.js';

/**
 * The server's issues for settings.json files, with the field and page each one's message is placed on, or the playbook it is shown on; the
 * server's tests check that it gives these issues for these files.
 */
const PLACEMENT = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/settingsPlacement.json'), 'utf8')) as Array<{
  name: string;
  value: unknown;
  plugins?: 'forum';
  issues: Issue[];
  placed: Array<{ message: string; field?: string | null; page?: string | null; playbook?: string }>;
  /** Each playbook page's errors on no field and on each field, and each namespace table's errors by row. */
  playbooks?: Record<string, unknown>;
}>;

describe('the Settings model (settingsModel.ts)', () => {
  it('draws each harness the server offers from its declared settings: its card on Models and harnesses, its local-only fields only on this computer, and a playbook’s mode and model', () => {
    // Settings places the fields: an advanced path under Programs, another advanced field under Experiments, the rest on the harness's card.
    const acme = {
      fields: [
        { key: 'model', label: 'Model', type: 'text', default: '', hint: 'Acme’s default' },
        { key: 'mode', label: 'Permission mode', type: 'select', help: 'How Acme acts.', default: 'careful', options: ['careful', 'bold'] },
        { key: 'path', label: 'Acme path', type: 'path', default: 'acme', advanced: true },
        { key: 'fast', label: 'Fast Acme', type: 'boolean', default: true, advanced: true },
        { key: 'retries', label: 'Retries', type: 'integer', default: 3 },
      ],
      permissionModes: ['careful', 'bold'],
      launch: { permissionMode: 'mode', model: 'model' },
    };
    const state = new EditorState(parseConfig(config({ harnesses: { acme: { mode: 'bold' } } }, { harnesses: ['acme'], harnessLabels: { acme: 'Acme' }, harnessSettings: { acme } })));
    const modes = [{ value: 'careful', label: 'careful' }, { value: 'bold', label: 'bold' }];
    const [head, card, ...rest] = pageSections(state, 'harnesses');

    expect(rest).toEqual([]);
    expect(head!.fields[0]).toMatchObject({ path: 'models.default.harness', placeholder: 'acme', options: [{ value: 'acme', label: 'Acme' }] });
    // The card holds every field the harness declares; its local-only ones (`advanced`) only on this computer's page.
    expect(card).toEqual({
      heading: 'Acme',
      block: 'harness',
      harness: 'acme',
      fields: [
        { path: 'harnesses.acme.model', label: 'Model', kind: 'text', help: '', hint: 'Acme’s default' },
        { path: 'harnesses.acme.mode', label: 'Permission mode', kind: 'select', help: 'How Acme acts.', placeholder: 'careful', options: modes },
        { path: 'harnesses.acme.path', label: 'Acme path', kind: 'text', help: '', placeholder: 'acme' },
        { path: 'harnesses.acme.fast', label: 'Fast Acme', kind: 'boolean', help: '', fallback: true },
        { path: 'harnesses.acme.retries', label: 'Retries', kind: 'integer', help: '', placeholder: '3' },
      ],
    });
    expect(pageSections(state, 'harness:acme')).toEqual([card]);
    const paired = new EditorState(state.config, false);
    expect(pageSections(paired, 'harness:acme')[0]!.fields.map((field) => field.path)).toEqual(['harnesses.acme.model', 'harnesses.acme.mode', 'harnesses.acme.retries']);
    expect(pageSections(state, 'sessions')[0]!.fields.map((field) => field.path)).toEqual(['sessions.concurrency', 'sessions.autoStart', 'sessions.artifactsFolder']);
    expect(pageSections(state, 'advanced')[0]!.fields.map((field) => field.path)).toEqual(['sessions.nodePath']);

    const fields = playbookFields(state, EMPTY_PLAYBOOK);
    // The harness, model, effort and speed are one Model and harness selector, its companions carrying their errors to it.
    expect(fields.find((field) => field.path === 'model')).toMatchObject({ label: 'Model and harness', kind: 'model', companions: { harness: 'harness', effort: 'effort', speed: 'speed' } });
    expect(fields.find((field) => field.path === 'permissionMode')).toMatchObject({ help: 'How Acme acts.', options: [{ value: '', label: 'From Models and harnesses: bold' }, ...modes] });
    // A playbook of an agent the server does not offer has no modes to choose, and no default of another agent's.
    const other = playbookFields(state, { ...EMPTY_PLAYBOOK, harness: 'gone' });
    expect(other.find((field) => field.path === 'permissionMode')?.options).toEqual([{ value: '', label: 'From Models and harnesses: ' }]);
    expect(other.find((field) => field.path === 'model')?.kind).toBe('model');
  });

  it("lists the plugins with fields under All projects, each page with its own fields, a key's warning on its field and not in the bar", () => {
    const plugins = [
      { id: 'week-log', name: 'Week log', version: '1.0.0', adds: ['App'], problem: null, fields: [{ key: 'days', label: 'Days to show', type: 'integer', default: 7 }, { key: 'token', label: 'Token', type: 'text', advanced: true }] },
      { id: 'notes', name: 'notes', version: '', adds: [], problem: 'no volant-plugin.json at ~/notes.', fields: [] },
      { id: 'disabled-one', name: 'Disabled', version: '1.0.0', off: true, adds: [], problem: null, fields: [] },
    ];
    const state = new EditorState(parseConfig(config({ plugins: { 'week-log': { path: '~/week-log', days: 0 }, notes: { path: '~/notes' }, 'disabled-one': { path: '~/disabled', off: true } } }, { plugins })));
    const warning = (path: string, message: string): Issue => ({ path, message, scope: 'warning' });

    state.issues = [warning('plugins.week-log.days', 'plugins.week-log.days must be a whole number in its range.'), warning('plugins.notes', 'plugins.notes: no volant-plugin.json at ~/notes.'), warning('plugins', 'plugins now maps each plugin\'s ID to its folder.')];
    const plugin = nav(state).find((category) => category.label === 'All projects')!.entries.find((entry) => entry.key === 'plugins')!;

    expect([plugin.page, plugin.children!.map((entry) => [entry.page, entry.label, entry.note ?? null])]).toEqual(['plugins', [['plugin:week-log', 'Week log', null]]]);
    state.page = 'plugin:week-log';
    const weekLog = pageView(state);

    expect(weekLog.sections.map((section) => [section.heading, section.fields.map((one) => [one.field.path, one.errors])])).toEqual([['', [['plugins.week-log.days', ['Use a whole number in its range.']]]], ['Advanced', [['plugins.week-log.token', []]]]]);
    // A plugin with no fields has no page: its address shows Settings › Plugins, whose card shows its problem.
    state.page = 'plugin:notes';
    expect([pageView(state).title, pageView(state).sections.map((section) => section.block)]).toEqual(['Plugins', ['plugins']]);
    // A plugin's issues show on it; the old list's, which no plugin shows, stays in the bar.
    expect(state.warnings).toEqual(["plugins now maps each plugin's ID to its folder."]);
  });

  it('places an issue at its path, or for a source or schedule at the first field under it, and none for a key no field edits', () => {
    const state = new EditorState(parseConfig(config({ sources: { github: {} } })));
    const paths = sourceFields(state, 'github').flatMap(section => section.fields.map(field => field.path));
    const at = (path: string) => errorField(issue(path, 'Wrong.'), paths);

    expect(at('sources.github.logins')).toBe('sources.github.logins');
    expect(at('sources.github.project')).toBe('sources.github.project.owner');
    expect(at('sources.github')).toBe('sources.github.repo');
    expect(at('sources.github.labels.acme/app')).toBeNull();
    expect(at('sources.gone.repo')).toBeNull();
    // A section's part names no field of it, so it shows on that section's page.
    expect(errorField(issue('sessions.codex', 'sessions.codex must be an object.'), ['sessions.codex.model'])).toBeNull();
    // An error on no field shows in the page's list, with where settings.json is.
    state.page = 'source:github';
    state.issues = [issue('sources.github.labels.acme/app', 'sources.github.labels.acme/app must be lowercase.')];
    expect(settingsPage(state, 'GitHub', sourceFields(state, 'github'), [], []).errors).toEqual(['Sources › github › Labels › acme/app: Use lowercase. Fix it in settings.json: C:/home/.volant/settings.json']);
  });

  it.each(PLACEMENT.map((entry) => [entry.name, entry]))('places the issues of %s on the fields, pages and playbook fields it placed their messages on by their text', (_name, entry) => {
    const forum = [{ key: 'board', label: 'Board', type: 'text' }, { key: 'limit', label: 'Limit', type: 'integer' }];
    const state = new EditorState(parseConfig(config(entry.value, {
      harnessSettings: HARNESS_SETTINGS,
      sourceKinds: entry.plugins === 'forum' ? ['github', 'zoho', 'forum'] : ['github', 'zoho'],
      sourceFields: entry.plugins === 'forum' ? { ...SOURCE_FIELDS, forum } : SOURCE_FIELDS,
    })));

    state.issues = entry.issues;

    const paths = settingsPaths(state).map((one) => one.path);
    const pages = errorPages(state);

    expect(state.errors.map((one) => {
      const playbook = state.playbookNames.find((name) => one.scope === 'playbook' && (one.path === `playbooks.${name}` || one.path.startsWith(`playbooks.${name}.`)));

      return playbook !== undefined ? { message: one.message, playbook } : { message: one.message, field: errorField(one, paths), page: pages.get(one) ?? null };
    })).toEqual(entry.placed);

    if (entry.playbooks !== undefined) {
      const playbooks: Record<string, unknown> = {};

      for (const name of state.playbookNames) {
        state.page = `playbook:${name}`;
        const view = pageView(state);

        playbooks[name] = { loose: view.errors, message: view.message, fields: view.sections.flatMap((section) => section.fields.filter((field) => field.errors.length > 0).map((field) => [field.field.path, field.errors])) };
      }

      for (const space of new Set(state.playbookNames.map((name) => name.split(':')[0]!))) {
        state.page = `namespace:${space}`;
        const view = pageView(state);

        playbooks[`namespace:${space}`] = view.table?.rows.map((row) => [row.name, row.errors]) ?? view.message;
      }
      expect(playbooks).toEqual(entry.playbooks);
    }
  });

  it('reads and sets dotted paths, leaving the input unchanged', () => {
    const root = { voice: { enabled: true } };

    expect(getAt(root, 'voice.enabled')).toBe(true);
    expect(getAt(root, 'voice.inputDevice')).toBeUndefined();
    expect(getAt(root, 'sessions.codex.model')).toBeUndefined();
    expect(setAt(root, 'sessions.codex.model', 'gpt')).toEqual({ ...root, sessions: { codex: { model: 'gpt' } } });
    expect(setAt(root, 'voice.enabled', undefined)).toEqual({ voice: {} });
    expect(root).toEqual({ voice: { enabled: true } });
  });

  it('reads a field\'s input: empty removes the key, and text that is no number is kept for the check to name', () => {
    expect(readField('integer', ' 3 ')).toBe(3);
    expect(readField('integer', '3.5')).toBe('3.5');
    expect(readField('integer', '')).toBeUndefined();
    expect(readField('boolean', '', true)).toBe(true);
    expect(readField('list', ' a \n\n b ')).toEqual(['a', 'b']);
    expect(readField('list', '')).toBeUndefined();
    expect(readField('list', '', false, true)).toEqual([]);
    expect(readField('text', '')).toBeUndefined();
    expect(readField('prompt', ' kept as typed ')).toBe(' kept as typed ');
  });

  it('offers a value the file holds that is not among the choices, marked missing', () => {
    expect(withCurrent([{ value: 'a', label: 'A' }], 'b')).toEqual([{ value: 'a', label: 'A' }, { value: 'b', label: 'b (missing)' }]);
  });

  it('shows a plugin that failed to load, and a source of its kind, in the bar as warnings that leave Save on', () => {
    const state = new EditorState(parseConfig(config({ sources: { forum: {} } })));
    const failed = 'plugins: D:/plugins/forum.js: it could not be loaded: Cannot find module.';
    const source = `sources.forum: Volant Code has no source kind forum. ${failed}`;

    state.setDraft({ sources: { forum: {} }, sessions: { concurrency: 3 } });
    state.issues = [{ path: 'sources.forum', message: source, scope: 'warning' }, { path: 'plugins', message: failed, scope: 'warning' }];
    expect(bar(state)).toMatchObject({ status: 'Unsaved changes', warnings: [source, failed], errors: [], canSave: true });
  });

  it('says Saved only after a save since Settings opened, Unsaved changes while a draft differs, and the errors alone otherwise', () => {
    const state = new EditorState(parseConfig(config({ sessions: { concurrency: 2 } })));

    expect(bar(state)).toMatchObject({ status: '', shown: false, buttons: false });
    state.issues = [issue('sessions', 'x')];
    expect(bar(state)).toMatchObject({ status: '1 error', shown: true, buttons: false });
    state.issues = [{ path: 'playbooks.dev:triage.harness', message: 'The harness is ignored on a triage playbook.', scope: 'warning' }];
    expect(bar(state)).toMatchObject({ status: '', shown: true, buttons: false, warnings: ['The harness is ignored on a triage playbook.'] });
    state.issues = [];
    state.setDraft({ sessions: { concurrency: 3 } });
    expect(bar(state)).toMatchObject({ status: 'Unsaved changes', shown: true, buttons: true, canSave: true });
    // A read of the file that changes nothing is no save.
    state.refresh(parseConfig(config({ sessions: { concurrency: 2 } })));
    expect(bar(state).status).toBe('Unsaved changes');
    state.dropDraft();
    expect(bar(state).status).toBe('');
    state.setDraft({ sessions: { concurrency: 3 } });
    state.wrote({ sessions: { concurrency: 3 } }, 'v2');
    // Saved shows without buttons, since there is nothing to save or discard.
    expect(bar(state)).toMatchObject({ status: 'Saved', shown: true, buttons: false });
    state.setDraft({ sessions: { concurrency: 4 } });
    expect(bar(state).status).toBe('Unsaved changes');
    state.dropDraft();
    expect(bar(state).status).toBe('Saved');
  });

  it("places an error that names a settings.json section but no field on the page that shows that section's settings", () => {
    const state = new EditorState(parseConfig(config({})));

    state.issues = ['web', 'sessions', 'triage', 'alerts'].map((section) => issue(section, `${section} must be an object.`)).concat(issue('extra', 'settings.extra is not a setting.'));
    expect([...errorPages(state).entries()].map(([one, page]) => [one.message, page])).toEqual([
      ['web must be an object.', 'advanced'],
      ['sessions must be an object.', 'sessions'],
      ['triage must be an object.', 'triage'],
      ['alerts must be an object.', 'display'],
      ['settings.extra is not a setting.', null],
    ]);
  });

  it("places an error on either scheme's background Dim or Blur on Appearance", () => {
    const state = new EditorState(parseConfig(config({})));

    state.issues = ['web.background.light.dim', 'web.background.light.blur', 'web.background.dark.dim', 'web.background.dark.blur'].map((path) => issue(path, `${path} is out of range.`));
    expect([...errorPages(state).values()]).toEqual(['appearance', 'appearance', 'appearance', 'appearance']);
  });

  it('places an error on Embedded browser tabs on Embedded browser, and marks that page alone unsaved while it changes', () => {
    const state = new EditorState(parseConfig(config({})));

    state.issues = [issue('web.iframeBrowser', 'web.iframeBrowser must be true or false.')];
    expect([...errorPages(state).values()]).toEqual(['browser']);
    state.setDraft({ web: { iframeBrowser: true } });
    expect(nav(state).flatMap((category) => category.entries).filter((entry) => entry.dirty).map((entry) => entry.key)).toEqual(['browser']);
  });

  it('keeps a draft over a read unless it holds no edit, and marks a draft whose file changed on disk', () => {
    const state = new EditorState(parseConfig(config({ sessions: { concurrency: 2 } })));

    state.setDraft({ sessions: { concurrency: 3 } });
    expect(state.dirty).toBe(true);
    state.refresh(parseConfig(config({ sessions: { concurrency: 2 }, triage: {} }, { settings: { path: 'p', version: 'v2', value: { sessions: { concurrency: 2 }, triage: {} }, error: null } })));
    expect(state.draft).toEqual({ sessions: { concurrency: 3 } });
    expect(state.changedOnDisk).toBe(true);
    state.refresh(parseConfig(config({ sessions: { concurrency: 3 } }, { settings: { path: 'p', version: 'v3', value: { sessions: { concurrency: 3 } }, error: null } })));
    expect(state.draft).toBeNull();
  });
});

describe("a draft's empty harness objects", () => {
  it('read as no change and are not saved, while an empty source keeps its defaults', () => {
    const file = { sources: { board: {} }, sessions: { nodePath: 'node' } };
    const state = new EditorState(parseConfig({ settings: { path: 'settings.json', version: 'v1', value: file }, configDir: 'C:/config' }));

    state.setDraft(setAt(setAt(file, 'harnesses.claude.model', 'opus'), 'harnesses.claude.model', undefined));

    expect(state.dirty).toBe(false);
    expect(withoutEmptyHarnesses({ ...file, harnesses: { claude: {}, codex: { model: 'gpt-6' } }, models: { default: {} } })).toEqual({ ...file, harnesses: { codex: { model: 'gpt-6' } } });
    expect(withoutEmptyHarnesses({ ...file, harnesses: { claude: {} } })).toEqual(file);
  });
});
