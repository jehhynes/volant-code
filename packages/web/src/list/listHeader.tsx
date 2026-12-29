// The list's header: its title row of source icons, the auto-start switch, the bell, the filter, New session, More actions and the
// pin, which never wraps (headerFit.ts), and the filter line under it, with their menus (menu.tsx), each holding whether it is open; the search,
// the dialogs and the sources are the server's and the slices'.
import { t } from '../language/pageTexts.js';
import { useSlice } from '../shell/store.js';
import type { EnvironmentsDialog } from './environmentsDialog.js';
import type { PageNotices } from './pageNotices.js';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks';
import type { SourceIcon, ThemeColor, NoticeAction, PageHeader, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import { AUTO_START_SET, NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@volant/shared/routes/listHeaderRoutes';
import type { HeldSessions } from '../console/heldSessions.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { ConnectionDot } from '../connection/connectionView.js';
import type { Settings } from '../settings/settings.js';
import type { Toast } from '../shell/toast.js';
import type { RestartHolder } from './holderRestart.js';
import type { UpdateDialog } from './updateDialog.js';
import type { AutoStartState, BellNotice, ListSlice } from './listSlice.js';
import type { NewSession } from './newSession.js';
import { useHeaderFit } from './headerFit.js';
import { NoticeBell } from './noticeBell.js';
import { projectsHidden } from './projectsMenu.js';
import type { ProjectsMenuProps } from './projectsMenu.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { FilterButton, FilterLine, filterParts } from './filterPanel.js';
import type { ListSearch } from './search.js';

/** A color as dark and light CSS properties named `prefix`: one color serves both themes. */
export function themeColor(prefix: string, color: string | ThemeColor | undefined): Record<string, string> {
  if (color === undefined) return {};
  const { dark, light } = typeof color === 'string' ? { dark: color, light: color } : color;

  return { [`--${prefix}-dark`]: dark, [`--${prefix}-light`]: light };
}

/**
 * A source kind's declared logo (`SourceIcon`), gray while off, with `extra` classes. A kind without one, such as the built-in ad-hoc and
 * schedule sources, draws nothing, or with `plug` a plug, so a header button is never blank.
 */
export function SourceLogo({ icon, enabled, extra = '', plug = false }: { icon: SourceIcon | undefined; enabled: boolean; extra?: string; plug?: boolean }) {
  const state = `${enabled ? '' : ' off'}${extra === '' ? '' : ` ${extra}`}`;

  if (icon === undefined) {
    return plug ? <span class={`codicon codicon-plug source-logo${state}`} aria-hidden="true"></span> : null;
  }

  const paint = icon.outline
    ? { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }
    : { fill: 'currentColor', ...(icon.fillRule === 'evenodd' ? { 'fill-rule': 'evenodd' } : {}) };
  const style = { ...themeColor('source', icon.color), ...(icon.width === undefined ? {} : { '--source-icon-width': `${icon.width}px` }) };

  return (
    <svg class={`source-logo${icon.color === undefined ? '' : ' source-color'}${icon.width === undefined ? '' : ' wide'}${state}`} style={Object.keys(style).length === 0 ? undefined : style} viewBox={icon.viewBox} aria-hidden="true" focusable="false">
      <path {...(paint as Record<string, string>)} d={icon.path} />
    </svg>
  );
}

/** A source as the header and More name it: its kind's label, such as GitHub, with the source's own name when the kind has several. */
function sourceName(group: SourceGroup, name: string): string {
  return group.sources.length > 1 ? `${group.label ?? group.kind}: ${name}` : (group.label ?? name);
}

/** A source of the header, by its name and its project, since two managing environments may each have a source of one name. */
type HeaderSource = SourceGroup['sources'][number];

const sourceKey = (source: HeaderSource): string => `${source.project ?? ''} ${source.name}`;

/** A source kind with its sources on or off as a press not yet confirmed set them. */
function withPressed(group: SourceGroup, pressed: (key: string) => boolean | undefined): SourceGroup {
  if (group.sources.every((one) => pressed(sourceKey(one)) === undefined)) return group;

  const sources = group.sources.map((one) => ({ ...one, enabled: pressed(sourceKey(one)) ?? one.enabled }));

  return { ...group, sources, enabled: sources.some((one) => one.enabled) };
}

/** A check row of a source, which turns it on or off. */
function SourceRow({ source, turn, lead, label }: { source: HeaderSource; turn(source: HeaderSource): void; lead?: ComponentChildren; label: string }) {
  return <MenuRow check="box" checked={source.enabled} action="list-source-entry" data={{ 'data-source': source.name, 'data-project': source.project }} lead={lead} label={label} onClick={() => turn(source)} />;
}

/**
 * A source kind's header icon: its logo, gray while every source of the kind is off, and the server's tooltip. With one source a
 * click turns it on or off; with several it opens a menu with a check row per source, which stays open so several can change.
 */
function SourceButton({ group, turn, named }: { group: SourceGroup; turn(source: HeaderSource): void; named(source: HeaderSource): string }) {
  const attrs = { 'data-key': `source-${group.kind}` };
  const logo = <SourceLogo enabled={group.enabled} icon={group.icon} plug />;

  if (group.sources.length < 2) {
    const one = group.sources[0];

    return (
      <div class="menu-anchor" {...attrs}>
        <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} aria-pressed={group.enabled} data-tip={group.title} aria-label={sourceName(group, one?.name ?? group.kind)} onClick={() => one !== undefined && turn(one)}>
          {logo}
        </button>
      </div>
    );
  }

  return (
    <MenuButton attrs={attrs} look="icon" class="source-toggle" action="list-source" data={{ 'data-kind': group.kind }} title={group.title} name={group.label ?? group.kind} face={logo}>
      {() => (
        <ul class="glass menu source-menu" role="menu" aria-label={t('list.header.sources.label', { kind: group.label ?? group.kind })}>
          {group.sources.map((one) => (
            <li role="none">
              <SourceRow source={one} turn={turn} label={named(one)} />
            </li>
          ))}
        </ul>
      )}
    </MenuButton>
  );
}

/** A folded source kind's icon (`.sources-folded`, list.css): drawn as its button is, out of sight, so the header measures what it would need. */
function SourceStandIn({ group }: { group: SourceGroup }) {
  return (
    <div class="menu-anchor">
      <button type="button" class="icon source-toggle" tabIndex={-1}>
        <SourceLogo enabled={group.enabled} icon={group.icon} plug />
      </button>
    </div>
  );
}

/** What a press on the auto-start switch sets: on from all off, else off, so no press starts work the operator stopped. */
export const autoStartPress = (state: AutoStartState): boolean => state === 'off';

/** How long a press shows once the server has taken it while no list header carries the change. */
const PRESS_SHOWN_MS = 5_000;

/**
 * What presses set, each by its key, shown over what the list says (`listed`) until the server has answered and the list agrees, in either order:
 * a refusal, or no such list within {@link PRESS_SHOWN_MS} of the answer, shows the list's again. A key takes no other press meanwhile, so a
 * second one never undoes the first.
 */
function usePressed<T>(listed: (key: string) => T | undefined): { of(key: string): T | undefined; press(key: string, value: T, send: () => Promise<boolean>): void } {
  const presses = useRef(new Map<string, { value: T; taken: boolean }>()).current;
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  /** The press of `key` still to be confirmed; one that is goes. */
  const waiting = (key: string): { value: T; taken: boolean } | undefined => {
    const press = presses.get(key);

    if (press?.taken === true && listed(key) === press.value) presses.delete(key);
    return presses.get(key);
  };

  return {
    of: (key) => waiting(key)?.value,
    press: (key, value, send) => {
      if (waiting(key) !== undefined) return;

      const pressed = { value, taken: false };
      const end = (): void => {
        if (presses.get(key) === pressed) presses.delete(key);
        redraw(null);
      };

      presses.set(key, pressed);
      redraw(null);
      void send().then((taken) => {
        if (!taken) return end();
        pressed.taken = true;
        setTimeout(end, PRESS_SHOWN_MS);
        redraw(null);
      });
    },
  };
}

/**
 * The auto-start switch (each project's `autoStart`): on, work from triage or a schedule starts by itself; off, it waits in Not started; mixed
 * while some checked projects' is on and some off. A slide toggle with no label, whose knob carries run-all while on and debug-pause while off
 * or mixed; the tooltip names it and its state. A press turns every checked project on from all off, else off (`autoStartPress`), and slides it
 * at once, before the servers' next headers confirm it (`usePressed`). With no project to act on (`state` null), it shows off and takes no press.
 */
function AutoStartSwitch({ state, set }: { state: AutoStartState | null; set(on: boolean): Promise<boolean> }) {
  const pressed = usePressed<AutoStartState>(() => state ?? undefined);
  // With nothing left to act on, a press not yet confirmed no longer shows.
  const shown = state === null ? 'off' : (pressed.of('') ?? state);
  const press = (): void => {
    const next = autoStartPress(shown);

    pressed.press('', next ? 'on' : 'off', () => set(next));
  };
  const title = t(state === null ? 'list.autoStart.held.tip' : shown === 'on' ? 'list.autoStart.on.tip' : shown === 'off' ? 'list.autoStart.off.tip' : 'list.autoStart.mixed.tip');

  return (
    <button
      type="button"
      class={`icon auto-start${shown === 'mixed' ? ' mixed' : ''}`}
      // A switch has no mixed state, so the mixed one reads as a checkbox.
      role={shown === 'mixed' ? 'checkbox' : 'switch'}
      aria-checked={shown === 'mixed' ? 'mixed' : shown === 'on'}
      aria-label={t('list.autoStart.label')}
      data-action="list-auto-start"
      data-tip={title}
      disabled={state === null}
      onClick={press}
    >
      <span class="auto-start-track" aria-hidden="true">
        <span class={`auto-start-knob codicon codicon-${shown === 'on' ? 'run-all' : 'debug-pause'}`}></span>
      </span>
    </button>
  );
}

/** A More Actions row: its codicon in the gutter, then its label. */
function MoreRow({ action, icon, label, run }: { action: string; icon: string; label: string; run(): void }) {
  return (
    <li role="none">
      <MenuRow action={action} icon={icon} label={label} onClick={run} />
    </li>
  );
}

const Separator = ({ classes = 'menu-separator' }: { classes?: string }) => <li class={classes} role="separator"></li>;

/** What More actions' rows do. */
interface MoreActions {
  turn(source: HeaderSource): void;
  /** A source's name as a row shows it: with its project's while several projects are checked. */
  named(source: HeaderSource): string;
  toggleItemNumbers(): void;
  toggleProjectBadges(): void;
  poll(): void;
  /** Opens Volant Code in the extension's host; left out where More actions does not offer it. */
  openInExtension?: (() => void) | undefined;
  /** Opens the Your environments dialog. */
  environments(): void;
}

/**
 * More actions: Show item numbers, Show project badge while several projects are checked (`showProjectBadges` is null otherwise, as no row has
 * a badge then), Check sources now and, where offered, Open in the extension. On a phone, and in a header too narrow for
 * them (`folded`), the source icons come first as a check row per source.
 */
function MoreMenu({ header, folded, showItemNumbers, showProjectBadges, actions }: { header: PageHeader | null; folded: boolean; showItemNumbers: boolean; showProjectBadges: boolean | null; actions: MoreActions }) {
  const sources = (header?.sources ?? []).flatMap((group) =>
    group.sources.map((one) => (
      <li role="none" class="more-source">
        <SourceRow source={one} turn={actions.turn} lead={<SourceLogo enabled={one.enabled} icon={group.icon} plug />} label={actions.named(one) === one.name ? sourceName(group, one.name) : `${group.label ?? group.kind}: ${actions.named(one)}`} />
      </li>
    )),
  );

  return (
    <ul class={`glass menu more-menu${folded ? ' folded' : ''}`} role="menu" aria-label={t('common.moreActions.label')}>
      {sources.length === 0 ? null : [...sources, <Separator classes="menu-separator more-source" />]}
      <li role="none">
        <MenuRow check="box" checked={showItemNumbers} action="list-item-numbers" label={t('list.more.numbers.label')} onClick={actions.toggleItemNumbers} />
      </li>
      {showProjectBadges === null ? null : (
        <li role="none">
          <MenuRow check="box" checked={showProjectBadges} action="list-project-badges" label={t('list.more.projectBadge.label')} onClick={actions.toggleProjectBadges} />
        </li>
      )}
      <Separator />
      <MoreRow action="list-poll" icon="refresh" label={t('list.more.checkSources.label')} run={actions.poll} />
      <MoreRow action="list-environments" icon="server-environment" label={t('list.environments.open.label')} run={actions.environments} />
      {actions.openInExtension === undefined ? null : <MoreRow action="list-open-in-extension" icon="link-external" label={t('list.more.inExtension.label')} run={actions.openInExtension} />}
    </ul>
  );
}

export interface ListHeaderProps {
  /** The filter's projects. */
  projectsMenu: ProjectsMenuProps;
  /** Where a phone's filter sheet is drawn (`FilterButton`). */
  filterSheet?: { host: HTMLElement; sync(): void } | undefined;
  /** The servers' latest list headers and lists; the search takes a key of a listed row at once. */
  list: Pick<ListSlice, 'get' | 'notices' | 'checked' | 'autoStart' | 'nameOf' | 'sourcesOf'>;
  /** The connection's dot beside the title, and whether the page is this computer's, which offers Restart and resume. */
  connection: Pick<ConnectionSlice, 'dot' | 'local'>;
  now: number;
  /** Whether the list is pinned, for the pin button at the header's end; left out, the header has no pin. */
  pinned?: boolean | undefined;
  /** The pin button: unpins the list into the drawer if it is pinned as it is pressed, else pins it as a column. */
  togglePin(): void;
  /** Whether the list shows ticket and link numbers on this device. */
  showItemNumbers: boolean;
  /** Toggles whether the list shows ticket and link numbers on this device. */
  toggleItemNumbers(): void;
  /** Whether the list's rows show their projects' tiles on this device. */
  showProjectBadges: boolean;
  toggleProjectBadges(): void;
  search: ListSearch;
  newSession: NewSession;
  held: HeldSessions;
  restart: RestartHolder;
  update: UpdateDialog;
  /** The commands of a project's managing environment, which its source toggles, auto-start and Check sources now go to. */
  postOf(project: string): Post;
  /** The commands of the environment at an address, which a bell notice's ×, Dismiss all and action go to. */
  postAt(address: string): Post;
  /** Shows the environment at an address in Server, before a notice's Review opens it. */
  showEnvironment(address: string): void;
  /** The page's toast, which shows why the header's action failed. */
  toast: Pick<Toast, 'refuse' | 'working'>;
  /** Settings, which a notice opens. */
  settings: Pick<Settings, 'open'>;
  /**
   * More actions' Open in the extension: asks the extension to open Volant Code in its host, resolving to why it could not, or null; left out
   * where it is not offered (`Links.hostLaunch`).
   */
  openInExtension?: (() => Promise<string | null>) | undefined;
  /** More actions' Your environments…: the environments this page reaches. */
  openEnvironments(): void;
  /** The page's own notices, which the bell lists first, and the list's Why?, which opens it. */
  local?: (Pick<PageNotices, 'notices' | 'act' | 'asked'> & { unreached: Pick<EnvironmentsDialog['unreached'], 'get' | 'subscribe'> }) | undefined;
}

const NO_ASK: PageNotices['asked'] = { get: () => ({ asked: 0, focus: null }), subscribe: () => () => {} };
const NO_UNREACHED: Pick<EnvironmentsDialog['unreached'], 'get' | 'subscribe'> = { get: () => ({ names: [], page: null }), subscribe: () => () => {} };

/**
 * The header: one title row, the title taking what is left and ending in an ellipsis, then the source icons and the auto-start switch at the
 * left, and the bell, the filter, New session, More actions and the pin at the right; and under it, while a filter applies, the filter line (filterPanel.tsx). A row too narrow for the source icons moves them to More actions, as a phone's does (`useHeaderFit`). Each menu is a `Menu`, which
 * holds whether it is open and takes its keys.
 */
export function ListHeader({ projectsMenu, filterSheet, list, connection, now, pinned, togglePin, showItemNumbers, toggleItemNumbers, showProjectBadges, toggleProjectBadges, search, newSession, held, restart, update, postOf, postAt, showEnvironment, toast, settings, openInExtension, openEnvironments, local }: ListHeaderProps) {
  const opened = useSlice(local?.asked ?? NO_ASK);

  // The `127.0.0.1` page's notice follows its own environment's last hello.
  useSlice(local?.unreached ?? NO_UNREACHED);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [sourcesAsked, setSourcesAsked] = useState(false);
  const fit = useHeaderFit(row, () => row.current?.querySelector<HTMLElement>('.more-actions') ?? null);
  const heldSource = (key: string): HeaderSource | undefined => list.get().header?.sources.flatMap((group) => group.sources).find((one) => sourceKey(one) === key);
  const turned = usePressed((key) => heldSource(key)?.enabled);
  const listedHeader = list.get().header;
  /** The list's header, each source pressed as the press set it. */
  const header = listedHeader === null ? null : { ...listedHeader, sources: listedHeader.sources.map((group) => withPressed(group, turned.of)) };
  const refused = toast.refuse;
  const openSettings = (page?: string): void => settings.open(page);
  const sources = header?.sources ?? [];
  /** Empties the search box, checks every source and project and takes the first time range. */
  const clearFilters = (): void => {
    search.setRange(0);
    search.clear();
    search.showSources();
    for (const one of projectsMenu.choices) if (!projectsMenu.checked.includes(one.key)) projectsMenu.toggle(one.key);
  };
  const hiddenSources = search.hiddenSources();
  const filter = {
    search,
    sources: list.sourcesOf(search.rows()),
    hiddenSources,
    projects: projectsMenu,
    shown: search.filtered(list.get().groups).groups.reduce((count, group) => count + group.rows.length, 0),
    clear: clearFilters,
  };
  const parts = filterParts(filter);
  const waitingSources = search.waitingSources();
  const waitingIn = projectsHidden(projectsMenu).waiting ? 'project' : hiddenSources.some((one) => waitingSources.has(one)) ? 'source' : null;
  /** What the filter button's amber dot says; null while no hidden project or source has work waiting. */
  const waiting = waitingIn === null ? null : t(waitingIn === 'project' ? 'list.filter.hiddenProject.note' : 'list.filter.hiddenSource.note');
  /** Runs a server command; its refusal shows in the toast. */
  const command = async (run: () => Promise<{ failed: { body: Record<string, unknown> } } | { value: unknown }>, failed: string): Promise<boolean> => {
    refused(null);

    const answer = await run();

    if ('failed' in answer) {
      refused(String(answer.failed.body['error'] ?? failed));
      return false;
    }

    return true;
  };
  /** The managing environment of the first checked project, which a source of an earlier build's header, naming no project, belongs to. */
  const postFor = (project: string | undefined): Post => postOf(project ?? list.checked()[0] ?? '');
  /** Turns one source to the other of what the list holds for it now, at its project's managing environment, showing it at once. */
  const turn = (source: HeaderSource): void => {
    const held = heldSource(sourceKey(source));

    if (held !== undefined) turned.press(sourceKey(held), !held.enabled, () => command(() => call(postFor(held.project), SOURCE_SET, { name: held.name, enabled: !held.enabled }), t('list.source.failed.error')));
  };
  const named = (source: HeaderSource): string => (source.project === undefined || list.checked().length < 2 ? source.name : `${source.name} (${list.nameOf(source.project)})`);
  /**
   * Sets auto-start of the switch's projects, each at its managing environment, for every device; the servers' next list headers show the
   * change. A project an earlier build's environment names by none of its own (`@`) goes without a key, which there means its one project.
   * Whether every server took it.
   */
  const setAutoStart = (keys: readonly string[]) => async (enabled: boolean): Promise<boolean> => {
    const sent = keys.map((key) => command(() => call(postOf(key), AUTO_START_SET, key.startsWith('@') ? { enabled } : { enabled, project: key }), t('list.autoStart.failed.error')));

    return (await Promise.all(sent)).every((taken) => taken);
  };
  const autoStart = header === null ? null : list.autoStart();
  const polling = useRef(false);
  /**
   * Check sources now: at each checked project's managing environment once, or at one environment. The card says it was requested, as each server
   * answers before its checks end.
   */
  const poll = async (at?: Post): Promise<void> => {
    if (polling.current) return;

    const posts = at !== undefined ? [at] : [...new Set(list.checked().map((key) => postOf(key)))];

    // Before the first list comes, no project is known.
    if (posts.length === 0) return refused(t('list.poll.noProject.error'));
    polling.current = true;
    refused(null);

    const card = toast.working(t('list.poll.requested.status'));
    const failed = (await Promise.all(posts.map((one) => call(one, SOURCES_POLL, {})))).find((answer) => 'failed' in answer);

    polling.current = false;
    if (failed !== undefined && 'failed' in failed) card.failed(String(failed.failed.body['error'] ?? t('list.poll.failed.error')));
    else card.done();
  };
  /** Opens Volant Code in the extension's host; why it could not shows in the toast. */
  const launchHost = (launch: () => Promise<string | null>): void => {
    refused(null);
    void launch().then((error) => {
      if (error !== null) refused(error);
    });
  };
  /**
   * The bell's × on a notice, at the environment that sent it, or Dismiss all, at each environment with a notice to dismiss: each server keeps
   * it for every device and its next list leaves the notice out.
   */
  const dismiss = (one: BellNotice | null): Promise<unknown> => {
    const at = one === null ? [...new Set(list.notices().filter((entry) => entry.notice.dismissible).map((entry) => entry.address))] : [one.address];

    return Promise.all(at.map((address) => command(() => call(postAt(address), NOTICE_DISMISS, one === null ? { all: true } : { id: one.notice.id }), t('list.notice.notDismissed.error'))));
  };
  /** A notice's action, on the environment that sent it. */
  const act = (action: NoticeAction, address: string): void => {
    if (action.kind === 'holder-restart') restart.open(address);
    else if (action.kind === 'update') update.open(address, action.version);
    else if (action.kind === 'settings') openSettings(action.page);
    else if (action.kind === 'sources') {
      // More lists the sources as check rows when they are folded; this opens it with them shown at any width.
      row.current?.querySelector<HTMLElement>('.more-actions')?.click();
      setSourcesAsked(true);
    }
    else if (action.kind === 'held') {
      showEnvironment(address);
      held.open('sessions', address);
    } else if (action.kind === 'poll') void poll(postAt(address));
  };
  return (
    <>
      {/* The bar alone in its box, so its sticky position has no room to move (shell.css). */}
      <div class="bar-frame">
        <div ref={row} class={`list-header${fit.folded ? ' sources-folded' : ''}${fit.narrowed === null ? '' : ' narrowed'}`}>
          {/* Shown only in the phone's layout (list.css), where the list is its own view and no window title names the app. */}
          <span class="list-title">
            <img class="list-title-icon" src="icons/icon-32.png" srcset="icons/icon-72.png 2x, icons/icon-96.png 3x" alt="" width="28" height="28" />
            <span class="list-title-text">{t('common.product.label')}</span>
            <ConnectionDot dot={connection.dot()} />
          </span>
          {/* Folded, stand-ins out of sight keep the icons' width measured; their menus close as the buttons go. */}
          {sources.length === 0 ? null : (
            <div class="header-sources" aria-hidden={fit.folded ? 'true' : undefined} inert={fit.folded}>
              {sources.map((group) => (fit.folded ? <SourceStandIn key={group.kind} group={group} /> : <SourceButton key={group.kind} group={group} turn={turn} named={named} />))}
            </div>
          )}
          {/* Ends the header's left part: what follows keeps to the right (list.css). */}
          {autoStart === null ? null : <AutoStartSwitch key={autoStart.projects.join(' ')} state={autoStart.state} set={setAutoStart(autoStart.projects)} />}
          {sources.length === 0 ? null : <span class="header-separator" aria-hidden="true"></span>}
          <NoticeBell notices={list.notices()} local={local?.notices()} actLocal={local?.act} opened={local === undefined ? undefined : opened} now={now} act={act} dismiss={dismiss} />
          <FilterButton {...filter} waiting={waiting} buttonRef={toggleButton} sheet={filterSheet} />
          <button type="button" class="icon" data-action="list-new-session" data-tip={t('common.newSession.label')} aria-label={t('common.newSession.label')} onClick={() => void newSession.open()}>
            <span class="codicon codicon-add" aria-hidden="true"></span>
          </button>
          <MenuButton attrs={{ 'data-key': 'more' }} look="icon" class="more-actions" action="list-more" title={t('common.moreActions.label')} name={t('common.moreActions.label')} icon="ellipsis" onPress={() => setSourcesAsked(false)}>
            {(close) => {
              /** A row that is done with the menu closes it first. */
              const then = (run: () => void) => (): void => {
                close();
                run();
              };

              return (
                <MoreMenu
                  header={header}
                  folded={fit.folded || sourcesAsked}
                  showItemNumbers={showItemNumbers}
                  showProjectBadges={projectsMenu.checked.length < 2 ? null : showProjectBadges}
                  actions={{
                    turn,
                    named,
                    toggleItemNumbers,
                    toggleProjectBadges,
                    poll: then(() => void poll()),
                    environments: then(openEnvironments),
                    ...(openInExtension === undefined ? {} : { openInExtension: then(() => launchHost(openInExtension)) }),
                  }}
                />
              );
            }}
          </MenuButton>
          {/* Outside the phone's layout (list.css), as VS Code's pin: pinned, the list is a column; unpinned, a drawer. Left out where it changes nothing (pageTree.tsx). */}
          {pinned === undefined ? null : (
            <button type="button" class="icon list-pin" data-action="list-pin" data-tip={t(pinned ? 'list.unpin.label' : 'list.pin.label')} aria-label={t(pinned ? 'list.unpin.label' : 'list.pin.label')} aria-controls="list" onClick={togglePin}>
              <span class={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
            </button>
          )}
        </div>
      </div>
      <FilterLine parts={parts} open={() => {
        // The button takes the focus back as the panel closes, as the line can be gone by then.
        toggleButton.current?.focus();
        toggleButton.current?.click();
      }} clear={() => {
        clearFilters();
        toggleButton.current?.focus();
      }} />
    </>
  );
}
