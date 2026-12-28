import type { ComponentChildren } from 'preact';
import type { EnvironmentInstall, IndexPlugin, PluginInfo, PluginRelease, PluginUpdate, ReleaseInspection } from '@volant/shared/routes/settingsRoutes';
import { t } from '../../language/pageTexts.js';
import { RichText } from '../../language/richText.js';
import { dateAt } from '../../language/pageTexts.js';
import { ModalFrame, pressPrimary } from '../../dialogs/modalFrame.js';
import { AppIcon } from '../../plugins/pluginApps.js';
import { MenuButton, MenuRow } from '../../shell/menu.js';
import { DelayedRead } from '../../shell/readDelay.js';
import { showWorking } from '../../shell/working.js';
import { tabKeys } from '../../tabs/strip.js';
import { type Section, declaredField, getAt, isObject } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type PageButton, type PageView, type SettingsPage, group, item, named, settingsPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';

/**
 * The plugins settings.json names, as the server loaded them; on this computer's page, those the draft still names, with each Add plugin folder… put in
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
  const fields = (plugin?.fields ?? []).map((entry) => ({ field: { ...declaredField(entry, `plugins.${id}.${entry.key}`), ...(entry.type === 'secret' ? { isSet: plugin?.secrets?.includes(entry.key) === true } : {}) }, advanced: entry.advanced === true }));
  const plain = fields.filter((one) => !one.advanced).map((one) => one.field);
  const advanced = fields.filter((one) => one.advanced).map((one) => one.field);

  return [{ heading: '', fields: plain, errorPaths: [`plugins.${id}`] }, ...(advanced.length > 0 ? [{ heading: t('settings.advanced.page.label'), fields: advanced, advanced: true }] : [])];
}

/**
 * Settings › Plugins, under All projects: on one page, the Installed tab's cards of the plugins this environment loads, with their actions, and
 * the Browse tab's of the plugins the index lists and those added from GitHub, with search; each installed plugin's page with its own fields,
 * for one that has them; and each listed plugin's page, outside the navigation, with Install…. Adding, installing, turning on and removing
 * choose the code the server runs, so only this computer's page offers them.
 */
export const PLUGINS: SettingsPage = {
  category: 'allProjects',
  key: 'plugins',
  owns: ['plugins', 'pluginRepositories'],
  holds: (page) => page === 'plugins' || named(page, 'plugin:') !== null || named(page, 'listing:') !== null,
  entry: (state) => {
    const plugins = pluginsOf(state).filter((one) => !pluginOff(state, one.id) && hasPluginPage(state, one.id));

    return plugins.length === 0 ? item(state, 'plugins', t('settings.plugins.page.label')) : group(state, 'plugins', t('settings.plugins.page.label'), plugins.map((one) => item(state, `plugin:${one.id}`, one.name, one.problem === null ? undefined : t('settings.harness.problem.label'))), { page: 'plugins', label: t('settings.plugins.all.label') });
  },
  pages: (state) => ['plugins', ...pluginsOf(state).filter((one) => hasPluginPage(state, one.id)).map((one) => `plugin:${one.id}`)],
  sections: (state, page) =>
    named(page, 'listing:') !== null ? [{ heading: '', fields: [], block: 'plugin-listing' }] : named(page, 'plugin:') === null ? [{ heading: '', fields: [], block: 'plugins' }] : pluginFields(state, named(page, 'plugin:')!),
  parent: (page) => (named(page, 'plugin:') === null && named(page, 'listing:') === null ? null : 'plugins'),
  view: (state, page) => {
    const id = named(page, 'plugin:');
    const plugin = pluginsOf(state).find((one) => one.id === id);

    if (named(page, 'listing:') !== null) {
      return listingView(state, named(page, 'listing:')!);
    }

    // A plugin with no page, as at a stale address, shows Settings › Plugins.
    if (id === null || !hasPluginPage(state, id)) {
      return settingsPage(state, t('settings.plugins.page.label'), [{ heading: '', fields: [], block: 'plugins' }], [], []);
    }

    const included = plugin?.included === true;
    // A section with no fields draws no card; its error paths only place the plugin's problem on this page.
    const view = settingsPage(state, plugin?.name ?? id, pluginFields(state, id).filter((section) => section.fields.length > 0), [], [], included ? t('settings.plugin.included.help') : null);

    // An included plugin off here says so in plain text: off is its default, not a problem.
    return included && pluginOff(state, id) ? { ...view, message: t('settings.plugin.off.note') } : view;
  },
};

/**
 * Whether a plugin has a page: only for its settings fields, since its card shows the rest. Its card opens it, and the navigation lists it,
 * only where it has one.
 */
export const hasPluginPage = (state: EditorState, id: string): boolean => (pluginsOf(state).find((one) => one.id === id)?.fields.length ?? 0) > 0;

/** Whether Install here, Update here or Use release installs the pinned tag: nothing is installed, the pin moved on, or this computer chose the release it lacks. */
const installsHere = (release: PluginRelease | undefined): boolean => release !== undefined && (!release.installed || (release.source === 'release' && !release.current));

/**
 * A plugin's actions on its card, on this computer's page alone, as they choose the code the server runs: the one it asks for, shown (an
 * install or update of its release, else Reload for one that runs a folder), and the rest for its ⋯ menu, Remove… last. An included plugin has none.
 */
export function pluginActions(state: EditorState, one: PluginInfo): { asked: PageButton | null; more: PageButton[] } {
  if (!state.local || one.included === true) return { asked: null, more: [] };

  const { id, release } = one;
  const update = state.pluginUpdates.get(id);
  const installHere = installsHere(release);
  const reload = pluginSaved(state, id) ? { command: 'reload-plugins', label: t('settings.plugin.reload.label'), tip: t('settings.plugin.reload.tip') } : null;
  const primary = installHere
    ? { command: 'install-here', label: release!.source === 'development' ? t('settings.plugin.useRelease.label') : release!.installed ? t('settings.plugin.updateHere.label') : t('settings.plugin.installHere.label'), argument: id, primary: true }
    : update?.latest != null && update.latest !== release?.pinTag
      ? { command: 'update-plugin', label: t('settings.plugin.updateTo.label', { version: update.latest }), argument: id, primary: true }
      : null;
  const asked = primary ?? (release === undefined || release.source === 'development' ? reload : null);

  return {
    asked,
    more: [
      ...(reload !== null && reload !== asked ? [reload] : []),
      ...(release?.changed === true || (update?.note?.includes('changed since install') ?? false) ? [{ command: 'reinstall-plugin', label: t('settings.plugin.reinstall.label'), argument: id }] : []),
      // Use release needs only the installed release, so it is there when the development folder is gone from settings.json.
      ...(release?.installed === true && release.source === 'development' ? [{ command: 'plugin-source', label: t('settings.plugin.useRelease.label'), argument: `${id} release` }] : []),
      ...(release?.installed === true && release.source === 'release' && release.development ? [{ command: 'plugin-source', label: t('settings.plugin.useFolder.label'), argument: `${id} development` }] : []),
      // Set release pin… pins beside a development folder, so an entry of keys alone has none.
      ...(release === undefined && pluginSaved(state, id) && getAt(state.config.settings.value, `plugins.${id}.path`) !== undefined ? [{ command: 'set-release-pin', label: t('settings.plugin.setPin.label'), argument: id, tip: t('settings.plugin.setPin.tip') }] : []),
      { command: 'remove-plugin', label: t('settings.plugin.remove.label'), danger: true, argument: id },
    ],
  };
}

/** Each menu action's icon. */
const ACTION_ICONS: Record<string, string> = { 'reload-plugins': 'refresh', 'reinstall-plugin': 'sync', 'plugin-source': 'package', 'set-release-pin': 'pin', 'remove-plugin': 'trash' };

/**
 * A pinned plugin's release, whether the plugin index lists it (now, once read, else at install; nothing for a release not installed here
 * before the index is read), its scan line, and how this computer differs from the pin.
 */
function releaseFacts(release: PluginRelease, index: readonly IndexPlugin[] | null): string {
  const { tag, repository } = release;
  const commit = release.commit.slice(0, 7);
  const now = index?.some((one) => one.repoId === release.repoId);
  const listed =
    now === true ? t('settings.release.listed.status') : now === false ? (release.listed ? null : t('settings.release.notListed.status')) : !release.installed ? null : release.listed ? t('settings.release.listedAtInstall.status') : t('settings.release.notListedAtInstall.status');
  const runs = !release.installed || !release.development ? null : release.source === 'release' ? t('settings.release.runsRelease.status') : t('settings.release.runsFolder.status');

  return [release.installed ? t('settings.release.installedFrom.status', { tag, repository, commit }) : t('settings.release.pinnedFrom.status', { tag, repository, commit }), listed, release.scan === null ? null : `${release.scan}.`, runs].filter((one) => one !== null).join(' ');
}

const reportCount = (open: number): string => t('settings.release.openReportsUnverified.status', { count: open });

/**
 * What a pinned plugin's card asks for: what this computer runs against settings.json's pin (design § 3.5), none for the pinned release,
 * "Runs v1.0.0; settings pin v1.1.0", "Not installed here; settings pin v1.1.0" or "Runs development folder; settings pin v1.0.0"; then
 * "Update available: v1.2.0" or why none is offered; and "No longer listed in the plugin index" for one listed at install, once the index is
 * read. Its unavailability and reports are the card's badges.
 */
export function releaseState(release: PluginRelease, update?: PluginUpdate, index: readonly IndexPlugin[] | null = null): string[] {
  const runs =
    release.source === 'development'
      ? t('settings.plugin.folderPinned.status', { tag: release.pinTag })
      : !release.installed
        ? t('settings.plugin.notInstalledPinned.status', { tag: release.pinTag })
        : release.current
          ? null
          : t('settings.plugin.runsPinned.status', { running: release.tag, pinned: release.pinTag });
  // An update to the tag the pin already names is Update here's.
  const check = update?.latest != null ? (update.latest === release.pinTag && !release.current ? null : t('settings.plugin.updateAvailable.status', { version: update.latest })) : (update?.note?.replace(/\.$/, '') ?? null);
  const unlisted = index !== null && release.installed && release.listed && !index.some((one) => one.repoId === release.repoId);

  return [...(runs === null ? [] : [runs]), ...(check === null ? [] : [check]), ...(unlisted ? [t('settings.plugin.noLongerListed.status')] : [])];
}

/** A plugin Browse lists: an index entry, or a repository added from GitHub; `key` names its page, `listing:<key>`. */
export interface Listing {
  key: string;
  added: boolean;
  /** Its plugin's ID; null for an added repository whose release was not read. */
  id: string | null;
  name: string;
  description: string | null;
  owner: string | null;
  /** The repository's address, and its `owner/name`. */
  repository: string;
  repo: string;
  license: string | null;
  latest: { tag: string; publishedAt: string | null } | null;
  /** Available, or why not; null where the index's status was not read. */
  available: true | string | null;
  /** An index entry's open reports, null where the count could not be read; an added repository has none. */
  reports: { open: number; url: string } | null | undefined;
}

const repoOf = (url: string): string => url.replace(/^https:\/\/github\.com\//, '');

/** Every plugin Browse lists: the index's entries, then the repositories added from GitHub. */
export function listings(state: EditorState): Listing[] {
  const indexed = (state.pluginIndex ?? []).map((one): Listing => ({ key: String(one.repoId), added: false, id: one.id, name: one.name, description: one.description, owner: one.owner ?? one.author, repository: one.repository, repo: repoOf(one.repository), license: one.license, latest: one.latest, available: one.available, reports: one.reports }));
  // A repository the index lists is its card alone, listed, so its scan decides.
  const added = (state.pluginAdded ?? []).filter((one) => !indexed.some((listed) => listed.repo.toLowerCase() === one.repository.toLowerCase())).map((one): Listing => ({ key: one.repository, added: true, id: one.id, name: one.id ?? one.repository.split('/')[1]!, description: one.description, owner: one.owner, repository: one.url, repo: one.repository, license: one.license, latest: one.latest, available: one.available, reports: undefined }));

  return [...indexed, ...added];
}

/** The plugin installed here from a listing's repository, if any. */
export const installedOf = (state: EditorState, listing: Listing): PluginInfo | undefined =>
  pluginsOf(state).find((one) => one.release?.installed === true && (listing.added ? repoOf(one.release.repository).toLowerCase() === listing.repo.toLowerCase() : String(one.release.repoId) === listing.key));

/** "Released Dec 9, 2026", from GitHub's publication time; null for none. */
const released = (at: string | null | undefined): string | null => {
  const date = dateOf(at);

  return date === null ? null : t('settings.release.released.status', { date });
};

/** A publication time's date; null for none. */
const dateOf = (at: string | null | undefined): string | null => (at == null || Number.isNaN(Date.parse(at)) ? null : dateAt(Date.parse(at)));

/** Whether every word typed is in the name, description or owner. */
const matches = (search: string, ...parts: Array<string | null | undefined>): boolean => {
  const text = parts.filter((one) => one != null).join(' ').toLowerCase();

  return search.toLowerCase().split(/\s+/).filter((word) => word !== '').every((word) => text.includes(word));
};

/** A listing's page: its name and facts, Install… or what is installed, and for an added repository Remove from Browse. */
function listingView(state: EditorState, key: string): PageView {
  const listing = listings(state).find((one) => one.key === key);

  if (listing === undefined) {
    const view = settingsPage(state, t('settings.plugin.page.label'), [], [], []);

    return { ...view, back: true, reading: state.pluginIndex === null && state.pluginIndexError === null, message: state.pluginIndex === null && state.pluginIndexError === null ? t('settings.pluginIndex.reading.status') : t('settings.pluginIndex.gone.note') };
  }

  const installed = installedOf(state, listing);
  const inspecting = state.pluginListing?.key === key ? state.pluginListing : null;
  const unavailable = typeof listing.available === 'string';
  const buttons = !state.local || installed !== undefined
    ? []
    : [{ command: 'install-listing', label: t('settings.plugin.install.label'), argument: key, primary: true, disabled: unavailable || inspecting?.inspection == null, ...(unavailable ? { tip: t('settings.plugin.unavailable.status', { why: String(listing.available) }) } : inspecting?.inspection == null && inspecting?.error == null ? { tip: t('settings.release.reading.status') } : {}) }];
  const remove = state.local && listing.added ? [{ command: 'remove-repository', label: t('settings.browse.remove.label'), argument: listing.repo, tip: t('settings.browse.remove.tip') }] : [];
  const notes = unavailable && installed === undefined ? [`${t('settings.plugin.unavailable.status', { why: String(listing.available).replace(/\.$/, '') })}.`] : [];

  return { ...settingsPage(state, listing.name, [{ heading: '', fields: [], block: 'plugin-listing' }], [...buttons, ...remove], notes), back: true };
}

/** A plugin's icon in its card: its app's, else a plug. */
function CardIcon({ icon }: { icon: PluginInfo['icon'] }) {
  return <span class="plugin-card-icon">{icon === undefined ? <span class="codicon codicon-plug" aria-hidden="true"></span> : <AppIcon icon={icon} />}</span>;
}

/** A card's link, as an icon: to the repository, or to a release. */
function LinkIcon({ href, icon, label }: { href: string; icon: string; label: string }) {
  return (
    <a class="icon plugin-card-link" href={href} {...external} aria-label={label} data-tip={label}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
    </a>
  );
}

/** An installed plugin's card: its icon, name and version, description, where it comes from, its release, what asks for action, its actions and its switch. */
function InstalledCard({ state, one, on }: { state: EditorState; one: PluginInfo; on: Handlers }) {
  const off = pluginOff(state, one.id);
  const release = one.release;
  const method = one.included === true ? t('settings.plugin.included.status') : release !== undefined ? t('settings.plugin.githubRelease.status') : t('settings.plugin.folder.status');
  const meta = [release?.owner ?? null, released(release?.publishedAt), release?.license ?? null, method].filter((part) => part !== null).join(' · ');
  const withdrawn = release?.scan?.includes('withdrawn scan version') === true ? [t('settings.plugin.scanWithdrawn.status')] : [];
  const shown = release === undefined ? [] : releaseState(release, state.pluginUpdates.get(one.id), state.pluginIndex);
  const elsewhere = !state.local && installsHere(release) ? [t('settings.plugin.installElsewhere.note', { state: String(shown.shift()) })] : [];
  const asks = [...(pluginSaved(state, one.id) ? [] : [t('settings.plugin.loadsOnSave.status')]), ...elsewhere, ...shown, ...withdrawn];
  const entry = release === undefined ? undefined : state.pluginIndex?.find((listed) => listed.repoId === release.repoId);
  const reports = state.local && entry?.reports != null && entry.reports.open > 0 ? entry.reports.open : 0;
  const unavailable = state.local && typeof entry?.available === 'string' ? entry.available.replace(/\.$/, '') : null;
  const description = one.description ?? release?.description ?? null;
  const { asked, more } = pluginActions(state, one);
  const head = (
    <>
      <CardIcon icon={one.icon} />
      <span class="plugin-card-name">{one.name}</span>
      {one.included === true || one.version === '' ? null : <span class="plugin-card-version">{one.version}</span>}
    </>
  );

  return (
    <li class="plugin-card settings-card" data-plugin={one.id}>
      {hasPluginPage(state, one.id) ? (
        <button type="button" class="plugin-card-head" data-tip={t('settings.window.label')} onClick={() => on.navigate(`plugin:${one.id}`)}>
          {head}
          <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
        </button>
      ) : (
        <div class="plugin-card-head">{head}</div>
      )}
      {description === null ? null : <p class="plugin-card-description">{description}</p>}
      <p class="plugin-card-meta">{meta}</p>
      {release === undefined ? null : <p class="plugin-card-meta">{releaseFacts(release, state.pluginIndex)}</p>}
      {asks.length === 0 ? null : <p class="plugin-card-state">{asks.join(' · ')}</p>}
      {one.problem === null ? null : <p class="plugin-card-state plugin-card-problem">{one.problem.charAt(0).toUpperCase() + one.problem.slice(1)}</p>}
      {reports === 0 && unavailable === null ? null : (
        <p class="plugin-card-badges">
          {reports === 0 ? null : <span class="plugin-badge">{t('settings.plugin.openReports.status', { count: reports })}</span>}
          {unavailable === null ? null : <span class="plugin-badge warning">{t('settings.plugin.unavailable.status', { why: unavailable })}</span>}
        </p>
      )}
      <div class="plugin-card-foot">
        {one.guide === undefined ? null : <LinkIcon href={one.guide} icon="book" label={t('settings.plugin.setupGuide.label')} />}
        {release === undefined ? null : <LinkIcon href={release.repository} icon="github" label={t('settings.plugin.repository.label')} />}
        {release === undefined ? null : <LinkIcon href={`${release.repository}/releases/tag/${encodeURIComponent(release.tag)}`} icon="link-external" label={t('settings.release.tag.label', { tag: release.tag })} />}
        <span class="plugin-card-end">
          {asked === null && more.length === 0 ? null : (
            <span class="plugin-card-actions">
              {asked === null ? null : (
                <button key={asked.command} type="button" class={asked.primary === true ? 'dialog-button primary' : 'dialog-button'} data-command={asked.command} data-tip={asked.tip} onClick={(event) => showWorking(event.currentTarget, () => on.button(asked))}>
                  {asked.label}
                </button>
              )}
              {more.length === 0 ? null : (
                <MenuButton as="span" anchor="menu-anchor plugin-card-more" look="icon" action="plugin-card-more" name={t('settings.plugin.moreActions.label', { name: one.name })} title={t('common.moreActions.label')} icon="ellipsis" menu="">
                  {(close) =>
                    more.map((action) => (
                      <>
                        {action.danger === true && more.length > 1 ? <div class="menu-separator" role="separator"></div> : null}
                        <MenuRow action={action.command} icon={ACTION_ICONS[action.command]!} label={action.label} title={action.tip} onClick={() => (close(false), void on.button(action))} />
                      </>
                    ))
                  }
                </MenuButton>
              )}
            </span>
          )}
          {off ? <span class="plugin-card-off">{t('common.off.label')}</span> : null}
          {state.local ? (
            <label class="settings-switch settings-harness-switch" data-tip={one.included === true ? (off ? t('settings.plugin.turnOnHere.tip', { name: one.name }) : t('settings.plugin.turnOffHere.tip', { name: one.name })) : off ? t('settings.plugin.isOff.tip', { name: one.name }) : t('settings.plugin.isOn.tip', { name: one.name })}>
              <input type="checkbox" role="switch" checked={!off} aria-label={t('settings.plugin.on.label', { name: one.name })} onChange={(event) => on.pluginOn(one.id, (event.currentTarget as HTMLInputElement).checked)} />
              <span class="settings-switch-track" aria-hidden="true"></span>
            </label>
          ) : null}
        </span>
      </div>
    </li>
  );
}

/** A listed plugin's card: its name and latest release, description, owner, release date and license, its badges, and Install… or Installed. */
function BrowseCard({ state, listing, on }: { state: EditorState; listing: Listing; on: Handlers }) {
  const installed = installedOf(state, listing);
  const meta = [listing.owner, released(listing.latest?.publishedAt), listing.license, listing.added ? t('settings.plugin.addedByYou.status') : null].filter((part) => part !== null).join(' · ');
  const reports = listing.reports?.open ?? 0;
  const unavailable = typeof listing.available === 'string' ? listing.available.replace(/\.$/, '') : null;
  const open = (): void => on.navigate(`listing:${listing.key}`);

  return (
    <li class="plugin-card settings-card" data-listing={listing.key}>
      <button type="button" class="plugin-card-head" onClick={open}>
        <CardIcon icon={installed?.icon} />
        <span class="plugin-card-name">{listing.name}</span>
        {listing.latest === null ? null : <span class="plugin-card-version">{listing.latest.tag}</span>}
        <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
      </button>
      {listing.description === null || listing.description === '' ? null : <p class="plugin-card-description">{listing.description}</p>}
      {meta === '' ? null : <p class="plugin-card-meta">{meta}</p>}
      {reports === 0 && unavailable === null ? null : (
        <p class="plugin-card-badges">
          {reports === 0 ? null : <span class="plugin-badge">{t('settings.plugin.openReports.status', { count: reports })}</span>}
          {unavailable === null ? null : <span class="plugin-badge warning">{t('settings.plugin.unavailable.status', { why: unavailable })}</span>}
        </p>
      )}
      <div class="plugin-card-foot">
        <LinkIcon href={listing.repository} icon="github" label={t('settings.plugin.repository.label')} />
        {listing.latest === null ? null : <LinkIcon href={`${listing.repository}/releases/tag/${encodeURIComponent(listing.latest.tag)}`} icon="link-external" label={t('settings.release.tag.label', { tag: listing.latest.tag })} />}
        {listing.added ? (
          <button type="button" class="icon plugin-card-link" aria-label={t('settings.browse.remove.label')} data-tip={t('settings.browse.remove.tip')} data-command="remove-repository" onClick={(event) => showWorking(event.currentTarget, () => on.button({ command: 'remove-repository', label: t('settings.browse.remove.label'), argument: listing.repo }))}>
            <span class="codicon codicon-close" aria-hidden="true"></span>
          </button>
        ) : null}
        <span class="plugin-card-end">
          {installed !== undefined ? (
            <span class="plugin-card-installed">{installed.release?.tag === listing.latest?.tag || listing.latest === null ? t('settings.plugin.installed.status') : t('settings.plugin.installedTag.status', { tag: installed.release?.tag ?? '' })}</span>
          ) : (
            <button type="button" class="dialog-button primary" data-action="plugin-card-install" disabled={unavailable !== null} onClick={open}>
              {t('settings.plugin.install.label')}
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

/** The always-shown notice of what a plugin can do, in place of a lede. */
function TrustNotice() {
  return (
    <div class="settings-card plugin-trust">
      <span class="codicon codicon-shield" aria-hidden="true"></span>
      <span class="settings-caption">
        <span class="settings-label">{t('settings.plugin.fullAccess.label')}</span>
        <span class="settings-help">{t('settings.plugin.fullAccess.help')}</span>
      </span>
    </div>
  );
}

/**
 * Settings › Plugins: on this computer's page the Installed and Browse tabs, then the search and the ⋯ menu with Build a plugin…, Add plugin folder…
 * and Add from GitHub…, the trust notice and the tab's cards; on a paired device the notice and the installed plugins' cards alone.
 */
export function PluginsBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const browse = state.pluginBrowse;
  const tab = state.local ? browse.tab : 'installed';
  const installed = pluginsOf(state).filter((one) => matches(browse.search, one.name, one.description ?? one.release?.description, one.release?.owner));
  const all = listings(state);
  const listed = all.filter((one) => matches(browse.search, one.name, one.description, one.owner));
  const searched = browse.search.trim() !== '';
  const tabButton = (id: 'installed' | 'browse', label: string, icon: string, n: number | null) => (
    <button type="button" role="tab" id={`plugin-tab-${id}`} aria-controls="plugin-tab-panel" data-action={`plugin-tab-${id}`} aria-selected={tab === id} tabindex={tab === id ? 0 : -1} onClick={() => on.pluginBrowse({ tab: id })}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
      <span class="plugin-tab-label">{label}</span>
      {n === null ? null : <span class="plugin-tab-count">{n}</span>}
    </button>
  );
  const cards =
    tab === 'installed' ? (
      pluginsOf(state).length === 0 ? (
        <p class="settings-help">{state.local ? t('settings.plugins.none.empty') : t('settings.plugins.noneRemote.empty')}</p>
      ) : installed.length === 0 ? (
        <p class="settings-help">{t('settings.plugins.noInstalledMatch.empty', { search: browse.search.trim() })}</p>
      ) : (
        <ul class="plugin-cards">{installed.map((one) => <InstalledCard key={one.id} state={state} one={one} on={on} />)}</ul>
      )
    ) : (
      <>
        {state.pluginIndexError === null && state.pluginAddedError === null ? null : (
          <div class="settings-row plugin-index-error">
            <p class="settings-note" role="alert">{[state.pluginIndexError, state.pluginAddedError].filter((one) => one !== null).join(' ')}</p>
            <button type="button" class="dialog-button" data-command="retry-index" onClick={() => on.button({ command: 'retry-index', label: t('common.retry.label') })}>
              {t('common.retry.label')}
            </button>
          </div>
        )}
        {state.pluginIndex === null && state.pluginIndexError === null ? <DelayedRead class="settings-help">{t('settings.pluginIndex.reading.status')}</DelayedRead> : null}
        {state.pluginIndex !== null && state.pluginIndex.length === 0 && !searched ? <p class="settings-help">{t('settings.pluginIndex.none.empty')}</p> : null}
        {searched && listed.length === 0 && all.length > 0 ? <p class="settings-help">{t('settings.pluginIndex.noMatch.empty', { search: browse.search.trim() })}</p> : null}
        {listed.length === 0 ? null : <ul class="plugin-cards">{listed.map((one) => <BrowseCard state={state} listing={one} on={on} />)}</ul>}
      </>
    );

  return (
    <div class="plugin-page" data-tab={tab}>
      {state.local ? (
        <div class="plugin-tabbar" role="tablist" aria-label={t('settings.plugins.shown.label')} onKeyDown={tabKeys}>
          {tabButton('installed', t('settings.plugin.installed.status'), 'extensions', pluginsOf(state).length)}
          {tabButton('browse', t('settings.browse.tab.label'), 'telescope', state.pluginIndex === null ? null : all.length)}
        </div>
      ) : null}
      {state.local ? (
        <div class="plugin-head">
          <label class="hist-filter-box plugin-search">
            <span class="codicon codicon-search" aria-hidden="true"></span>
            <input type="search" class="hist-filter" placeholder={t('settings.plugins.search.placeholder')} aria-label={t('settings.plugins.search.label')} value={browse.search} autocomplete="off" spellcheck={false} onInput={(event) => on.pluginBrowse({ search: event.currentTarget.value })} />
          </label>
          <MenuButton as="span" anchor="menu-anchor plugin-more" look="icon" action="plugin-more" name={t('settings.plugins.actions.label')} title={t('settings.plugins.actions.label')} icon="ellipsis" menu="">
            {(close) => (
              <>
                <MenuRow action="build-plugin" icon="sparkle" label={t('settings.plugins.build.label')} onClick={() => (close(false), on.buildPlugin())} />
                <MenuRow action="add-plugin" icon="folder-opened" label={t('settings.plugins.addFolder.label')} onClick={() => (close(false), void on.button({ command: 'add-plugin', label: t('settings.plugins.addFolder.label') }))} />
                <MenuRow action="add-repository" icon="github" label={t('settings.plugins.addFromGitHub.label')} onClick={() => (close(false), void on.button({ command: 'add-repository', label: t('settings.plugins.addFromGitHub.label') }))} />
              </>
            )}
          </MenuButton>
        </div>
      ) : null}
      <TrustNotice />
      {state.local ? (
        <div class="plugin-panel" role="tabpanel" id="plugin-tab-panel" aria-labelledby={`plugin-tab-${tab}`}>
          {cards}
        </div>
      ) : (
        cards
      )}
    </div>
  );
}

/** A listing page's facts: its description, owner, repository, latest release and reports; its scan, or what is installed; and how it was added. */
export function PluginListingBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const key = named(state.page, 'listing:');
  const listing = listings(state).find((one) => one.key === key);

  if (listing === undefined) return null;

  const installed = installedOf(state, listing);
  const inspecting = state.pluginListing?.key === listing.key ? state.pluginListing : null;
  const latest = listing.latest;
  const row = (label: string, value: ComponentChildren) => (
    <div class="settings-row plugin-fact">
      <span class="settings-label">{label}</span>
      <span class="plugin-fact-value">{value}</span>
    </div>
  );
  const scan =
    installed !== undefined ? (
      <>
        {latest !== null && latest.tag !== installed.release?.tag ? t('settings.release.installedOlder.status', { tag: installed.release?.tag ?? '', latest: latest.tag }) : t('settings.release.installed.status', { tag: installed.release?.tag ?? '' })}
        {installed.release?.scan == null ? null : ` ${installed.release.scan}.`}{' '}
        <a href={`https://www.virustotal.com/gui/file/${installed.release?.sha256}`} {...external}>
          {t('settings.release.virusTotal.label')}
        </a>
      </>
    ) : typeof listing.available === 'string' ? (
      t('settings.release.unavailable.status')
    ) : inspecting === null || inspecting.busy ? (
      <DelayedRead tag={null}>{t('settings.release.reading.status')}</DelayedRead>
    ) : inspecting.error !== null ? (
      <>
        <span class="settings-note">{inspecting.error}</span>{' '}
        <button type="button" class="dialog-button" data-command="inspect-listing" onClick={() => on.button({ command: 'inspect-listing', label: t('common.retry.label'), argument: listing.key })}>
          {t('common.retry.label')}
        </button>
      </>
    ) : inspecting.inspection === null ? null : (
      <ReleaseListing found={inspecting.inspection} />
    );

  return (
    <>
      {listing.description === null || listing.description === '' ? null : <p class="settings-row plugin-listing-description">{listing.description}</p>}
      {row(t('settings.release.by.label'), listing.owner ?? t('settings.release.notRead.status'))}
      {row(
        t('settings.plugin.repository.label'),
        <a href={listing.repository} {...external}>
          {listing.repo}
        </a>,
      )}
      {row(
        t('settings.release.latest.label'),
        latest === null ? (
          t('settings.release.notRead.status')
        ) : (
          <>
            <a href={`${listing.repository}/releases/tag/${encodeURIComponent(latest.tag)}`} {...external}>
              {latest.tag}
            </a>
            {[dateOf(latest.publishedAt), listing.license].filter((one) => one != null).map((one) => ` · ${one}`).join('')}
          </>
        ),
      )}
      {listing.added
        ? row(t('settings.release.listing.label'), t('settings.plugin.addedUnscanned.note'))
        : row(
            t('settings.playbook.reports.label'),
            listing.reports == null ? (
              <RichText text={t('settings.release.reportsUnknown.status')} href={INDEX_ISSUES} />
            ) : (
              <a href={listing.reports.url} {...external}>
                {reportCount(listing.reports.open)}
              </a>
            ),
          )}
      {state.local ? row(installed === undefined ? t('settings.release.scan.label') : t('settings.plugin.installed.status'), scan) : null}
    </>
  );
}

/** Add plugin folder…: the folder typed, then the server's look at it, which Add puts in the draft; busy while the server reads or links, and why it failed. */
export interface PluginAdd {
  folder: string;
  found: { plugin: PluginInfo; path: string; link: boolean } | null;
  busy: boolean;
  error: string | null;
}

export type PluginAddAction = { kind: 'close' } | { kind: 'folder'; text: string } | { kind: 'next' } | { kind: 'back' } | { kind: 'add' };

/** Add plugin folder…'s two steps: the folder, then what it holds with the trust question, and Add. */
export function PluginAddView({ dialog, on }: { dialog: PluginAdd; on: (action: PluginAddAction) => Promise<unknown> | void }) {
  const close = (): void => void on({ kind: 'close' });
  const error =
    dialog.error === null ? null : (
      <p class="dialog-error" role="alert">
        {dialog.error}
      </p>
    );

  if (dialog.found === null) {
    return (
      <ModalFrame
        title={t('settings.addPluginFolder.label')}
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        focus="#settings-plugin-folder"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
              {t('common.cancel.label')}
            </button>
            <button type="button" class="dialog-button primary" data-action="plugin-add-next" disabled={dialog.busy || dialog.folder.trim() === ''} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'next' }))}>
              {t('common.next.label')}
            </button>
          </>
        }
      >
        <div class="dialog-field">
          <label class="dialog-label" for="settings-plugin-folder">
            {t('settings.pluginFolder.label')}
          </label>
          <input
            type="text"
            id="settings-plugin-folder"
            class="dialog-input"
            value={dialog.folder}
            placeholder={t('settings.pluginFolder.placeholder')}
            autocomplete="off"
            spellcheck={false}
            disabled={dialog.busy}
            onInput={(event) => on({ kind: 'folder', text: event.currentTarget.value })}
            onKeyDown={(event) => event.key === 'Enter' && pressPrimary(event.currentTarget)}
          />
          <p class="settings-help">{t('settings.pluginFolder.help')}</p>
          {error}
        </div>
      </ModalFrame>
    );
  }

  const { plugin, path, link } = dialog.found;
  const name = plugin.version === '' ? plugin.name : `${plugin.name} ${plugin.version}`;

  return (
    <ModalFrame
      title={t('settings.addPlugin.question', { name: plugin.name })}
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      role="alertdialog"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={() => on({ kind: 'back' })}>
            {t('common.back.label')}
          </button>
          <button type="button" class="dialog-button primary" data-action="plugin-add-confirm" disabled={dialog.busy} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'add' }))}>
            {t('common.add.label')}
          </button>
        </>
      }
    >
      <p class="dialog-detail">
        <RichText text={link ? t('settings.addPlugin.linked.note', { name, id: plugin.id, folder: dialog.folder.trim(), path }) : t('settings.addPlugin.found.note', { name, id: plugin.id, folder: dialog.folder.trim() })} />
      </p>
      <p class="dialog-detail">{plugin.adds.length === 0 ? t('settings.addPlugin.addsNothing.note') : t('settings.addPlugin.adds.note', { parts: plugin.adds.join(' · ') })}</p>
      {plugin.problem === null ? null : <p class="settings-note">{plugin.problem}</p>}
      <p class="dialog-detail">{t('settings.addPlugin.access.note')}</p>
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
  /** The command whose button opened the dialog, which takes the focus back when it closes, and the plugin whose card it is on. */
  opener: string;
  plugin?: string;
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
export function PluginInstallView({ dialog, on }: { dialog: PluginInstall; on: (action: PluginInstallAction) => Promise<unknown> | void }) {
  const close = (): void => void on({ kind: 'close' });
  const error =
    dialog.error === null ? null : (
      <p class="dialog-error" role="alert">
        {dialog.error}
      </p>
    );

  if (dialog.outcome !== null) {
    return (
      <ModalFrame
        title={dialog.mode === 'pin' ? (dialog.outcome.done ? t('settings.release.pinned.status') : t('settings.release.notPinned.status')) : dialog.outcome.done ? t('settings.plugin.installed.status') : t('settings.plugin.notInstalled.status')}
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        role="alertdialog"
        focus=".dialog-foot .primary"
        buttons={
          dialog.outcome.done ? (
            <button type="button" class="dialog-button primary" data-dismiss onClick={close}>
              {t('common.done.label')}
            </button>
          ) : (
            <>
              <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
                {t('common.close.label')}
              </button>
              <button type="button" class="dialog-button primary" data-action="plugin-install-retry" disabled={dialog.busy} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'next' }))}>
                {t('common.retry.label')}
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
        title={dialog.mode === 'pin' ? t('settings.release.setPin.label') : dialog.tag === null ? t('settings.release.installFromGitHub.label') : t('settings.release.install.label')}
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        focus="#settings-plugin-repository"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
              {t('common.cancel.label')}
            </button>
            <button type="button" class="dialog-button primary" data-action="plugin-install-next" disabled={dialog.busy || dialog.repository.trim() === ''} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'next' }))}>
              {t('common.next.label')}
            </button>
          </>
        }
      >
        <div class="dialog-field">
          <label class="dialog-label" for="settings-plugin-repository">
            {t('settings.release.repository.label')}
          </label>
          <input
            type="text"
            id="settings-plugin-repository"
            class="dialog-input"
            value={dialog.repository}
            placeholder={t('settings.release.repository.placeholder')}
            autocomplete="off"
            spellcheck={false}
            disabled={dialog.busy || (dialog.mode === 'install' && dialog.tag !== null)}
            onInput={(event) => on({ kind: 'repository', text: event.currentTarget.value })}
            onKeyDown={(event) => event.key === 'Enter' && pressPrimary(event.currentTarget)}
          />
          {dialog.mode === 'pin' ? (
            <>
              <label class="dialog-label" for="settings-plugin-tag">
                {t('settings.release.tagName.label')}
              </label>
              <input
                type="text"
                id="settings-plugin-tag"
                class="dialog-input"
                value={dialog.tag ?? ''}
                placeholder={t('settings.release.tagName.placeholder')}
                autocomplete="off"
                spellcheck={false}
                disabled={dialog.busy}
                onInput={(event) => on({ kind: 'tag', text: event.currentTarget.value })}
                onKeyDown={(event) => event.key === 'Enter' && pressPrimary(event.currentTarget)}
              />
            </>
          ) : null}
          <p class="settings-help">
            {dialog.busy
              ? t('settings.release.downloading.status')
              : [dialog.tag === null ? t('settings.release.downloadsLatest.help') : t('settings.release.downloadsTag.help', { tag: dialog.tag }), dialog.mode === 'pin' ? t('settings.release.neverRunsHere.help') : t('settings.release.runsOnceInstalled.help')].join(' ')}
          </p>
          {error}
        </div>
      </ModalFrame>
    );
  }

  const found = dialog.found;
  const { plugin } = found;
  const fields = plugin.fields.map((field) => field.label);
  const confirm = dialog.mode === 'pin' ? t('settings.release.setPin.label') : t('settings.release.installAndTurnOn.label');
  const declares = [...plugin.adds, ...(fields.length === 0 ? [] : [t('settings.release.settings.label', { fields: fields.join(', ') })])];

  return (
    <ModalFrame
      title={dialog.mode === 'pin' ? t('settings.release.pin.question', { name: plugin.name, tag: found.tag }) : t('settings.release.install.question', { name: plugin.name, tag: found.tag })}
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      role="alertdialog"
      focus=".dialog-foot [data-dismiss]"
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={() => on({ kind: 'back' })}>
            {t('common.back.label')}
          </button>
          <button type="button" class="dialog-button primary" data-action="plugin-install-confirm" disabled={dialog.busy} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'install' }))}>
            {confirm}
          </button>
        </>
      }
    >
      <p class="dialog-detail">
        <RichText text={t('settings.release.plugin.label', { name: `${plugin.name} ${plugin.version}`, id: plugin.id, owner: found.owner })} />
        {found.description === null || found.description === '' ? '' : `: ${found.description}`}
      </p>
      <p class="dialog-detail plugin-release-facts">
        <RichText text={t('settings.release.source.label', { repository: found.repository, tag: found.tag, commit: found.commit, hash: found.sha256 })} href={found.repository} />
        {dialog.compare === null || dialog.compare === found.tag ? null : (
          <>
            {' '}
            (
            <a href={`${found.repository}/compare/${dialog.compare}...${found.tag}`} target="_blank" rel="noopener noreferrer">
              {t('settings.release.changesSince.label', { tag: dialog.compare })}
            </a>
            )
          </>
        )}
      </p>
      {found.changed === null ? null : (
        <p class="dialog-detail settings-note plugin-release-facts">
          <RichText text={found.changed.since === 'pinned' ? t('settings.release.changedSincePinned.note', { tag: found.tag, commit: found.changed.commit, hash: found.changed.sha256 }) : t('settings.release.changedSinceInstalled.note', { tag: found.tag, commit: found.changed.commit, hash: found.changed.sha256 })} />
        </p>
      )}
      <p class="dialog-detail">{declares.length === 0 ? t('settings.release.declaresNothing.note') : t('settings.release.declares.note', { parts: declares.join(' · ') })}</p>
      {dialog.mode === 'pin' ? (
        <p class="dialog-detail">{t('settings.release.pinOnly.note')}</p>
      ) : found.installed === null ? null : (
        <p class="dialog-detail">{t('settings.release.replaces.note', { tag: found.installed })}</p>
      )}
      <ReleaseListing found={found} />
      {plugin.problem === null ? null : <p class="settings-note">{plugin.problem}</p>}
      <p class="dialog-detail">
        {[t('settings.release.access.note'), found.listed ? t('settings.release.scansMiss.note') : t('settings.release.trust.note'), ...(dialog.saves ? [t('settings.release.savesFirst.note', { button: confirm })] : [])].join(' ')}
      </p>
      {found.environments.length === 0 ? null : (
        <label class="dialog-check">
          <input type="checkbox" checked={dialog.everywhere} disabled={dialog.busy} onChange={(event) => on({ kind: 'everywhere', on: event.currentTarget.checked })} />
          <span>{t('settings.release.alsoUpdate.label', { names: found.environments.join(', ') })}</span>
        </label>
      )}
      {dialog.busy ? <p class="settings-help">{dialog.everywhere ? t('settings.release.installingEverywhere.status') : t('settings.release.installing.status')}</p> : null}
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
  const virusTotalUrl = `https://www.virustotal.com/gui/file/${found.sha256}`;
  const virusTotal = (
    <a href={virusTotalUrl} {...external}>
      {t('settings.release.virusTotal.label')}
    </a>
  );

  if (!found.listed) {
    return <p class="dialog-detail"><RichText text={t('settings.release.notScanned.note')} href={virusTotalUrl} /></p>;
  }

  return (
    <>
      <p class="dialog-detail plugin-scan">
        {found.scan === null ? t('settings.release.listed.status') : <RichText text={t('settings.release.listedAndScanned.status', { scan: found.scan.line })} href={found.scan.runUrl} />}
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
          <><RichText text={t('settings.release.reportsUnknown.status')} href={INDEX_ISSUES} />.</>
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

/** Add from GitHub…: the repository typed as owner/name; busy while this environment's gh reads it, and why it was refused. */
export interface PluginRepositoryAdd {
  repository: string;
  busy: boolean;
  error: string | null;
}

export type PluginRepositoryAddAction = { kind: 'close' } | { kind: 'repository'; text: string } | { kind: 'add' };

/** Add from GitHub…'s dialog: the repository, then Add, which adds it to Browse and installs nothing. */
export function PluginRepositoryAddView({ dialog, on }: { dialog: PluginRepositoryAdd; on: (action: PluginRepositoryAddAction) => Promise<unknown> | void }) {
  const close = (): void => void on({ kind: 'close' });

  return (
    <ModalFrame
      title={t('settings.addFromGitHub.label')}
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      focus="#settings-plugin-repository"
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
            {t('common.cancel.label')}
          </button>
          <button type="button" class="dialog-button primary" data-action="plugin-repository-add" disabled={dialog.busy || dialog.repository.trim() === ''} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'add' }))}>
            {t('common.add.label')}
          </button>
        </>
      }
    >
      <div class="dialog-field">
        <label class="dialog-label" for="settings-plugin-repository">
          {t('settings.release.repository.label')}
        </label>
        <input
          type="text"
          id="settings-plugin-repository"
          class="dialog-input"
          value={dialog.repository}
          placeholder={t('settings.addFromGitHub.placeholder')}
          autocomplete="off"
          spellcheck={false}
          disabled={dialog.busy}
          onInput={(event) => on({ kind: 'repository', text: event.currentTarget.value })}
          onKeyDown={(event) => event.key === 'Enter' && pressPrimary(event.currentTarget)}
        />
        <p class="settings-help">{dialog.busy ? t('settings.addFromGitHub.checking.status') : t('settings.addFromGitHub.help')}</p>
        {dialog.error === null ? null : (
          <p class="dialog-error" role="alert">
            {dialog.error}
          </p>
        )}
      </div>
    </ModalFrame>
  );
}
