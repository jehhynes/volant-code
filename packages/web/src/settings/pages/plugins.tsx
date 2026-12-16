import type { PluginInfo, PluginRelease, ReleaseInspection } from '@volant/shared/routes/settingsRoutes';
import { ModalFrame } from '../../dialogs/modalFrame.js';
import { type Section, declaredField, getAt, isObject } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type SettingsPage, group, item, named, settingsPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';

/**
 * The plugins settings.json names, as the server loaded them; on this computer's page, those the draft still names, with each Add plugin… put in
 * the draft after them. A paired device reads only the plugins' own keys, so it lists every plugin the server loaded.
 */
const pluginsOf = (state: EditorState): readonly PluginInfo[] => {
  const all = state.config.plugins ?? [];
  const named = state.value?.['plugins'];

  return !state.local ? all : isObject(named) ? all.filter((one) => Object.hasOwn(named, one.id)) : [];
};

/** Whether the draft turns the plugin off; on a paired device, which reads no `off`, whether the server has it off. */
export const pluginOff = (state: EditorState, id: string): boolean =>
  state.local ? getAt(state.value ?? undefined, `plugins.${id}.off`) === true : (state.config.plugins ?? []).some((one) => one.id === id && one.off);

/** Whether settings.json names the plugin, so the server has loaded it, and not only the draft; a paired device lists only the server's. */
const pluginSaved = (state: EditorState, id: string): boolean => {
  const saved = getAt(state.config.settings.value, 'plugins');

  return !state.local || (isObject(saved) && Object.hasOwn(saved, id));
};

/** A plugin's own fields, under `plugins.<id>`, its rarely changed ones under Advanced; its load problem's path, which its page shows. */
function pluginFields(state: EditorState, id: string): Section[] {
  const plugin = pluginsOf(state).find((one) => one.id === id);
  const fields = (plugin?.fields ?? []).map((entry) => ({ field: declaredField(entry, `plugins.${id}.${entry.key}`), advanced: entry.advanced === true }));
  const plain = fields.filter((one) => !one.advanced).map((one) => one.field);
  const advanced = fields.filter((one) => one.advanced).map((one) => one.field);

  return [{ heading: '', fields: plain, errorPaths: [`plugins.${id}`] }, ...(advanced.length > 0 ? [{ heading: 'Advanced', fields: advanced, advanced: true }] : [])];
}

const LEDE = "Plugins this environment loads, each from its folder that settings.json names under plugins. Their server code runs with this account's access.";

/**
 * Settings › Plugins, under All projects: the plugins this environment loads, each with its version, what it adds and its On switch, and
 * Add plugin…; each plugin's page with its problem, its own fields, Reload and Remove…. Adding, turning on and removing choose the code the
 * server runs, so only this computer's page offers them.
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
      const heads = [
        { command: 'add-plugin', label: 'Add plugin…', primary: true },
        { command: 'install-plugin', label: 'Install from GitHub…', tip: "Installs a plugin from its repository's latest GitHub release" },
      ];

      return settingsPage(state, 'Plugins', [{ heading: '', fields: [], block: 'plugins' }], state.local ? heads : [], [], LEDE);
    }

    const saved = pluginSaved(state, id);
    const release = plugin?.release;
    const buttons = state.local
      ? [
          ...(saved ? [{ command: 'reload-plugins', label: 'Reload', tip: 'Imports its server module again where its file changed, and starts it with its settings' }] : []),
          ...(release?.changed === true ? [{ command: 'reinstall-plugin', label: 'Reinstall…', argument: id }] : []),
          // Use release needs only the installed release, so it is there when the development folder is gone from settings.json.
          ...(release?.installed === true && release.source === 'development' ? [{ command: 'plugin-source', label: 'Use release', argument: `${id} release` }] : []),
          ...(release?.installed === true && release.source === 'release' && release.development ? [{ command: 'plugin-source', label: 'Use development folder', argument: `${id} development` }] : []),
          { command: 'remove-plugin', label: 'Remove…', danger: true, argument: id },
        ]
      : [];
    // A section with no fields draws no card; its error paths only place the plugin's problem on this page.
    const sections = pluginFields(state, id).filter((section) => section.fields.length > 0);
    const problem = plugin?.problem == null ? [] : [plugin.problem.charAt(0).toUpperCase() + plugin.problem.slice(1)];
    const notes = [...(saved ? [] : ['It loads when you save.']), ...(pluginOff(state, id) ? ['It is off, so nothing of it loads.'] : []), ...(release === undefined || release.installed ? [] : releaseNotes(release, state.local)), ...problem];
    // What an installed release is, a fact, heads the page; a pin not installed here asks for the operator's action.
    const view = settingsPage(state, plugin?.name ?? id, sections, buttons, notes, release?.installed === true ? releaseNotes(release, state.local).join(' ') : null);

    return sections.length === 0 && notes.length === 0 ? { ...view, message: `${plugin?.name ?? id} has no settings.` } : view;
  },
};

/** What a pinned plugin's page says of its release and of what this computer runs. */
function releaseNotes(release: PluginRelease, local: boolean): string[] {
  const from = `${release.tag} from ${release.repository}, commit ${release.commit.slice(0, 7)}`;

  return [
    release.installed ? `Installed from release ${from}. Not listed in the Volant Code plugin index.` : `settings.json pins release ${from}; it is not installed on this computer.${local ? '' : ' Install it from that computer\'s page.'}`,
    ...(release.installed && release.development ? [release.source === 'release' ? 'This computer runs the release, not the development folder.' : 'This computer runs the development folder, not the release.'] : []),
  ];
}

/**
 * The plugins list: each plugin's name, which opens its page, its version, what it adds, Off and Problem where they apply, and on this
 * computer's page its On switch.
 */
export function PluginsBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const plugins = pluginsOf(state);

  if (plugins.length === 0) {
    return (
      <div class="settings-row">
        <p class="settings-help">{state.local ? 'No plugins. Add plugin… adds one from its folder on this computer, and Install from GitHub… one from its release.' : 'No plugins.'}</p>
      </div>
    );
  }

  return (
    <>
      {plugins.map((one) => {
        const off = pluginOff(state, one.id);

        return (
          <div class="plugin-item" data-plugin={one.id}>
            <button type="button" class="settings-row plugin-row" onClick={() => on.navigate(`plugin:${one.id}`)}>
              <span class="settings-caption">
                <span class="settings-label">{one.name}</span>
                <span class="settings-help">{[one.version === '' ? null : `Version ${one.version}`, one.release?.installed === true && one.release.source === 'release' ? `Release ${one.release.tag}` : null, ...one.adds].filter((part) => part !== null).join(' · ') || 'Adds nothing'}</span>
              </span>
              <span class="plugin-row-end">
                {off ? <span>Off</span> : null}
                {one.problem === null ? null : <span class="plugin-row-problem">Problem</span>}
                <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
              </span>
            </button>
            {state.local ? (
              <label class="settings-switch settings-harness-switch" data-tip={`${one.name} is ${off ? 'off' : 'on'}; Save loads or stops it`}>
                <input type="checkbox" role="switch" checked={!off} aria-label={`${one.name} on`} onChange={(event) => on.pluginOn(one.id, (event.currentTarget as HTMLInputElement).checked)} />
                <span class="settings-switch-track" aria-hidden="true"></span>
              </label>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** Add plugin…: the folder typed, then the server's look at it, which Add puts in the draft; busy while the server reads or links, and why it failed. */
export interface PluginAdd {
  folder: string;
  found: { plugin: PluginInfo; path: string; link: boolean } | null;
  busy: boolean;
  error: string | null;
}

export type PluginAddAction = { kind: 'close' } | { kind: 'folder'; text: string } | { kind: 'next' } | { kind: 'back' } | { kind: 'add' };

/** Add plugin…'s two steps: the folder, then what it holds with the trust question, and Add. */
export function PluginAddView({ dialog, on }: { dialog: PluginAdd; on: (action: PluginAddAction) => void }) {
  const close = (): void => on({ kind: 'close' });
  const error =
    dialog.error === null ? null : (
      <p class="dialog-error" role="alert">
        {dialog.error}
      </p>
    );

  if (dialog.found === null) {
    return (
      <ModalFrame
        title="Add plugin"
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        focus="#settings-plugin-folder"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
              Cancel
            </button>
            <button type="button" class="dialog-button primary" data-action="plugin-add-next" disabled={dialog.busy || dialog.folder.trim() === ''} onClick={() => on({ kind: 'next' })}>
              Next
            </button>
          </>
        }
      >
        <div class="dialog-field">
          <label class="dialog-label" for="settings-plugin-folder">
            Plugin folder
          </label>
          <input
            type="text"
            id="settings-plugin-folder"
            class="dialog-input"
            value={dialog.folder}
            placeholder="~/volant-plugins/week-log"
            autocomplete="off"
            spellcheck={false}
            disabled={dialog.busy}
            onInput={(event) => on({ kind: 'folder', text: event.currentTarget.value })}
            onKeyDown={(event) => event.key === 'Enter' && on({ kind: 'next' })}
          />
          <p class="settings-help">The folder on this computer that holds its volant-plugin.json. Nothing in it runs until you save.</p>
          {error}
        </div>
      </ModalFrame>
    );
  }

  const { plugin, path, link } = dialog.found;

  return (
    <ModalFrame
      title={`Add ${plugin.name}?`}
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      role="alertdialog"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={() => on({ kind: 'back' })}>
            Back
          </button>
          <button type="button" class="dialog-button primary" data-action="plugin-add-confirm" disabled={dialog.busy} onClick={() => on({ kind: 'add' })}>
            Add
          </button>
        </>
      }
    >
      <p class="dialog-detail">
        {plugin.name}
        {plugin.version === '' ? '' : ` ${plugin.version}`}, ID <code>{plugin.id}</code>, from <code>{dialog.folder.trim()}</code>
        {link ? (
          <>
            , which settings.json names as <code>{path}</code>, a link Add makes to it
          </>
        ) : null}
        .
      </p>
      <p class="dialog-detail">Adds: {plugin.adds.join(' · ') || 'nothing'}.</p>
      {plugin.problem === null ? null : <p class="settings-note">{plugin.problem}</p>}
      <p class="dialog-detail">Its server code runs with your account's access on this computer. It loads when you save.</p>
      {error}
    </ModalFrame>
  );
}

/**
 * Install from GitHub…: the repository typed (and for Reinstall, the tag), then the server's look at its release with the confirm, then what
 * Install and turn on did; busy while the server downloads or installs, and why a step failed.
 */
export interface PluginInstall {
  repository: string;
  tag: string | null;
  found: ReleaseInspection | null;
  busy: boolean;
  error: string | null;
  outcome: { done: boolean; message: string } | null;
  /** Install and turn on saves the draft first. */
  saves: boolean;
}

export type PluginInstallAction = { kind: 'close' } | { kind: 'repository'; text: string } | { kind: 'next' } | { kind: 'back' } | { kind: 'install' };

/** Install from GitHub…'s steps: the repository, the confirm of what the staged release holds, and the outcome, with Retry where it failed. */
export function PluginInstallView({ dialog, on }: { dialog: PluginInstall; on: (action: PluginInstallAction) => void }) {
  const close = (): void => on({ kind: 'close' });
  const error =
    dialog.error === null ? null : (
      <p class="dialog-error" role="alert">
        {dialog.error}
      </p>
    );

  if (dialog.outcome !== null) {
    return (
      <ModalFrame
        title={dialog.outcome.done ? 'Installed' : 'Not installed'}
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        role="alertdialog"
        focus=".dialog-foot .primary"
        buttons={
          dialog.outcome.done ? (
            <button type="button" class="dialog-button primary" data-dismiss onClick={close}>
              Done
            </button>
          ) : (
            <>
              <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
                Close
              </button>
              <button type="button" class="dialog-button primary" data-action="plugin-install-retry" disabled={dialog.busy} onClick={() => on({ kind: 'next' })}>
                Retry
              </button>
            </>
          )
        }
      >
        <p class="dialog-detail" role="status">
          {dialog.outcome.message}
        </p>
        {error}
      </ModalFrame>
    );
  }

  if (dialog.found === null) {
    return (
      <ModalFrame
        title={dialog.tag === null ? 'Install from GitHub' : 'Reinstall'}
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        focus="#settings-plugin-repository"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
              Cancel
            </button>
            <button type="button" class="dialog-button primary" data-action="plugin-install-next" disabled={dialog.busy || dialog.repository.trim() === ''} onClick={() => on({ kind: 'next' })}>
              Next
            </button>
          </>
        }
      >
        <div class="dialog-field">
          <label class="dialog-label" for="settings-plugin-repository">
            GitHub repository
          </label>
          <input
            type="text"
            id="settings-plugin-repository"
            class="dialog-input"
            value={dialog.repository}
            placeholder="https://github.com/octo/volant-week-log"
            autocomplete="off"
            spellcheck={false}
            disabled={dialog.busy || dialog.tag !== null}
            onInput={(event) => on({ kind: 'repository', text: event.currentTarget.value })}
            onKeyDown={(event) => event.key === 'Enter' && on({ kind: 'next' })}
          />
          <p class="settings-help">
            {dialog.busy
              ? 'Downloading and checking the release…'
              : `Volant Code downloads ${dialog.tag === null ? 'its latest release' : `its release ${dialog.tag}`} with your gh and checks it. Nothing in it runs until you install it.`}
          </p>
          {error}
        </div>
      </ModalFrame>
    );
  }

  const found = dialog.found;
  const { plugin } = found;
  const fields = plugin.fields.map((field) => field.label);
  const declares = [...plugin.adds, ...(fields.length === 0 ? [] : [`Settings: ${fields.join(', ')}`])];

  return (
    <ModalFrame
      title={`Install ${plugin.name} ${found.tag}?`}
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      role="alertdialog"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={() => on({ kind: 'back' })}>
            Back
          </button>
          <button type="button" class="dialog-button primary" data-action="plugin-install-confirm" disabled={dialog.busy} onClick={() => on({ kind: 'install' })}>
            Install and turn on
          </button>
        </>
      }
    >
      <p class="dialog-detail">
        {plugin.name} {plugin.version}, ID <code>{plugin.id}</code>, plugin protocol {found.protocol}, by {found.owner}
        {found.description === null || found.description === '' ? '' : `: ${found.description}`}
      </p>
      <p class="dialog-detail plugin-release-facts">
        <a href={found.repository} target="_blank" rel="noopener noreferrer">
          {found.repository}
        </a>
        , tag {found.tag}, commit <code>{found.commit}</code>, zip SHA-256 <code>{found.sha256}</code>
      </p>
      <p class="dialog-detail">Declares: {declares.join(' · ') || 'nothing'}.</p>
      {found.installed === null ? null : <p class="dialog-detail">This computer has {found.installed} installed, which it replaces.</p>}
      <p class="dialog-detail">Not listed in the Volant Code plugin index. No scan is required.</p>
      {plugin.problem === null ? null : <p class="settings-note">{plugin.problem}</p>}
      <p class="dialog-detail">
        Its server code runs with your account's access on this computer. Install only what you are prepared to trust.{dialog.saves ? ' Install and turn on saves your unsaved changes first.' : ''}
      </p>
      {dialog.busy ? <p class="settings-help">Installing and starting it…</p> : null}
      {error}
    </ModalFrame>
  );
}
