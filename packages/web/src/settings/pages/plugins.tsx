import type { PluginInfo } from '@volant/shared/routes/settingsRoutes';
import { type Section, declaredField } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type SettingsPage, group, item, named, settingsPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';

/** The plugins settings.json names, as the server loaded them. */
const pluginsOf = (state: EditorState): readonly PluginInfo[] => state.config.plugins ?? [];

/** A plugin's own fields, under `plugins.<id>`, its rarely changed ones under Advanced; its load problem's path, which its page shows. */
function pluginFields(state: EditorState, id: string): Section[] {
  const plugin = pluginsOf(state).find((one) => one.id === id);
  const fields = (plugin?.fields ?? []).map((entry) => ({ field: declaredField(entry, `plugins.${id}.${entry.key}`), advanced: entry.advanced === true }));
  const plain = fields.filter((one) => !one.advanced).map((one) => one.field);
  const advanced = fields.filter((one) => one.advanced).map((one) => one.field);

  return [{ heading: '', fields: plain, errorPaths: [`plugins.${id}`] }, ...(advanced.length > 0 ? [{ heading: 'Advanced', fields: advanced, advanced: true }] : [])];
}

/**
 * Settings › Plugins, under All projects: the plugins this environment loads, each with its version and what it adds, and each plugin's page
 * with its problem and its own fields.
 */
export const PLUGINS: SettingsPage = {
  category: 'All projects',
  key: 'plugins',
  owns: ['plugins'],
  holds: (page) => page === 'plugins' || named(page, 'plugin:') !== null,
  entry: (state) => {
    const plugins = pluginsOf(state);

    return plugins.length === 0 ? item(state, 'plugins', 'Plugins') : group(state, 'plugins', 'Plugins', plugins.map((one) => item(state, `plugin:${one.id}`, one.name, one.problem === null ? undefined : 'Problem')), { page: 'plugins', label: 'All plugins' });
  },
  pages: (state) => ['plugins', ...pluginsOf(state).map((one) => `plugin:${one.id}`)],
  sections: (state, page) => (named(page, 'plugin:') === null ? [{ heading: '', fields: [], block: 'plugins' }] : pluginFields(state, named(page, 'plugin:')!)),
  parent: (page) => (named(page, 'plugin:') === null ? null : 'plugins'),
  view: (state, page) => {
    const id = named(page, 'plugin:');
    const plugin = pluginsOf(state).find((one) => one.id === id);

    if (id === null) {
      return settingsPage(state, 'Plugins', [{ heading: '', fields: [], block: 'plugins' }], [], [], 'Plugins this environment loads, each from its folder that settings.json names under plugins. Their server code runs with this account\'s access.');
    }

    // A section with no fields draws no card; its error paths only place the plugin's problem on this page.
    const sections = pluginFields(state, id).filter((section) => section.fields.length > 0);
    const problem = plugin?.problem == null ? [] : [plugin.problem.charAt(0).toUpperCase() + plugin.problem.slice(1)];
    const view = settingsPage(state, plugin?.name ?? id, sections, [], problem);

    return sections.length === 0 && problem.length === 0 ? { ...view, message: `${plugin?.name ?? id} has no settings.` } : view;
  },
};

/** The plugins list: each plugin's name, which opens its page, its version, what it adds, and Problem where it has one. */
export function PluginsBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const plugins = pluginsOf(state);

  if (plugins.length === 0) {
    return (
      <div class="settings-row">
        <p class="settings-help">No plugins. Add one to settings.json: "plugins": {'{'} "&lt;id&gt;": {'{'} "path": "~/&lt;folder&gt;" {'}'} {'}'}.</p>
      </div>
    );
  }

  return (
    <>
      {plugins.map((one) => (
        <button type="button" class="settings-row plugin-row" data-plugin={one.id} onClick={() => on.navigate(`plugin:${one.id}`)}>
          <span class="settings-caption">
            <span class="settings-label">{one.name}</span>
            <span class="settings-help">{[one.version === '' ? null : `Version ${one.version}`, ...one.adds].filter((part) => part !== null).join(' · ') || 'Adds nothing'}</span>
          </span>
          <span class="plugin-row-end">
            {one.problem === null ? null : <span class="plugin-row-problem">Problem</span>}
            <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
          </span>
        </button>
      ))}
    </>
  );
}
