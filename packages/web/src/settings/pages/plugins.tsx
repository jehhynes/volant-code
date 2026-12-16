import type { EnvironmentInstall, IndexPlugin, PluginInfo, PluginRelease, PluginUpdate, ReleaseInspection } from '@volant/shared/routes/settingsRoutes';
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

  // An included plugin is there whether or not settings.json names it.
  return !state.local ? all : all.filter((one) => one.included === true || (isObject(named) && Object.hasOwn(named, one.id)));
};

/** An included plugin of the server's, whose switch is this environment's own, outside the draft. */
const isIncluded = (state: EditorState, id: string): boolean => (state.config.plugins ?? []).some((one) => one.id === id && one.included === true);

/**
 * Whether the plugin is off: for one settings.json names on this computer's page, as the draft turns it; for an included plugin, and on a paired
 * device, which reads no `off`, as the server has it.
 */
export const pluginOff = (state: EditorState, id: string): boolean =>
  state.local && !isIncluded(state, id) ? getAt(state.value ?? undefined, `plugins.${id}.off`) === true : (state.config.plugins ?? []).some((one) => one.id === id && one.off);

/** Whether the server has loaded the plugin, and not only the draft: settings.json names it, or Volant Code includes it; a paired device lists only the server's. */
const pluginSaved = (state: EditorState, id: string): boolean => {
  const saved = getAt(state.config.settings.value, 'plugins');

  return !state.local || isIncluded(state, id) || (isObject(saved) && Object.hasOwn(saved, id));
};

/** A plugin's own fields, under `plugins.<id>`, its rarely changed ones under Advanced; its load problem's path, which its page shows. */
function pluginFields(state: EditorState, id: string): Section[] {
  const plugin = pluginsOf(state).find((one) => one.id === id);
  const fields = (plugin?.fields ?? []).map((entry) => ({ field: declaredField(entry, `plugins.${id}.${entry.key}`), advanced: entry.advanced === true }));
  const plain = fields.filter((one) => !one.advanced).map((one) => one.field);
  const advanced = fields.filter((one) => one.advanced).map((one) => one.field);

  return [{ heading: '', fields: plain, errorPaths: [`plugins.${id}`] }, ...(advanced.length > 0 ? [{ heading: 'Advanced', fields: advanced, advanced: true }] : [])];
}

const LEDE = "Plugins this environment loads: those included with Volant Code, and those settings.json names under plugins, each from its folder or release. Their server code runs with this account's access, and their page code in Volant Code's page on every device you use.";

/** An included plugin's page lede. */
const INCLUDED_LEDE = "Included with Volant Code: it updates when Volant Code does, and its version is Volant Code's. Whether it runs is set for each environment.";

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
        { command: 'browse-plugins', label: 'Browse…', tip: 'Plugins listed in the Volant Code plugin index' },
      ];

      return settingsPage(state, 'Plugins', [{ heading: '', fields: [], block: 'plugins' }], state.local ? heads : [], [], LEDE);
    }

    const saved = pluginSaved(state, id);
    const included = plugin?.included === true;
    const release = plugin?.release;
    const update = state.pluginUpdates.get(id);
    // Install here installs the pinned tag: where nothing is installed, the pin moved on, or this computer chooses the release it lacks.
    const installHere = release !== undefined && (!release.installed || (release.source === 'release' && !release.current));
    const buttons = state.local && !included
      ? [
          ...(saved ? [{ command: 'reload-plugins', label: 'Reload', tip: 'Imports its server module again where its file changed, and starts it with its settings' }] : []),
          ...(installHere ? [{ command: 'install-here', label: release.source === 'development' ? 'Use release' : release.installed ? 'Update here' : 'Install here', argument: id, primary: true }] : []),
          ...(update?.latest != null && update.latest !== release?.pinTag && !installHere ? [{ command: 'update-plugin', label: `Update to ${update.latest}…`, argument: id, primary: true }] : []),
          ...(release?.changed === true || (update?.note?.includes('changed since install') ?? false) ? [{ command: 'reinstall-plugin', label: 'Reinstall…', argument: id }] : []),
          // Use release needs only the installed release, so it is there when the development folder is gone from settings.json.
          ...(release?.installed === true && release.source === 'development' ? [{ command: 'plugin-source', label: 'Use release', argument: `${id} release` }] : []),
          ...(release?.installed === true && release.source === 'release' && release.development ? [{ command: 'plugin-source', label: 'Use development folder', argument: `${id} development` }] : []),
          // Set release pin… pins beside a development folder, so an entry of keys alone has none.
          ...(release === undefined && saved && getAt(state.config.settings.value, `plugins.${id}.path`) !== undefined ? [{ command: 'set-release-pin', label: 'Set release pin…', argument: id, tip: 'Pins a GitHub release beside the development folder, for the environments that run the release' }] : []),
          { command: 'remove-plugin', label: 'Remove…', danger: true, argument: id },
        ]
      : [];
    // A section with no fields draws no card; its error paths only place the plugin's problem on this page.
    const sections = pluginFields(state, id).filter((section) => section.fields.length > 0);
    const problem = plugin?.problem == null ? [] : [plugin.problem.charAt(0).toUpperCase() + plugin.problem.slice(1)];
    const shown = release === undefined ? [] : releaseState(release, update, state.pluginIndex);
    const notes = [...(saved ? [] : ['It loads when you save.']), ...(pluginOff(state, id) && !included ? ['It is off, so nothing of it loads.'] : []), ...(shown.length === 0 || (shown.length === 1 && shown[0] === `Release ${release?.tag}`) ? [] : [`${shown.join('. ')}.${state.local || !installHere ? '' : " Install it from that computer's page."}`]), ...problem];
    // What an installed release is, a fact, heads the page; what this computer runs against the pin asks for the operator's action.
    const view = settingsPage(state, plugin?.name ?? id, sections, buttons, notes, included ? INCLUDED_LEDE : release === undefined ? null : releaseFacts(release, state.pluginIndex));
    // An included plugin off here says so in plain text: off is its default, not a problem.
    const off = included && pluginOff(state, id) ? 'It is off in this environment, so nothing of it loads.' : null;
    const none = sections.length === 0 && notes.length === 0 ? `${plugin?.name ?? id} has no settings.` : null;
    const message = [off, none].filter((one) => one !== null).join(' ');

    return message === '' ? view : { ...view, message };
  },
};

/**
 * A pinned plugin's release, whether the plugin index lists it (now, once read, else at install; nothing for a release not installed here
 * before the index is read), its scan line, and how this computer differs from the pin.
 */
function releaseFacts(release: PluginRelease, index: readonly IndexPlugin[] | null): string {
  const from = `${release.tag} from ${release.repository}, commit ${release.commit.slice(0, 7)}`;
  const now = index?.some((one) => one.repoId === release.repoId);
  const listing =
    now === true ? ' Listed in the Volant Code plugin index.' : now === false ? ` ${release.listed ? 'No longer listed' : 'Not listed'} in the Volant Code plugin index.` : release.installed ? ` ${release.listed ? 'Listed' : 'Not listed'} in the Volant Code plugin index at install.` : '';
  const runs = release.installed && release.development ? (release.source === 'release' ? ' This computer runs the release, not the development folder.' : ' This computer runs the development folder, not the release.') : '';

  const scan = release.scan === null ? '' : ` ${release.scan}.`;

  return `${release.installed ? 'Installed from' : 'settings.json pins'} release ${from}.${listing}${scan}${runs}`;
}

const reportCount = (open: number): string => `${open} open report${open === 1 ? '' : 's'} (unverified)`;

/**
 * What the plugin index says of an installed release, once read: "No longer listed in the plugin index" for one listed at install, its
 * repository's unavailability, and its open reports.
 */
function indexState(release: PluginRelease, index: readonly IndexPlugin[] | null): string[] {
  const entry = index?.find((one) => one.repoId === release.repoId);

  if (index === null || !release.installed) return [];
  if (entry === undefined) return release.listed ? ['No longer listed in the plugin index'] : [];
  return [...(typeof entry.available === 'string' ? [`Unavailable: ${entry.available.replace(/\.$/, '')}`] : []), ...(entry.reports !== null && entry.reports.open > 0 ? [reportCount(entry.reports.open)] : [])];
}

/**
 * What this computer runs of a pinned plugin against settings.json's pin (design § 3.5), with its update check: "Release v1.0.0", "Runs v1.0.0;
 * settings pin v1.1.0", "Not installed here; settings pin v1.1.0" or "Runs development folder; settings pin v1.0.0", then "Update available:
 * v1.2.0" or why none is offered, and what the plugin index says of it.
 */
export function releaseState(release: PluginRelease, update?: PluginUpdate, index: readonly IndexPlugin[] | null = null): string[] {
  const runs =
    release.source === 'development'
      ? `Runs development folder; settings pin ${release.pinTag}`
      : !release.installed
        ? `Not installed here; settings pin ${release.pinTag}`
        : release.current
          ? `Release ${release.tag}`
          : `Runs ${release.tag}; settings pin ${release.pinTag}`;
  // An update to the tag the pin already names is Update here's.
  const check = update?.latest != null ? (update.latest === release.pinTag && !release.current ? null : `Update available: ${update.latest}`) : (update?.note?.replace(/\.$/, '') ?? null);

  return [runs, ...(check === null ? [] : [check]), ...indexState(release, index)];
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
                <span class="settings-help">{[one.included === true ? 'Included with Volant Code' : one.version === '' ? null : `Version ${one.version}`, ...(one.release === undefined ? [] : releaseState(one.release, state.pluginUpdates.get(one.id), state.pluginIndex)), one.release?.scan ?? null, ...one.adds].filter((part) => part !== null).join(' · ') || 'Adds nothing'}</span>
              </span>
              <span class="plugin-row-end">
                {off ? <span>Off</span> : null}
                {one.problem === null ? null : <span class="plugin-row-problem">Problem</span>}
                <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
              </span>
            </button>
            {state.local ? (
              <label class="settings-switch settings-harness-switch" data-tip={one.included === true ? `${one.name} is ${off ? 'off' : 'on'} in this environment; turning it ${off ? 'on starts' : 'off stops'} it now` : `${one.name} is ${off ? 'off' : 'on'}; Save loads or stops it`}>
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
      <p class="dialog-detail">Its server code runs with your account's access on this computer, and its page code runs in Volant Code's page on every device you use. It loads when you save.</p>
      {error}
    </ModalFrame>
  );
}

/**
 * Install from GitHub…: the repository typed (and for Reinstall, the tag), then the server's look at its release with the confirm, then what
 * Install and turn on did; busy while the server downloads or installs, and why a step failed.
 */
export interface PluginInstall {
  /** Set release pin… pins the release beside the development folder and installs nothing here. */
  mode: 'install' | 'pin';
  repository: string;
  /** The tag to read, or null for the latest release; Set release pin… takes it typed. */
  tag: string | null;
  /** The tag this computer runs, for Update's compare link, or null. */
  compare: string | null;
  found: ReleaseInspection | null;
  /** "Also update my other environments", unchecked until the operator checks it. */
  everywhere: boolean;
  busy: boolean;
  error: string | null;
  outcome: { done: boolean; message: string; others: readonly EnvironmentInstall[] } | null;
  /** Install and turn on saves the draft first. */
  saves: boolean;
  /** The command whose button opened the dialog, which takes the focus back when it closes. */
  opener: string;
}

export type PluginInstallAction =
  | { kind: 'close' }
  | { kind: 'repository'; text: string }
  | { kind: 'tag'; text: string }
  | { kind: 'everywhere'; on: boolean }
  | { kind: 'next' }
  | { kind: 'back' }
  | { kind: 'install' };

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
        title={dialog.mode === 'pin' ? (dialog.outcome.done ? 'Pinned' : 'Not pinned') : dialog.outcome.done ? 'Installed' : 'Not installed'}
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
        {dialog.outcome.others.length === 0 ? null : (
          <ul class="dialog-detail plugin-release-others">
            {dialog.outcome.others.map((one) => (
              <li>
                {one.machine}: {one.message}
              </li>
            ))}
          </ul>
        )}
        {error}
      </ModalFrame>
    );
  }

  if (dialog.found === null) {
    return (
      <ModalFrame
        title={dialog.mode === 'pin' ? 'Set release pin' : dialog.tag === null ? 'Install from GitHub' : 'Install release'}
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
            disabled={dialog.busy || (dialog.mode === 'install' && dialog.tag !== null)}
            onInput={(event) => on({ kind: 'repository', text: event.currentTarget.value })}
            onKeyDown={(event) => event.key === 'Enter' && on({ kind: 'next' })}
          />
          {dialog.mode === 'pin' ? (
            <>
              <label class="dialog-label" for="settings-plugin-tag">
                Tag
              </label>
              <input
                type="text"
                id="settings-plugin-tag"
                class="dialog-input"
                value={dialog.tag ?? ''}
                placeholder="The latest release"
                autocomplete="off"
                spellcheck={false}
                disabled={dialog.busy}
                onInput={(event) => on({ kind: 'tag', text: event.currentTarget.value })}
                onKeyDown={(event) => event.key === 'Enter' && on({ kind: 'next' })}
              />
            </>
          ) : null}
          <p class="settings-help">
            {dialog.busy
              ? 'Downloading and checking the release…'
              : `Volant Code downloads ${dialog.tag === null ? 'its latest release' : `its release ${dialog.tag}`} with your gh and checks it. Nothing in it runs ${dialog.mode === 'pin' ? 'here' : 'until you install it'}.`}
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
      title={`${dialog.mode === 'pin' ? 'Pin' : 'Install'} ${plugin.name} ${found.tag}?`}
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
            {dialog.mode === 'pin' ? 'Set release pin' : 'Install and turn on'}
          </button>
        </>
      }
    >
      <p class="dialog-detail">
        {plugin.name} {plugin.version}, ID <code>{plugin.id}</code>, by {found.owner}
        {found.description === null || found.description === '' ? '' : `: ${found.description}`}
      </p>
      <p class="dialog-detail plugin-release-facts">
        <a href={found.repository} target="_blank" rel="noopener noreferrer">
          {found.repository}
        </a>
        , tag {found.tag}, commit <code>{found.commit}</code>, zip SHA-256 <code>{found.sha256}</code>
        {dialog.compare === null || dialog.compare === found.tag ? null : (
          <>
            {' '}
            (
            <a href={`${found.repository}/compare/${dialog.compare}...${found.tag}`} target="_blank" rel="noopener noreferrer">
              changes since {dialog.compare}
            </a>
            )
          </>
        )}
      </p>
      {found.changed === null ? null : (
        <p class="dialog-detail settings-note plugin-release-facts">
          The {found.tag} tag or zip changed since it was {found.changed.since === 'pinned' ? 'pinned' : 'installed'}: it was commit <code>{found.changed.commit}</code>, zip SHA-256 <code>{found.changed.sha256}</code>.
        </p>
      )}
      <p class="dialog-detail">Declares: {declares.join(' · ') || 'nothing'}.</p>
      {dialog.mode === 'pin' ? (
        <p class="dialog-detail">settings.json pins this release beside the development folder. This computer keeps running the development folder.</p>
      ) : found.installed === null ? null : (
        <p class="dialog-detail">This computer has {found.installed} installed, which it replaces.</p>
      )}
      <ReleaseListing found={found} />
      {plugin.problem === null ? null : <p class="settings-note">{plugin.problem}</p>}
      <p class="dialog-detail">
        Its server code runs with your account's access on this computer, and its page code runs in Volant Code's page on every device you use. {found.listed ? 'Automated scans miss malicious code.' : 'Install only what you are prepared to trust.'}
        {dialog.saves ? ' Install and turn on saves your unsaved changes first.' : ''}
      </p>
      {found.environments.length === 0 ? null : (
        <label class="dialog-check">
          <input type="checkbox" checked={dialog.everywhere} disabled={dialog.busy} onChange={(event) => on({ kind: 'everywhere', on: event.currentTarget.checked })} />
          <span>Also update my other environments ({found.environments.join(', ')})</span>
        </label>
      )}
      {dialog.busy ? <p class="settings-help">{dialog.everywhere ? 'Installing it here, then on your other environments…' : 'Installing and starting it…'}</p> : null}
      {error}
    </ModalFrame>
  );
}

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** The plugin index's reports, where a count could not be read. */
const INDEX_ISSUES = 'https://github.com/jehhynes/volant-plugin-index/issues?q=is%3Aissue%20is%3Aopen%20label%3Areport%3Amalicious';

/**
 * The confirm's listing: for a listed release, its scan line with its details and run, and its open reports or that the count is unavailable;
 * for another, that it is not listed and needs no scan; then the zip's VirusTotal page.
 */
function ReleaseListing({ found }: { found: ReleaseInspection }) {
  const virusTotal = (
    <a href={`https://www.virustotal.com/gui/file/${found.sha256}`} {...external}>
      VirusTotal
    </a>
  );

  if (!found.listed) {
    return <p class="dialog-detail">Not listed in the Volant Code plugin index. No scan is required. Look the zip up on {virusTotal}.</p>;
  }

  return (
    <>
      <p class="dialog-detail plugin-scan">
        Listed in the Volant Code plugin index. {found.scan === null ? null : <>{found.scan.line} (<a href={found.scan.runUrl} {...external}>run</a>).</>}
      </p>
      {found.scan === null || found.scan.details.length === 0 ? null : (
        <ul class="dialog-detail plugin-scan-details">
          {found.scan.details.map((line) => (
            <li>{line}</li>
          ))}
        </ul>
      )}
      <p class="dialog-detail">
        {found.reports === null ? (
          <>
            Report count unavailable (
            <a href={INDEX_ISSUES} {...external}>
              open the reports
            </a>
            ).
          </>
        ) : (
          <a href={found.reports.url} {...external}>
            {reportCount(found.reports.open)}
          </a>
        )}{' '}
        · {virusTotal}
      </p>
    </>
  );
}

/** Browse: the plugin index's entries read, busy while the server reads it, and why it failed. */
export interface PluginBrowse {
  plugins: readonly IndexPlugin[] | null;
  /** The repository IDs of the releases installed here, whose rows say Installed. */
  installed: readonly number[];
  busy: boolean;
  error: string | null;
}

export type PluginBrowseAction = { kind: 'close' } | { kind: 'retry' } | { kind: 'install'; repository: string };

const BROWSE_LEDE = "Plugins listed by their authors. Volant Code does not review, test or vouch for them; their server code runs with your account's access, and their page code in Volant Code's page on every device you use.";

/** Browse's dialog: the header, then each listed plugin with its availability, its open reports and Install…, or Installed. */
export function PluginBrowseView({ dialog, on }: { dialog: PluginBrowse; on: (action: PluginBrowseAction) => void }) {
  const close = (): void => on({ kind: 'close' });

  return (
    <ModalFrame
      title="Browse plugins"
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          {dialog.error === null ? null : (
            <button type="button" class="dialog-button" data-action="plugin-browse-retry" disabled={dialog.busy} onClick={() => on({ kind: 'retry' })}>
              Retry
            </button>
          )}
          <button type="button" class="dialog-button primary" data-dismiss onClick={close}>
            Close
          </button>
        </>
      }
    >
      <p class="dialog-detail">{BROWSE_LEDE}</p>
      {dialog.busy ? <p class="settings-help">Reading the plugin index…</p> : null}
      {dialog.error === null ? null : (
        <p class="dialog-error" role="alert">
          {dialog.error}
        </p>
      )}
      {dialog.plugins === null ? null : dialog.plugins.length === 0 ? (
        <p class="settings-help">The plugin index lists no plugins yet.</p>
      ) : (
        <ul class="plugin-browse">
          {dialog.plugins.map((one) => (
            <li class="plugin-browse-item" data-plugin={one.id}>
              <span class="settings-caption">
                <span class="settings-label">
                  {one.name}
                </span>
                <span class="settings-help">{one.description}</span>
                <span class="settings-help">
                  By {one.author} ·{' '}
                  <a href={one.repository} {...external}>
                    {one.repository.replace('https://github.com/', '')}
                  </a>{' '}
                  ·{' '}
                  {one.reports === null ? (
                    <>
                      Report count unavailable (
                      <a href={INDEX_ISSUES} {...external}>
                        open the reports
                      </a>
                      )
                    </>
                  ) : (
                    <a href={one.reports.url} {...external}>
                      {reportCount(one.reports.open)}
                    </a>
                  )}
                </span>
                {typeof one.available === 'string' ? <span class="settings-help plugin-row-problem">Unavailable: {one.available}</span> : null}
              </span>
              {dialog.installed.includes(one.repoId) ? (
                <span class="plugin-row-end">Installed</span>
              ) : (
                <button type="button" class="dialog-button" data-action="plugin-browse-install" disabled={dialog.busy || typeof one.available === 'string'} onClick={() => on({ kind: 'install', repository: one.repository })}>
                  Install…
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </ModalFrame>
  );
}
