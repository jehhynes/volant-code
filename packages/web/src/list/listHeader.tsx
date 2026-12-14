// The list's header: its title row of source icons, the auto-start switch, the bell, the filter, New session, More actions and the
// pin, which never wraps (headerFit.ts), and the filter's row under it, with their menus (menu.tsx), each holding whether it is open; the search,
// the dialogs and the sources are the server's and the slices'.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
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
import type { AutoStartState, BellNotice, ListSlice } from './listSlice.js';
import type { NewSession } from './newSession.js';
import { useHeaderFit } from './headerFit.js';
import { NoticeBell } from './noticeBell.js';
import { ProjectsMenu, projectsHidden } from './projectsMenu.js';
import type { ProjectsMenuProps } from './projectsMenu.js';
import { Menu } from '../shell/menu.js';
import { RANGES } from './search.js';
import type { ListSearch } from './search.js';

/** A colour as dark and light CSS properties named `prefix`: one colour serves both themes. */
export function themeColor(prefix: string, color: string | ThemeColor | undefined): Record<string, string> {
  if (color === undefined) return {};
  const { dark, light } = typeof color === 'string' ? { dark: color, light: color } : color;

  return { [`--${prefix}-dark`]: dark, [`--${prefix}-light`]: light };
}

/** A source kind's declared logo (`SourceIcon`), grey while off, with `extra` classes; a kind without one shows a plug, so its button is never blank. */
export function SourceLogo({ icon, enabled, extra = '' }: { icon: SourceIcon | undefined; enabled: boolean; extra?: string }) {
  const state = `${enabled ? '' : ' off'}${extra === '' ? '' : ` ${extra}`}`;

  if (icon === undefined) {
    return <span class={`codicon codicon-plug source-logo${state}`} aria-hidden="true"></span>;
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

/** A menu row's left gutter: a check mark for a checked row, or nothing, as the page's other menus draw it. */
function Gutter({ checked }: { checked: boolean }) {
  return <span class="menu-gutter" aria-hidden="true">{checked ? <span class="codicon codicon-check"></span> : null}</span>;
}

/** A source as the header and More name it: its kind's label, such as GitHub, with the source's own name when the kind has several. */
function sourceName(group: SourceGroup, name: string): string {
  return group.sources.length > 1 ? `${group.label ?? group.kind}: ${name}` : (group.label ?? name);
}

/** A source of the header, by its name and its project, since two managing environments may each have a source of one name. */
type HeaderSource = SourceGroup['sources'][number];

/** A check row of a source, which turns it on or off. */
function SourceRow({ source, turn, children }: { source: HeaderSource; turn(source: HeaderSource): void; children: ComponentChildren }) {
  const { name, enabled } = source;

  return (
    <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={enabled} data-action="list-source-entry" data-source={name} data-project={source.project} onClick={() => turn(source)}>
      <Gutter checked={enabled} />
      {children}
    </button>
  );
}

/**
 * A source kind's header icon: its logo, grey while every source of the kind is off, and the server's tooltip. With one source a
 * click turns it on or off; with several it opens a menu with a check row per source, which stays open so several can change.
 */
function SourceButton({ group, turn, named }: { group: SourceGroup; turn(source: HeaderSource): void; named(source: HeaderSource): string }) {
  const attrs = { 'data-key': `source-${group.kind}` };
  const logo = <SourceLogo enabled={group.enabled} icon={group.icon} />;

  if (group.sources.length < 2) {
    const one = group.sources[0];

    return (
      <div class="menu-anchor" {...attrs}>
        <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} aria-pressed={group.enabled} title={group.title} aria-label={sourceName(group, one?.name ?? group.kind)} onClick={() => one !== undefined && turn(one)}>
          {logo}
        </button>
      </div>
    );
  }

  return (
    <Menu
      class="menu-anchor"
      attrs={attrs}
      button={(open, toggle) => (
        <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} aria-haspopup="menu" aria-expanded={open} title={group.title} aria-label={group.label ?? group.kind} onClick={toggle}>
          {logo}
        </button>
      )}
    >
      {() => (
        <ul class="glass menu source-menu" role="menu" aria-label={`${group.label ?? group.kind} sources`}>
          {group.sources.map((one) => (
            <li role="none">
              <SourceRow source={one} turn={turn}>
                <span class="title">{named(one)}</span>
              </SourceRow>
            </li>
          ))}
        </ul>
      )}
    </Menu>
  );
}

/** A folded source kind's icon (`.sources-folded`, list.css): drawn as its button is, out of sight, so the header measures what it would need. */
function SourceStandIn({ group }: { group: SourceGroup }) {
  return (
    <div class="menu-anchor">
      <button type="button" class="icon source-toggle" tabIndex={-1}>
        <SourceLogo enabled={group.enabled} icon={group.icon} />
      </button>
    </div>
  );
}

/** What a press on the auto-start switch sets: on from all off, else off, so no press starts work the operator stopped. */
export const autoStartPress = (state: AutoStartState): boolean => state === 'off';

/** How long the switch shows a press the server has taken before its list header, which carries the change, arrives. */
const AUTO_START_PENDING_MS = 5_000;

/**
 * The auto-start switch (each project's `autoStart`): on, work from triage or a schedule starts by itself; off, it waits in Not started; mixed
 * while some checked projects' is on and some off. A slide toggle with no label, whose knob carries run-all while on and debug-pause while off
 * or mixed; the tooltip names it and its state. A press turns every checked project on from all off, else off (`autoStartPress`), and slides it
 * at once, before the servers' next headers confirm it; a refusal, or no header within {@link AUTO_START_PENDING_MS}, slides it back.
 */
function AutoStartSwitch({ state, set }: { state: AutoStartState; set(on: boolean): Promise<boolean> }) {
  const [pending, setPending] = useState<AutoStartState | null>(null);
  const shown = pending ?? state;

  useEffect(() => {
    if (pending === null) return undefined;
    if (pending === state) {
      setPending(null);
      return undefined;
    }

    const timer = setTimeout(() => setPending(null), AUTO_START_PENDING_MS);

    return () => clearTimeout(timer);
  }, [pending, state]);

  const press = (): void => {
    const next = autoStartPress(shown);
    const after: AutoStartState = next ? 'on' : 'off';

    setPending(after);
    void set(next).then((taken) => {
      if (!taken) setPending((current) => (current === after ? null : current));
    });
  };
  const title = shown === 'on' ? 'Auto-start is on: new work starts by itself' : shown === 'off' ? 'Auto-start is off: new work waits in Not started' : 'On for some selected projects';

  return (
    <button
      type="button"
      class={`icon auto-start${shown === 'mixed' ? ' mixed' : ''}`}
      // A switch has no mixed state, so the mixed one reads as a checkbox.
      role={shown === 'mixed' ? 'checkbox' : 'switch'}
      aria-checked={shown === 'mixed' ? 'mixed' : shown === 'on'}
      aria-label="Auto-start"
      data-action="list-auto-start"
      title={title}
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
      <button type="button" class="menu-row" role="menuitem" data-action={action} onClick={run}>
        <span class="menu-gutter" aria-hidden="true">
          <span class={`codicon codicon-${icon}`}></span>
        </span>
        <span class="title">{label}</span>
      </button>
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
  poll(): void;
  /** Opens Volant Code in the extension's host; left out where More actions does not offer it. */
  openInExtension?: (() => void) | undefined;
  /** Opens the Environments dialog. */
  environments(): void;
}

/**
 * More actions: Show item numbers, Check sources now and, where offered, Open in the extension. On a phone, and in a header too narrow for
 * them (`folded`), the source icons come first as a check row per source.
 */
function MoreMenu({ header, folded, showItemNumbers, actions }: { header: PageHeader | null; folded: boolean; showItemNumbers: boolean; actions: MoreActions }) {
  const sources = (header?.sources ?? []).flatMap((group) =>
    group.sources.map((one) => (
      <li role="none" class="more-source">
        <SourceRow source={one} turn={actions.turn}>
          <SourceLogo enabled={one.enabled} icon={group.icon} />
          <span class="title">{actions.named(one) === one.name ? sourceName(group, one.name) : `${group.label ?? group.kind}: ${actions.named(one)}`}</span>
        </SourceRow>
      </li>
    )),
  );

  return (
    <ul class={`glass menu more-menu${folded ? ' folded' : ''}`} role="menu" aria-label="More actions">
      {sources.length === 0 ? null : [...sources, <Separator classes="menu-separator more-source" />]}
      <li role="none">
        <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={showItemNumbers} data-action="list-item-numbers" onClick={actions.toggleItemNumbers}>
          <Gutter checked={showItemNumbers} />
          <span class="title">Show item numbers</span>
        </button>
      </li>
      <Separator />
      <MoreRow action="list-poll" icon="refresh" label="Check sources now" run={actions.poll} />
      <MoreRow action="list-environments" icon="server-environment" label="Environments…" run={actions.environments} />
      {actions.openInExtension === undefined ? null : <MoreRow action="list-open-in-extension" icon="link-external" label="Open in the extension" run={actions.openInExtension} />}
    </ul>
  );
}

export interface ListHeaderProps {
  /** The filter row's Projects button. */
  projectsMenu: ProjectsMenuProps;
  /** The servers' latest list headers and lists; the search takes a key of a listed row at once. */
  list: Pick<ListSlice, 'get' | 'notices' | 'checked' | 'autoStart' | 'nameOf'>;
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
  search: ListSearch;
  newSession: NewSession;
  held: HeldSessions;
  restart: RestartHolder;
  /** The commands of a project's managing environment, which its source toggles, auto-start and Check sources now go to. */
  postOf(project: string): Post;
  /** The commands of the environment at an address, which a bell notice's ×, Dismiss all and action go to. */
  postAt(address: string): Post;
  /** Shows the environment at an address in Task Manager, before a notice's Review opens it. */
  showEnvironment(address: string): void;
  /** The page's toast, which shows why the header's action failed. */
  toast: Pick<Toast, 'refuse'>;
  /** Settings, which a notice opens. */
  settings: Pick<Settings, 'open'>;
  /**
   * More actions' Open in the extension: asks the extension to open Volant Code in its host, resolving to why it could not, or null; left out
   * where it is not offered (`Links.hostLaunch`).
   */
  openInExtension?: (() => Promise<string | null>) | undefined;
  /** More actions' Environments…: the environments this page reaches. */
  openEnvironments(): void;
}

/**
 * The header: one title row, the title taking what is left and ending in an ellipsis, then the source icons and the auto-start switch at the
 * left, and the bell, the filter, New session, More actions and the pin at the right; and the filter's row under it while it is open: the box,
 * then the searched range and the Projects button. A row too narrow for the source icons moves them to More actions, as a phone's does (`useHeaderFit`). Each menu is a `Menu`, which
 * holds whether it is open and takes its keys.
 */
export function ListHeader({ projectsMenu, list, connection, now, pinned, togglePin, showItemNumbers, toggleItemNumbers, search, newSession, held, restart, postOf, postAt, showEnvironment, toast, settings, openInExtension, openEnvironments }: ListHeaderProps) {
  const toggleButton = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [sourcesAsked, setSourcesAsked] = useState(false);
  const fit = useHeaderFit(row, () => row.current?.querySelector<HTMLElement>('.more-actions') ?? null);
  const box = useRef<HTMLInputElement>(null);
  /** What takes the focus once the header has drawn the box shown or hidden (`setSearch`). */
  const focusNext = useRef<{ readonly current: HTMLElement | null } | null>(null);
  const { header } = list.get();
  const refused = toast.refuse;
  const openSettings = (page?: string): void => settings.open(page);
  const sources = header?.sources ?? [];
  const searched = search.get();
  const hidden = projectsHidden(projectsMenu);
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
  /** The checked projects, of which only one an environment of an earlier build names, or one of its own (`@`), carries no key to send. */
  const projects = (): string[] => list.checked().filter((key) => !key.startsWith('@'));
  /** The managing environment of the first checked project, which a source of an earlier build's header, naming no project, belongs to. */
  const postFor = (project: string | undefined): Post => postOf(project ?? list.checked()[0] ?? '');
  /** Turns one source to the other of what the list holds for it now, at its project's managing environment; the server's next list shows the change. */
  const turn = (source: HeaderSource): void => {
    const held = list.get().header?.sources.flatMap((group) => group.sources).find((one) => one.name === source.name && one.project === source.project);

    if (held !== undefined) void command(() => call(postFor(held.project), SOURCE_SET, { name: held.name, enabled: !held.enabled }), 'The source was not changed.');
  };
  const named = (source: HeaderSource): string => (source.project === undefined || list.checked().length < 2 ? source.name : `${source.name} (${list.nameOf(source.project)})`);
  /**
   * Sets auto-start of every checked project, each at its managing environment, for every device; the servers' next list headers show the
   * change. Whether every server took it.
   */
  const setAutoStart = async (enabled: boolean): Promise<boolean> => {
    const keys = projects();
    const sent = keys.length === 0 ? [command(() => call(postFor(undefined), AUTO_START_SET, { enabled }), 'Auto-start was not changed.')] : keys.map((key) => command(() => call(postOf(key), AUTO_START_SET, { enabled, project: key }), 'Auto-start was not changed.'));

    return (await Promise.all(sent)).every((taken) => taken);
  };
  /** Check sources now: at each checked project's managing environment once, or at one environment. */
  const poll = (at?: Post): void => {
    const posts = at !== undefined ? [at] : [...new Set(list.checked().map((key) => postOf(key)))];

    for (const one of posts) void command(() => call(one, SOURCES_POLL, {}), 'The sources were not checked.');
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
  const dismiss = (one: BellNotice | null): void => {
    const at = one === null ? [...new Set(list.notices().filter((entry) => entry.notice.dismissible).map((entry) => entry.address))] : [one.address];

    for (const address of at) {
      void command(() => call(postAt(address), NOTICE_DISMISS, one === null ? { all: true } : { id: one.notice.id }), 'The notice was not dismissed.');
    }
  };
  /** A notice's action, on the environment that sent it. */
  const act = (action: NoticeAction, address: string): void => {
    if (action.kind === 'holder-restart') restart.open(address);
    else if (action.kind === 'settings') openSettings(action.page);
    else if (action.kind === 'sources') {
      // More lists the sources as check rows when they are folded; this opens it with them shown at any width.
      row.current?.querySelector<HTMLElement>('.more-actions')?.click();
      setSourcesAsked(true);
    }
    else if (action.kind === 'held') {
      showEnvironment(address);
      held.open();
    } else if (action.kind === 'poll') poll(postAt(address));
  };
  /** Shows or hides the filter's row, whose box takes the focus as it shows; hiding it clears the search, not the projects, and gives the focus back to the filter. */
  const setSearch = (open: boolean): void => {
    search.setOpen(open);
    focusNext.current = open ? box : toggleButton;
  };

  useLayoutEffect(() => {
    const next = focusNext.current;

    focusNext.current = null;
    next?.current?.focus();
  });
  /** Escape in the box closes the search. */
  const keyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && event.target === box.current && !event.defaultPrevented) {
      event.stopPropagation();
      setSearch(false);
    }
  };

  return (
    <>
      {/* The bar alone in its box, so its sticky position has no room to move (shell.css). */}
      <div class="bar-frame">
        <div ref={row} class={`list-header${fit.folded ? ' sources-folded' : ''}${fit.narrowed === null ? '' : ' narrowed'}`}>
          {/* Shown only in the phone's layout (list.css), where the list is its own view and no window title names the app. */}
          <span class="list-title">
            <img class="list-title-icon" src="icons/icon-32.png" srcset="icons/icon-72.png 2x, icons/icon-96.png 3x" alt="" width="28" height="28" />
            <span class="list-title-text">Volant Code</span>
            <ConnectionDot dot={connection.dot()} />
          </span>
          {/* Folded, stand-ins out of sight keep the icons' width measured; their menus close as the buttons go. */}
          {sources.length === 0 ? null : (
            <div class="header-sources" aria-hidden={fit.folded ? 'true' : undefined} inert={fit.folded}>
              {sources.map((group) => (fit.folded ? <SourceStandIn key={group.kind} group={group} /> : <SourceButton key={group.kind} group={group} turn={turn} named={named} />))}
            </div>
          )}
          {/* Ends the header's left part: what follows keeps to the right (list.css). */}
          {header === null ? null : <AutoStartSwitch state={list.autoStart() ?? (header.autoStart ? 'on' : 'off')} set={setAutoStart} />}
          {sources.length === 0 ? null : <span class="header-separator" aria-hidden="true"></span>}
          <NoticeBell notices={list.notices()} now={now} act={act} dismiss={dismiss} />
          {/* Pressed while its row is open or a filter applies, so a filtered list never looks whole; the amber dot as the bell's, while a hidden project has work waiting. */}
          <button
            ref={toggleButton}
            type="button"
            class="icon search-toggle"
            data-action="list-search"
            aria-pressed={searched.open || searched.query !== '' || hidden.hidden}
            aria-expanded={searched.open}
            title={`Filter${hidden.waiting ? '\nA hidden project has work waiting on you' : ''}`}
            aria-label="Filter"
            onClick={() => setSearch(!search.get().open)}
          >
            <span class="codicon codicon-filter" aria-hidden="true"></span>
            {hidden.waiting ? <span class="project-waiting" aria-label="A hidden project has work waiting on you"></span> : null}
          </button>
          <button type="button" class="icon" data-action="list-new-session" title="New session" aria-label="New session" onClick={() => void newSession.open()}>
            <span class="codicon codicon-add" aria-hidden="true"></span>
          </button>
          <Menu
            class="menu-anchor"
            attrs={{ 'data-key': 'more' }}
            button={(open, toggle) => (
              <button type="button" class="icon more-actions" data-action="list-more" aria-haspopup="menu" aria-expanded={open} title="More actions" aria-label="More actions"
                onClick={(event) => {
                  setSourcesAsked(false);
                  toggle(event);
                }}
              >
                <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
              </button>
            )}
          >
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
                  actions={{
                    turn,
                    named,
                    toggleItemNumbers,
                    poll: then(poll),
                    environments: then(openEnvironments),
                    ...(openInExtension === undefined ? {} : { openInExtension: then(() => launchHost(openInExtension)) }),
                  }}
                />
              );
            }}
          </Menu>
          {/* Outside the phone's layout (list.css), as VS Code's pin: pinned, the list is a column; unpinned, a drawer. Left out where it changes nothing (pageTree.tsx). */}
          {pinned === undefined ? null : (
            <button type="button" class="icon list-pin" data-action="list-pin" title={pinned ? 'Unpin list' : 'Pin list'} aria-label={pinned ? 'Unpin list' : 'Pin list'} aria-controls="list" onClick={togglePin}>
              <span class={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
            </button>
          )}
        </div>
      </div>
      {/* The filter's row under the title row while it is open: the box, then the searched range and the Projects button. */}
      {searched.open ? (
        <div class="search-row" onKeyDown={keyDown}>
          <div class="search-field">
            <input
              ref={box}
              type="search"
              class="search-box"
              placeholder="Search"
              aria-label="Search"
              title="Search title, key, PR, playbook, branch"
              value={searched.query}
              autocomplete="off"
              spellcheck={false}
              onInput={(event) => search.type(event.currentTarget.value)}
            />
            <button
              type="button"
              class="icon"
              data-action="list-search-clear"
              title="Clear search"
              aria-label="Clear search"
              onClick={() => {
                search.clear();
                box.current?.focus();
              }}
            >
              <span class="codicon codicon-close" aria-hidden="true"></span>
            </button>
          </div>
          <Menu
            class="menu-anchor"
            button={(open, toggle) => (
              <button type="button" class="quiet-chip" data-action="list-range" aria-haspopup="menu" aria-expanded={open} title="Choose how far back to search" aria-label={`Search range: ${RANGES[searched.range]}`} onClick={toggle}>
                <span>{RANGES[searched.range]}</span>
                <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>
              </button>
            )}
          >
            {(close) => (
              <ul class="glass menu range-menu" role="menu" aria-label="Search range">
                {RANGES.map((label, index) => (
                  <li role="none">
                    <button
                      type="button"
                      class="menu-row"
                      role="menuitemradio"
                      aria-checked={index === searched.range}
                      data-action="list-range-pick"
                      data-range={String(index)}
                      onClick={() => {
                        close(true);
                        search.setRange(index);
                      }}
                    >
                      <Gutter checked={index === searched.range} />
                      <span class="title">{label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Menu>
          <ProjectsMenu {...projectsMenu} />
        </div>
      ) : null}
    </>
  );
}
