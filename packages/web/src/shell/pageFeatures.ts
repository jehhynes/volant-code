// The page's slices and features, built in the order their subscriptions need, each given the others'
// selectors and commands it uses, with the page's tab kinds registered in strip order and each work item's tabs put back as it opens.
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { PAGE_PROJECTS, SELECT } from '@volant/shared/routes/selectionRoutes';
import { h } from 'preact';
import { itemKey, ownEnvironment } from '../connection/environment.js';
import { pageEnvironments } from '../connection/environments.js';
import { shownClient } from '../connection/shownClient.js';
import { dialogEnvironment, EnvironmentPicker } from '../connection/dialogEnvironment.js';
import { environmentName } from '../connection/environment.js';
import { ENVIRONMENT_ICON } from '@volant/shared/routes/pageRoutes';
import { projectJoins, projectRunners } from '../settings/pages/projects.js';
import type { Environment } from '../connection/environment.js';
import { keptEnvironments } from '../connection/deviceEnvironments.js';
import { environmentsDialog } from '../list/environmentsDialog.js';
import { browserCamera } from '../list/qrScan.js';
import { upload } from '../connection/call.js';
import { failureText, READ_MS, timedFetch } from '../connection/request.js';
import { consoleFeature } from '../console/consoleFeature.js';
import type { ConsoleModule } from '../console/consoleFeature.js';
import { heldSessions } from '../console/heldSessions.js';
import { cardLinks } from '../conversation/cardLinks.js';
import { composerFeature } from '../conversation/composerFeature.js';
import { placeOf } from '../conversation/placeChip.js';
import { conversationPane } from '../conversation/conversationPane.js';
import { conversationKind as newConversationKind } from '../conversation/conversationTab.js';
import { cardDictation } from '../conversation/cardDictation.js';
import { pageVoice } from '../conversation/pageVoice.js';
import { pageErrors } from './pageErrors.js';
import { earlierItems } from '../conversation/earlierItems.js';
import { toolCalls } from '../conversation/toolCalls.js';
import { holdToTalk, PORTRAIT_QUERY, TOUCH_QUERY } from '../conversation/holdToTalk.js';
import { cardsSending, interactions } from '../conversation/interactions.js';
import { replyFades } from '../conversation/replyFades.js';
import { sessionStop } from '../conversation/sessionStop.js';
import { seenMarks } from '../conversation/seenMarks.js';
import { sessionSlice } from '../conversation/sessionSlice.js';
import { timelineView } from '../conversation/timelineView.js';
import { subagents } from '../conversation/subagents.js';
import type { DiffModule } from '../diff/types.js';
import { documents as documentsFeature } from '../documents/documents.js';
import { pageFileIcons } from '../files/fileIcons.js';
import { registerWorkIconLoader } from '../list/workIcon.js';
import { watchPictures } from '../files/localLinks.js';
import { lightbox } from '../conversation/lightbox.js';
import { repositoryFeature } from '../files/repositoryFeature.js';
import { historyFeature } from '../history/historyFeature.js';
import { headerDialog } from '../list/headerDialog.js';
import { restartHolder } from '../list/holderRestart.js';
import { updateDialog } from '../list/updateDialog.js';
import { pluginBuildDialog } from '../setup/pluginBuildDialog.js';
import { setupDialog } from '../setup/setupDialog.js';
import { listFeature } from '../list/listFeature.js';
import type { List } from '../list/listFeature.js';
import { remoteStarts } from '../list/remoteStarts.js';
import { UPLOAD_MS } from '@volant/shared/routes/route';
import { START_TICKET } from '@volant/shared/routes/startTicketRoutes';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import { listSlice } from '../list/listSlice.js';
import { poolOwner } from '../conversation/drafts.js';
import { rowKey } from '../list/listState.js';
import { newSession, newSessionCover } from '../list/newSession.js';
import { rowControl as rowControlSlice } from '../list/rowControl.js';
import { listSearch } from '../list/search.js';
import { diagrams as mermaidDiagrams } from '../markdown/diagrams.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import { fontReloader } from '../pwa/fonts.js';
import { installInvite } from '../pwa/installInvite.js';
import type { InviteBrowser } from '../pwa/installInvite.js';
import { pluginApps } from '../plugins/pluginApps.js';
import { pluginTabs, tabItemOf } from '../plugins/pluginTabs.js';
import { pluginPages } from '../plugins/pluginPages.js';
import { settings } from '../settings/settings.js';
import { webSettings } from '../settings/webSettings.js';
import { backgroundAddress, backgroundValues } from '../settings/pages/background.js';
import { BACKGROUND_REMOVE, BACKGROUND_UPLOAD } from '@volant/shared/routes/backgroundRoutes';
import { THEME_COPY } from '@volant/shared/routes/themeRoutes';
import { pageBackground } from './pageBackground.js';
import { applyScheme, isSchemeChoice, lightScheme, SCHEME_KEY } from './scheme.js';
import { applyAppearance } from './appearance.js';
import { resolveLanguage } from '@volant/shared/language/language';
import { pageLanguage, t } from '../language/pageTexts.js';
import { soon } from './soon.js';
import { getAt, isObject } from '../settings/fields.js';
import type { Json } from '@volant/shared/routes/settingsRoutes';
import { linksFeature } from '../tabs/linksFeature.js';
import { closeTabShortcut } from '../tabs/closeTabShortcut.js';
import { tabPlaces } from '../tabs/tabPlaces.js';
import type { TabWindow } from '../tabs/tabPlaces.js';
import { emptyKind } from '../tabs/emptyTab.js';
import { tabCommands } from '../tabs/tabCommands.js';
import { fitting, opened as openedSlice } from '../tabs/tabs.js';
import type { TabKind } from '../tabs/tabs.js';
import { tabSets } from '../tabs/tabSets.js';
import { device, tabStorage } from './deviceStorage.js';
import type { FocusSlot } from './focusSlot.js';
import { pageLayers } from './layers.js';
import { isPhone } from './layout.js';
import { pageMoments } from './moments.js';
import type { Opening } from './opening.js';
import { pageLayout } from './pageLayout.js';
import { CONVERSATION_ENTRY, conversationEntry, itemPlace, LIST_HASH, routeHash, routing as routingSlice, scrollScope } from './route.js';
import type { Route } from './route.js';
import { inTabWindow, openWindow, tabWindowUrl } from './tabWindow.js';
import { sashes } from './sashes.js';
import { selectCommands } from './selectCommands.js';
import { selection as selectionSlice } from './selection.js';
import type { Answered, Target } from './selection.js';
import type { Frame } from './shell.js';
import type { Store } from './store.js';
import { worktreeBrowser } from '../worktrees/worktreeBrowser.js';
import { EVENTS } from './streamEvents.js';
import { pageNotices } from '../list/pageNotices.js';
import { toast } from './toast.js';
import { holdViewport } from './viewportHold.js';
import { showMessages } from './showMessage.js';
import { tips } from './tip.js';
import { workItemTabs } from './workItemTabs.js';

/** How often an open file tab in view is read again; an unchanged file answers 304. */
export const FILE_POLL_MS = 2_000;

export interface PageDeps {
  fetch: typeof fetch;
  /** The link kinds that name the link tabs, which the page's entry file lists. */
  linkKinds: LinkKinds;
  EventSource: new (url: string, init?: EventSourceInit) => EventSource;
  now(): number;
  /** Loads Mermaid's script on first use; resolves false when the server has none. */
  loadMermaid?(): Promise<boolean>;
  /** Loads the console's script and styles on first use; resolves null when they cannot load. */
  loadConsole?(): Promise<ConsoleModule | null>;
  /** Imports a plugin's page module; the browser's `import()` when left out. */
  importPlugin?(url: string): Promise<{ default?: unknown }>;
  /** Loads the diff viewer's modules on first use; resolves null when they cannot load. */
  loadDiff?(): Promise<DiffModule | null>;
  /** How often an open file tab in view is read again; `FILE_POLL_MS` when left out. */
  filePollMs?: number;
  /** How many artifacts, those with the latest activity, are never archived; `ARCHIVE_KEEP` when left out. */
  artifactsKept?: number;
  /** The build of the server that served the page, from its `volant-build` meta tag, and how to reload, for a server that restarts. */
  build?: string | null;
  reload?(): void;
  /** Opens a link in a new browser tab; `window.open` without an opener or referrer when left out. */
  openUrl?(url: string): void;
  /** Opens an address in a window of its own (tabWindow.ts `openWindow`) when left out. */
  openWindow?(url: string): TabWindow | null;
  /** Whether the page is this computer's, which may pair devices; read from the address's host name when left out. */
  local?: boolean;
  /** Whether the page runs as the installed app, whose links the server opens in the default browser; read from `display-mode` when left out. */
  standalone?(): boolean;
  /**
   * Sends a message to the Chrome extension with that ID (`chrome.runtime.sendMessage`, which `externally_connectable` allows); resolves its
   * answer, or null when the browser has no such extension. Read from `chrome.runtime` when left out.
   */
  toExtension?(extensionId: string, message: Record<string, unknown>): Promise<unknown>;
  /** Whether this browser can install the Volant Code extension (`canInstallExtension`); read from `navigator` when left out. */
  extensionInstallable?(): boolean;
  /** Runs the page tree's draw before the next repaint (frame.ts `nextFrame`) when left out. */
  frame?(run: () => void): void;
}

/** What the page's features hand to the parts built after them. */
export interface FeatureHooks {
  /** After a select's answer has changed the selection (selectAnswers.ts). */
  answered(asked: Target, outcome: Answered, error: string): void;
  /** Each event of an environment's stream (streamEvents.ts); false for one in another form. */
  event(environment: Environment, type: string, raw: string): boolean;
}

/** The page's own parts the features are built on. */
export interface FeatureBase {
  readonly store: Store;
  /** The worktree browser's Changes and Files tabs' store, apart from the page's, so a work item's tabs keep their state. */
  readonly browseStore: Store;
  /** Names the element a command focuses once the page has drawn its change; the page's tree alone focuses it. */
  readonly focus: Pick<FocusSlot, 'after'>;
  /** The page's listeners on its root, the document and the window end with it. */
  readonly signal: AbortSignal;
}

/** The frame's hosts the features draw into and listen on: all but the list header's, the icon strip's, the note's and the connection's, which the page's tree and the connection's draw fill. */
export type FeatureHosts = Pick<Frame, 'side' | 'list' | 'installInvite' | 'sideSash' | 'drawerSash' | 'backdrop' | 'main' | 'head' | 'panel' | 'composer' | 'chatSash' | 'detailHead' | 'detailBody' | 'listDialog' | 'dialog' | 'sheetDialog' | 'lightbox' | 'toast' | 'tip' | 'rowCard' | 'settings' | 'pageBackground'>;

/** Builds the page's features into `shell`'s hosts. */
export function pageFeatures(root: HTMLElement, shell: FeatureHosts, deps: PageDeps, { store, browseStore, focus, signal }: FeatureBase, hooks: FeatureHooks) {
  // Every request ends within its time (request.ts): the page's controllers read through `readFetch`, and a declared route within its own.
  const timers = { fetch: deps.fetch, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };
  const readFetch = timedFetch(timers, READ_MS);
  const { list, head, panel, composer: composerHost, dialog: dialogHost, sheetDialog: sheetHost, detailHead, detailBody } = shell;
  // The list header's dialogs (listHeader.tsx), at the page's root like the others, so no column's stacking or display hides them.
  const listDialog = shell.listDialog;
  // The page's layout (pageLayout.ts): the columns, the list's pin, the list chosen over the work item and the column maximized; it reads the
  // selection, built below, for whether a work item is asked for. The sashes set the widths it is fitted to (sashes.ts).
  // The list header's New session draft shown in the conversation's place (newSession.ts), which the layout opens as a work item on a phone.
  const cover = newSessionCover(store);
  const shownLayout = pageLayout(store, root, { wanted: () => selection.wanted() }, isPhone, () => cover.shown());
  const toastBox = toast(shell.toast);

  sashes(root, shell, shownLayout, signal);

  /** Whether History and Artifacts are a column of their own beside the conversation. */
  const wide = (): boolean => shownLayout.wide();
  // The installed page, as Chrome opens it from its own window: on this computer it opens a row's web link in the default browser.
  const standalone = (): boolean => deps.standalone?.() ?? (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
  /** Opens a link in a new browser tab, through `deps.openUrl` when given. */
  const openNewTab = (url: string): void => (deps.openUrl ?? ((one: string) => void window.open(one, '_blank', 'noopener,noreferrer')))(url);
  /** Opens an address in a window of its own, through `deps.openWindow` when given. */
  const openOwnWindow = (url: string): TabWindow | null => (deps.openWindow ?? openWindow)(url);
  /** Opens a tab of the shown work item in a tab window. */
  /** The shown work item's place (`itemPlace`), null with none, by which its tabs' places are kept. */
  const shownPlace = (): string | null => (session.scope()?.workItemId == null ? null : itemPlace(environments.routeId(selection.wantedEnvironment()), session.scope()!.workItemId!));
  const hashOf = (tab: Pick<Route, 't' | 'with'>): string => routeHash({ w: selection.wanted(), e: environments.routeId(selection.wantedEnvironment()), ...tab });
  const openTabWindow = (tab: Pick<Route, 't' | 'with'>): TabWindow | null => openOwnWindow(tabWindowUrl(hashOf(tab), session.scope()?.earlier === true ? session.scope()!.sessionId : null));
  // What a link in Markdown output opens (markdownLinks.tsx), wherever the page draws Markdown.
  const markdownLinks: MarkdownLinks = {
    openFile: (target) => documents.openFileLink(target),
    openWorktreeFile: (path, line) => repository.openDiskFile(path, line),
    openArtifact: (path) => documents.openArtifact(path),
    openWebLink: (url, name) => links.openTextLink(url, name),
    openPicture: (thumbnail) => pictures.open(thumbnail),
  };
  // The page's moments (moments.ts), which the features subscribe to.
  const moments = pageMoments();
  // An open file tab, and the Files tab's file on disk, are read again this often while in view, so a file the session changes shows its new version.
  const filePollMs = deps.filePollMs ?? FILE_POLL_MS;
  // File type icons, whose mapping loads the first time a list draws one.
  const dropFileIcons = pageFileIcons(store, (...args) => readFetch(...args));
  const dropWorkIcons = registerWorkIconLoader((...args) => readFetch(...args));

  // Mermaid's diagrams in Markdown output (diagrams.ts), none without Mermaid.
  const diagrams = deps.loadMermaid === undefined ? null : mermaidDiagrams(deps.loadMermaid, root, signal);
  // An icon font that failed while the server was out of reach loads again each time the page is live again (fonts.ts).
  const reloadFailedFonts = fontReloader(document);
  let wasLive = false;
  // The page's environments (environments.ts): the one that served the page and those this device added (deviceEnvironments.ts). Each
  // connection owns its stream, says whether the environment is live, offline, signed out or incompatible, and holds its page key; its
  // commands carry that key and an `opId` (pageCommands.ts).
  const environments = pageEnvironments(store, [ownEnvironment(location, deps.local), ...keptEnvironments(device)], {
    EventSource: deps.EventSource,
    requests: timers,
    events: EVENTS,
    // Each environment's events reach the page with their environment (streamEvents.ts).
    event: (environment, type, raw) => hooks.event(environment, type, raw),
    fetch: (url, init) => deps.fetch(url, init),
    now: () => deps.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    build: deps.build ?? null,
    reload: () => (deps.reload ?? (() => location.reload()))(),
    signal,
  });
  // The shown environment's client (shownClient.ts): the one that holds the work item the page opens, else the page's own. Everything about
  // the work item goes through it; the list, alerts and the page's own Settings reach each environment themselves.
  const shown = shownClient(environments, () => selection.wantedEnvironment(), (listener) => {
    // Only a change of the shown environment changes the client.
    let before: string | null = null;

    return selection.subscribe(() => {
      if (selection.wantedEnvironment() !== before) {
        before = selection.wantedEnvironment();
        listener();
      }
    });
  });
  const { link, post, callRoute, callRetrying, newOp } = shown;
  const own = environments.own;

  signal.addEventListener(
    'abort',
    own.link.subscribe(() => {
      if (own.link.state() === 'live' && !wasLive) {
        reloadFailedFonts();
      }

      wasLive = own.link.state() === 'live';
    }),
  );
  // What the page shows of the work item it selected (sessionSlice.ts), the list (listSlice.ts) and the web settings (webSettings.ts), from its stream.
  const session = sessionSlice(store);
  // Each Start sent to another environment while its answer is out (remoteStarts.ts).
  const starts = remoteStarts(store, {
    send: (id, input) => environments.byId(id)?.callRoute(input.files === undefined ? START_TICKET : { ...START_TICKET, timeoutMs: UPLOAD_MS }, input) ?? null,
    toast: { show: (text, tone) => toastBox.show(text, tone) },
    open: (workItemId, id) => {
      const reached = environments.byId(id);

      if (reached !== null) void selecting.select(workItemId, null, false, reached.environment.own ? null : reached.environment.address);
    },
  });
  const listed = listSlice(store, environments, session, () => selection.wantedEnvironment(), device, () => deps.now(), starts);
  // Each environment that lists its projects, which only one that takes `page-projects` does, shows the page's: sent once for each page key and
  // project, and again after a refusal or a lost answer.
  const bound = new Map<string, string>();
  /**
   * Each environment's latest `page-projects`, which a select there waits for, so it is checked against the project the page shows: why it
   * was refused, or null once taken.
   */
  const binding = new Map<string, Promise<string | null>>();
  const bindProjects = (): void => {
    for (const client of environments.all()) {
      const projects = listed.binding(client.environment.address);
      const key = client.link.key()?.value ?? null;
      const address = client.environment.address;

      // An environment that shows the page's project needs no bind, so no earlier refusal holds its selects back.
      if (projects === null || key === null) {
        if (projects === null) binding.delete(client.environment.address);
        continue;
      }

      const sent = `${key}\n${projects.join('\n')}`;

      if (bound.get(address) !== sent) {
        bound.set(address, sent);

        const send = async (): Promise<string | null> => {
          const answer = await client.callRoute(PAGE_PROJECTS, { projects });

          if ('value' in answer) return null;
          if (bound.get(address) === sent) bound.delete(address);
          return String(answer.failed.body['error'] ?? failureText('bad'));
        };

        // One at a time, as the environment keeps the one that arrives last.
        binding.set(address, binding.get(address)?.then(send) ?? send());
      }
    }
  };

  /** Binds the checked projects where not yet taken, sending again after a refusal; why the environment at `address` refused them, else null. */
  const boundAt = async (address: string): Promise<string | null> => {
    bindProjects();
    return (await binding.get(address)) ?? null;
  };

  signal.addEventListener('abort', listed.subscribe(bindProjects));
  signal.addEventListener('abort', environments.subscribe(bindProjects));
  const settingsShown = webSettings(store);
  // What the operator sees, for unread items (seenMarks.ts): the page's focus and the unread items in view.
  const seen = seenMarks(session, link, { post, panes: () => (inTabWindow() ? [detailBody] : [panel, ...(wide() ? [detailBody] : [])]), now: () => deps.now(), signal });
  // The work item whose tabs were last chosen on its opening (tabs.ts), which its `hello` brings.
  const opened = openedSlice(store);
  // The route whose tab shows once its work item has come (route.ts, `applyRoute`).
  const routing = routingSlice(store);
  // A row menu's control waiting for its work item to show (rowControl.ts, `forRow`).
  const rowControl = rowControlSlice(store);
  // The shown strip's room for its tabs (tabs.ts), which the strips follow.
  const tabFit = fitting(store);
  // Which of the list header's dialogs shows (headerDialog.ts).
  const headerDialogs = headerDialog(store);
  const update = updateDialog(store, (address) => (address === null ? null : environments.of(address))?.post ?? own.post, headerDialogs);
  /** What the server shows the page: its scope's work item and the earlier session shown, null for the current one. */
  const shownTarget = (): Target | null => {
    const scope = session.scope();

    return scope?.workItemId == null ? null : { workItemId: scope.workItemId, sessionId: scope.earlier === true ? scope.sessionId : null, environment: selection.wantedEnvironment() };
  };
  // Opening a work item (selection.ts): one select at a time, the latest choice wins whatever order the answers and scope events come in.
  const selection = selectionSlice(store, {
    key: link.key,
    shown: shownTarget,
    kept: () => link.state() === 'live' && session.scope() != null && session.scope()!.key !== link.key()?.value,
    saving: () => asked.leave(),
    send: async (target) => {
      // The select goes to the environment that holds the work item, which shows it on this page's stream there.
      const client = target.environment == null ? own : environments.of(target.environment);

      // An environment the page no longer reaches opens nothing, never the same ID on another.
      if (client === null) {
        return { status: 0, error: t('app.environment.gone.error') };
      }

      // A new stream's key is bound first, so the select is checked against the project the page shows, not the first project; a refused
      // bind opens nothing, which a select under the first project could.
      const unbound = await boundAt(client.environment.address);

      if (unbound !== null) {
        return { status: 0, error: unbound };
      }

      // An environment of an earlier build runs one project and takes no bind: another project's work item is refused here.
      const shows = listed.catalogOf(client.environment.address) === null ? listed.projectOf(client.environment.address) : null;

      if (shows !== null && !listed.checked().includes(shows.key)) {
        return { status: 403, error: t('access.otherProject.error') };
      }

      const answer = await client.callRoute(SELECT, { workItemId: target.workItemId, ...(target.sessionId === null ? {} : { sessionId: target.sessionId }) });

      // A 200 answer the declaration does not read is no answer (status 0), so it is not taken.
      return 'value' in answer ? { status: 200, error: '' } : { status: answer.failed.status === 200 ? 0 : answer.failed.status, error: String(answer.failed.body['error'] ?? failureText('bad')) };
    },
    answered: (target, outcome, error) => hooks.answered(target, outcome, error),
  });
  // Leaving one environment's work item for another's, the page shows nothing of the one it left until the other's `scope` and `hello` come.
  let shownEnvironment: string | null = null;

  signal.addEventListener(
    'abort',
    selection.subscribe(() => {
      if (selection.wantedEnvironment() !== shownEnvironment) {
        shownEnvironment = selection.wantedEnvironment();
        session.clear();
        links.environmentChanged();
      }
    }),
  );

  // Which of the work item's tabs are closed or in a window (tabPlaces.ts).
  const places = tabPlaces({ store, storage: device, item: shownPlace, session: () => session.scope()?.sessionId ?? '', signal });
  // Which tab each pane shows, and choosing, showing, closing and keeping a tab (tabCommands.ts); the tab kinds below register into it.
  const tabs = tabCommands(
    { store, callRoute, head, detailHead, focusAfterDraw: focus.after, places, openTabWindow, hashOf },
    { layout: shownLayout, session, selection, parts: () => ({ links }) },
  );
  // Opening a work item or a session of it (selectCommands.ts), for the parts built below that open one.
  const selecting = selectCommands(
    { history, toast: toastBox, routeId: (address) => environments.routeId(address) },
    { selection, session, rowControl, tabs, layout: shownLayout, cover, parts: () => ({ list: listView, links, composer, interactions: asked, cardMic, cards, workTabs, held, subagents: subagentView }) },
  );
  /**
   * The page's kinds of tab (tabs.ts), each in its feature's folder, in strip order: each gives its tabs and draws its pane, opens the tab an
   * address names and gives its part of the address, and shows and closes its tabs with close marks; given what each reads from the page.
   */
  const conversationKind: TabKind = newConversationKind(tabs, (props) => h(conversation.Pane, props));
  // Show earlier messages (earlierItems.ts), a chapter's tool calls (toolCalls.ts), the conversation's card links (cardLinks.ts) and the
  // composer (composerFeature.tsx): the shown work item's draft, its files, dictation and Send; it follows the session shown and the connection
  // itself and ends with the page. Before the Changes and Files tabs, whose Quote fills it.
  const earlier = earlierItems(callRoute, link, session);
  const calls = toolCalls(callRoute, link, session);
  const cards = cardLinks(store, panel, session, link, tabs, earlier);
  // The plugins' page modules (pluginPages.tsx), from the page's own environment.
  const plugins = pluginPages(store, {
    environments,
    choices: () => dialogs.choices(),
    // Sessions on that environment alone, once Settings let Server show; Server log shows it too.
    openServer: (address) =>
      listView.views.show('task-manager', undefined, () => {
        dialogs.choose(address);
        held.open('sessions', address);
      }),
    openWorkItem: (address, workItemId) => listView.views.show(null, () => void selecting.select(workItemId, null, false, environments.of(address)?.environment.own === false ? address : null)),
    projects: () => listed.checked(),
    phone: () => isPhone(),
    ...(deps.importPlugin === undefined ? {} : { importModule: deps.importPlugin }),
  });
  // The page's three mics (pageVoice.ts), which dictate with the plugin chosen in the page's own environment.
  const voice = pageVoice(
    {
      provider: () => {
        const id = settingsShown.dictation();

        return id === null ? null : plugins.dictation(id);
      },
      subscribe: (listener) => {
        const ends = [settingsShown.subscribe(listener), plugins.subscribe(listener)];

        return () => ends.forEach((end) => end());
      },
    },
    signal,
  );
  // The page's log lines go to its own environment, whichever is shown.
  pageErrors({ connection: own.link, now: () => deps.now(), callRoute: own.callRoute, installed: standalone, browser: navigator, window }, signal);
  // The shown work item's subagents (subagents.ts): the session dropdown's lists, and the subagent shown read-only in its session's place.
  const subagentView = subagents(
    { store, server: { callRoute }, signal, now: () => deps.now(), openSession: (workItemId, sessionId, chosen) => void selecting.openSession(workItemId, sessionId, chosen), mayLeave: (go) => composer.mayLeave(go),
      leave: () => {
        cover.end();
        composer.leave();
      },
      selection,
      document,
    },
    session,
    link,
  );
  /** Whether a subagent shows in its session's place, which takes no message. */
  const subagentShown = (): boolean => subagentView.shown() !== null;
  const composer = composerFeature(
    { store, host: composerHost, server: { requests: timers, callRoute, callRetrying, newOp }, signal, voice },
    {
      session,
      connection: link,
      selection,
      layout: shownLayout,
      tabs,
      cards,
      parts: () => ({ links }),
      place: () => {
        const row = listed.row();

        return placeOf({ machine: { name: environmentName(shown.environment), icon: link.icon() }, environments: listed.projectEnvironments().length, row, look: listed.lookOf, repos: row === null ? [] : listed.reposOf(row), scope: session.scope(), session: session.session() });
      },
      keyOf: shown.keyOf,
      harnesses: () => listed.shownHeader()?.harnesses ?? [],
      cover,
      viewOnly: { shown: subagentShown, subscribe: (listener) => subagentView.subscribe(() => listener()) },
      starting: {
        row: () => listed.row(),
        subscribe: listed.subscribe,
        starts,
        environment: () => link.id() ?? link.environment.address,
        harnessListAt: (id) => environments.byId(id)?.callRoute(HARNESS_LIST, {}) ?? null,
        // A pool ticket's start draft: its row and the environment that lists it.
        rowByKey: (key) => listed.rowByKey(key),
        clientOf: (address) => (address === null ? own : environments.of(address)),
      },
    },
  );
  // The plugins' apps the reached environments list, and the one shown (pluginApps.tsx).
  const apps = pluginApps(store, environments);
  /** Whether a main view (mainView.ts) takes the work item's place, on every layout. */
  const away = (): boolean => settingsPane.isOpen() || held.isOpen() || worktreeView.isOpen() || apps.shown() !== null;
  // The Changes and Files tabs (repositoryFeature.tsx).
  const repository = repositoryFeature(
    {
      store, moments, requests: timers, post, newOp, openTabWindow, loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null), signal, pollMs: filePollMs,
      machine: () => (listed.projectEnvironments().length < 2 ? null : { name: environmentName(shown.environment), icon: link.icon() }),
    },
    { connection: link, session, tabs, composer, away, parts: () => ({ documents }) },
  );
  // The page's layers (layers.ts): the open dialogs, the page under the top one inert, the focus kept in it and given back to its opener, and
  // the floating layers the website frame lies under.
  const layers = pageLayers({ root, toast: shell.toast, settings: shell.settings, listDialog: shell.listDialog, side: shell.side }, { parts: () => ({ list: listView }) });
  // The picture viewer over the page (lightbox.tsx), whose Open in tab opens a reply's picture's file as the reply's link to it does.
  const pictures = lightbox({ host: shell.lightbox, layers, openFile: (target) => documents.openFileLink(target), phone: () => isPhone(), signal });
  // A file's picture, in a file tab, an artifact's tab or the Changes and Files tabs (`view-picture`, fileRenderers.tsx), opens alone in the
  // viewer on a press, or on Enter or Space while it has the focus.
  const viewPicture = (target: EventTarget | null): boolean => {
    const picture = target instanceof HTMLImageElement && target.matches('img[data-action="view-picture"]') ? target : null;

    if (picture !== null) pictures.openOne(picture);
    return picture !== null;
  };
  root.addEventListener('click', (event) => void viewPicture(event.target), { signal });
  root.addEventListener(
    'keydown',
    (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && !event.ctrlKey && !event.metaKey && !event.altKey && viewPicture(event.target)) event.preventDefault();
    },
    { signal },
  );
  // The ticket's History (historyFeature.ts), before the page's `opened` listener below, so each work item opens with it closed.
  const historyTab = historyFeature(
    { store, post, signal, now: () => deps.now(), sheetHost },
    { list: listed, session, connection: link, opened, tabs, selecting, parts: () => ({ links, documents, list: listView }) },
  );

  const historyKind: TabKind = historyTab.kind;
  // The link tabs (linksFeature.ts): the work item's and a pool ticket's, the extension's bridge, and the website frame under the page's layers.
  const links = linksFeature(
    {
      store,
      linkKinds: deps.linkKinds,
      layers,
      signal,
      ...(deps.toExtension === undefined ? {} : { toExtension: deps.toExtension }),
      ...(deps.extensionInstallable === undefined ? {} : { installable: deps.extensionInstallable }),
      openNewTab: (url) => openNewTab(url),
      now: () => deps.now(),
      phone: () => isPhone(),
      panes: [detailBody, panel],
      moments,
    },
    { settings: settingsShown, connection: link, list: listed, session, selection, selecting, tabs, seen, openExtension: () => settingsPane.open('browser'), layout: shownLayout, cover, history: historyTab, rows: () => listView },
  );
  const linksKind = links.kind;
  // The session's Console (consoleFeature.ts), which ends with the page.
  const consoles = consoleFeature(
    {
      post,
      newOp,
      EventSource: deps.EventSource,
      load: () => deps.loadConsole?.() ?? Promise.resolve(null),
      signal,
    },
    store,
    link,
    session,
    tabs,
    links.pool,
    // History, while open, in place of a Console gone.
    historyKind,
  );
  const consoleKind: TabKind = consoles.kind;
  // Stop session for an earlier session still running (sessionStop.ts).
  const stopping = sessionStop({ callRoute, session, newOp, toast: toastBox });

  // The list's header: the source icons, search and More Actions.
  watchPictures(root, signal);
  // Settings in the app's panes (confirmation modals in `#settings`); it reads settings.json again when the page comes back.
  const settingsHost = shell.settings;
  const settingsPane = settings(
    settingsHost,
    {
      // Settings edit the page's own environment, whichever work item is open.
      post: own.post,
      pluginFailures: () => plugins.failures(),
      machine: {
        get: () => ({ name: environmentName(own.environment), icon: own.link.icon() }),
        // An older server's `hello` names no build: its hash then, which a server updated since the page loaded reports in its ping.
        build: () => own.link.build() ?? own.link.view().update ?? deps.build ?? null,
        setIcon: async (icon) => {
          const answer = await own.callRoute(ENVIRONMENT_ICON, { icon });

          if ('failed' in answer) return String(answer.failed.body['error'] ?? t('app.environment.iconNotSaved.error'));
          own.link.iconChosen(icon);
          return null;
        },
      },
      update: (version, done) => update.open(null, version, done),
      connectProcess: () => setup.open(),
      buildPlugin: () => pluginBuild.open(),
      peer: (address) => environments.of(address)?.post ?? null,
      runners: (project) => projectRunners(environments, (address) => listed.catalogOf(address), project),
      catalog: () => projectJoins(environments, (address) => listed.headerOf(address), (address) => listed.catalogOf(address)),
      shownProjects: () => listed.checked(),
      listedProject: (key) => listed.lookOf(key),
      // Settings edit the page's own environment, which its title names while the page reaches two or more.
      environmentLabel: () => (environments.all().length >= 2 ? environmentName(own.environment) : null),
      root,
      local: own.link.local,
      focusAfterDraw: focus.after,
      opened: () => {
        listView.drawer.close();
        held.close();
      },
      background: {
        image: (scheme) => settingsShown.background()?.[scheme].image ?? null,
        set: async (scheme, file) => {
          const key = own.link.key();

          if (key === null) {
            return t('app.background.notConnected.error');
          }

          try {
            const answer = await upload(timers, BACKGROUND_UPLOAD, key, { scheme, name: file.name }, file, signal);

            return 'value' in answer ? null : String(answer.failed.body['error'] ?? t('app.background.notSetStatus.error', { file: file.name, status: String(answer.failed.status) }));
          } catch (failure) {
            return t('app.background.notSetNoAnswer.error', { file: file.name, reason: String(failure) });
          }
        },
        remove: async (scheme) => {
          const answer = await own.callRoute(BACKGROUND_REMOVE, { scheme });

          return 'value' in answer ? null : String(answer.failed.body['error'] ?? t('app.background.notRemoved.error'));
        },
      },
      copyTheme: async (id) => {
        const answer = await own.callRoute(THEME_COPY, { id });

        return 'value' in answer ? null : String(answer.failed.body['error'] ?? t('app.theme.notCopied.error', { theme: id }));
      },
      closed: () => {
        focus.after(() => {
          if (!isPhone()) {
            return root.querySelector<HTMLElement>('[data-action="icon-strip-settings"]') ?? root.querySelector<HTMLElement>('.more-actions');
          }

          return root.querySelector<HTMLElement>('[data-action="bottom-bar-settings"]') ?? root.querySelector<HTMLElement>('.more-actions');
        });
      },
      signal,
    },
    layers,
    store,
  );
  signal.addEventListener('abort', listed.subscribe(() => settingsPane.listed()));

  // The color scheme the page shows (scheme.ts): the saved one, which this device keeps for boot.js, or while Settings is open a draft that
  // changes the file's, before it is saved. Until the server names one, the page keeps the scheme boot.js set.
  let keptScheme: string | null = null;
  const showScheme = (): void => {
    const saved = settingsShown.scheme();
    const editor = settingsPane.isOpen() ? settingsPane.state() : null;
    // An unset key is the default, System.
    const schemeIn = (value: Json | undefined): Json | undefined => (isObject(value) ? (getAt(value, 'web.appearance.scheme') ?? 'system') : undefined);
    const drafted = editor?.draft === null || editor?.draft === undefined ? undefined : schemeIn(editor.draft);
    const shown = isSchemeChoice(drafted) && drafted !== schemeIn(editor?.config.settings.value) ? drafted : saved;

    if (saved !== null && saved !== keptScheme) {
      keptScheme = saved;

      if (saved === 'system') {
        device.remove(SCHEME_KEY);
      } else {
        device.write(SCHEME_KEY, saved);
      }
    }

    if (shown !== null) {
      applyScheme(shown);
    }
  };

  signal.addEventListener('abort', settingsShown.subscribe(showScheme));
  signal.addEventListener('abort', settingsPane.subscribe(showScheme));
  signal.addEventListener('abort', () => applyScheme('system'));
  showScheme();

  // The page keeps the language it started in (pageTexts.ts) and never reloads by itself, so nothing typed is lost: while the server names
  // another, as after a change in Settings on any device, a card offers the reload, once for each language, and goes when the choice is changed back.
  let offeredLanguage: string | null = null;
  const showLanguage = (): void => {
    const choice = settingsShown.language();
    const wanted = choice === null ? pageLanguage() : resolveLanguage(choice, navigator.languages);
    const other = wanted === pageLanguage() ? null : wanted;

    if (other === offeredLanguage) return;
    offeredLanguage = other;
    if (other === null) toastBox.remove(t('common.languageNeedsReload.note'));
    else toastBox.show(t('common.languageNeedsReload.note'), 'primary', { action: { label: t('common.reload.label'), run: () => link.reload(), stays: true }, icon: 'globe', sticky: true });
  };

  signal.addEventListener('abort', settingsShown.subscribe(showLanguage));
  showLanguage();

  // The themes' stylesheet the server names (appearance.ts), and each reason a chosen theme did not load as a sticky failure with Appearance as
  // its action, once per page load, so a broken theme file says so on every load until it is fixed.
  const toldThemes = new Set<string>();
  const showAppearance = (): void => {
    const shown = settingsShown.appearance();

    if (shown === null) return;
    applyAppearance(shown);
    for (const failure of shown.failures.filter((one) => !toldThemes.has(one))) {
      toldThemes.add(failure);
      // Once the event's own effects have run, since a hello's selection clears the danger cards it found.
      soon(() => toastBox.show(failure, 'danger', { action: { label: t('settings.appearance.page.label'), run: () => settingsPane.open('appearance') }, sticky: true }), 'The theme failure toast');
    }
  };

  signal.addEventListener('abort', settingsShown.subscribe(showAppearance));
  showAppearance();

  // The background image behind the page for the color scheme it shows (pageBackground.tsx), none while that scheme has none, with Settings' Dim
  // and Blur for it while Settings is open, before they are saved; it follows a change of scheme at once.
  const schemeShown = lightScheme();

  pageBackground(
    shell.pageBackground,
    () => {
      const scheme = schemeShown.matches ? 'light' : 'dark';
      const shown = settingsShown.background()?.[scheme] ?? null;

      if (shown === null || shown.image === null) {
        return null;
      }

      const draft = settingsPane.isOpen() ? (settingsPane.state()?.value ?? null) : null;
      const { dim, blur } = draft === null ? shown : backgroundValues(draft, scheme);

      return { src: backgroundAddress(scheme, shown.image), dim, blur };
    },
    [
      settingsShown.subscribe,
      settingsPane.subscribe,
      (run) => {
        const listening = new AbortController();

        schemeShown.addEventListener('change', run, { signal: listening.signal });
        return () => listening.abort();
      },
    ],
    signal,
  );

  // The list's header (listHeader.tsx): its search, its dialogs and theirs, each a slice the page draws again on each change.
  // Done search asks every environment of a checked project.
  const search = listSearch(store, listed, post, () => deps.now(), signal, () =>
    listed.shownEnvironments().flatMap((address) => {
      const client = environments.of(address);

      return client === null ? [] : [{ own: client.environment.own, address, id: client.link.id(), name: environmentName(client.environment), local: client.link.local(), post: async (...args) => {
        // The environment answers with the work of the projects it is bound to, so a change of the checked projects goes first.
        const unbound = await boundAt(address);

        return unbound === null ? client.post(...args) : { status: 409, body: { error: unbound } };
      } }];
    }),
    device,
  );
  listed.readOlder(() => search.get().older);
  // The environment Server and the worktree browser show (dialogEnvironment.tsx), chosen in their picker.
  const dialogs = dialogEnvironment(store, environments);
  /** The commands of the environment the dialogs show. */
  const dialogPost: typeof post = (...args) => dialogs.client().post(...args);
  /** The environments of a project, or of every checked one for null, New session can start in: each the page can send commands to, the page's own first. */
  const newPlaces = (project: string | null) =>
    (project === null ? listed.shownEnvironments() : listed.environmentsOf(project)).flatMap((address) => {
      const client = environments.of(address);

      return client === null || (!client.environment.own && !client.link.connected()) ? [] : [{ address, name: environmentName(client.environment), icon: client.link.icon() }];
    });
  /**
   * A draft in the conversation's place, a project's New session or a pool ticket's start, shows: over the phone's list, as a work item's screen
   * with its own history entry, and with nothing over it.
   */
  const showCover = (): void => {
    // The phone's list showed before the draft did: no work item, or the list chosen over it.
    if (isPhone() && (shownLayout.listChosen() || selection.wanted() === null) && !conversationEntry(history.state)) {
      history.replaceState(history.state, '', LIST_HASH);
      history.pushState({ [CONVERSATION_ENTRY]: true }, '', LIST_HASH);
    }

    shownLayout.chooseList(false);
    shownLayout.maximize(false);
    held.close(false);
    // A subagent shown gives its place to the draft, whose composer takes messages.
    subagentView.navigated();
    worktreeView.close();
    listView.drawer.close();
  };
  const sessionForm = newSession(store, {
    cover,
    list: {
      checked: () => listed.checked(),
      projects: () => listed.projects(),
      show: (project) => showProjects(() => listed.toggle(project)),
      headerOf: (address) => listed.headerOf(address),
    },
    where: {
      places: newPlaces,
      post: (address) => environments.of(address)?.post ?? null,
      bound: boundAt,
    },
    own: () => own.environment.address,
    selecting,
    dialogs: headerDialogs,
    addRepository: (address) => (own.link.local() && address === own.environment.address ? () => settingsPane.open('repos') : null),
    drafts: composer.drafts,
    show: () => {
      showCover();
      composer.start.show();
    },
    seen: () => !shownLayout.listing(),
    signal,
  });
  // A pool ticket's draft leaves the conversation's place once the phone's list shows there, as by Back; the draft is kept.
  signal.addEventListener('abort', shownLayout.subscribe(() => cover.pool() !== null && shownLayout.listing() && cover.end()));
  // New session follows the checked projects; once a pool ticket's row left the list, its work item opens in its draft's place, or with none the draft leaves.
  signal.addEventListener(
    'abort',
    listed.subscribe(() => {
      sessionForm.projectsChanged();

      const pool = cover.pool();

      if (pool === null || listed.rowByKey(pool) !== null) return;

      const started = away() ? null : listed.startedFrom(pool);

      if (started === null) cover.end();
      else void selecting.select(started.workItemId!, null, false, started.environment ?? null);
    }),
  );
  // Sessions reads each environment its own picker checks of those Server log's offers.
  const held = heldSessions(store, { choices: () => dialogs.choices(), postAt: (address) => environments.of(address)?.post ?? null }, signal, {
    // The page's entry takes the focus, as in Settings; on a phone that shows the page, its bar's Back.
    onShow: () => {
      listView.drawer.close();
      focus.after(() => (isPhone() && held.get().drill === 'page' ? head.querySelector<HTMLElement>('.settings-back') : root.querySelector<HTMLElement>('.side .settings-nav-entry.current')));
    },
    onClose: (restoreFocus) => {
      if (!restoreFocus) return;
      focus.after(() => {
        if (!isPhone()) {
          return root.querySelector<HTMLElement>('[data-action="icon-strip-task-manager"]');
        }

        if (!shownLayout.workItemOpen()) {
          return root.querySelector<HTMLElement>('.side-head .more-actions') ?? root.querySelector<HTMLElement>('.side .row.selected');
        }

        return head.querySelector<HTMLElement>('.back-toggle') ?? head.querySelector<HTMLElement>('button:not(:disabled)');
      });
    },
  });
  /** The client of `project`'s managing environment; null while the page reaches none a definition names. */
  const clientOf = (project: string): typeof own | null => ((address) => (address === null ? null : environments.of(address)))(listed.managingOf(project));
  // The holder restart acts on the environment whose header the list shows first: the first checked project's managing one.
  const headerClient = (): typeof own => clientOf(listed.checked()[0] ?? '') ?? own;
  /** The commands of `project`'s managing environment, on its sources and auto-start; refused while it is not reached. */
  const postOf = (project: string): typeof post => {
    const client = clientOf(project);

    return client !== null ? client.post : async () => ({ status: 0, body: { error: t('app.environment.managerNotReached.error', { project: listed.nameOf(project) }) }, failure: 'refused' });
  };
  // The dialogs that start a session following an included skill, in the page's own environment. Its work item opens in place of Settings, which
  // both open from; unsaved changes there are asked about first.
  const openStarted = (workItemId: number): void => void settingsPane.requestClose(() => void selecting.select(workItemId, null, false, null));
  const skillStarts = { dialogs: headerDialogs, client: own, select: openStarted, openHarnesses: () => settingsPane.open('harnesses') };
  const setup = setupDialog(store, { ...skillStarts, local: own.link.local });
  const pluginBuild = pluginBuildDialog(store, { ...skillStarts, projects: () => listed.projects().filter((one) => listed.checked().includes(one.key) && listed.environmentsOf(one.key).includes(own.environment.address)) });
  const holderRestart = restartHolder(store, (address) => (address === null ? null : environments.of(address))?.post ?? headerClient().post, headerDialogs);
  /** Changes the checked projects; a work item of a project no longer checked, or open in an environment that runs none of them, is left for none. */
  const showProjects = (change: () => void): void => {
    const shownIn = listed.row()?.project;

    change();

    const address = selection.wantedEnvironment() ?? own.environment.address;

    if (selection.wanted() !== null && ((shownIn !== undefined && shownIn !== '' && !listed.checked().includes(shownIn)) || !listed.shownEnvironments().includes(address))) {
      selection.clear();
      rowControl.drop();
      session.clear();
      history.replaceState(history.state, '', '#');
    }
  };
  // The Your environments dialog (environmentsDialog.tsx): the environments this page reaches, added by address and pairing code.
  const environmentsView = environmentsDialog(store, {
    environments,
    storage: device,
    requests: timers,
    dialogs: headerDialogs,
    camera: browserCamera,
    refused: (text) => toastBox.show(text, 'danger'),
    // Its work item open leaves the page showing none, its address with it.
    removed: (address) => {
      if (selection.wantedEnvironment() === address) {
        selection.forget(address);
        rowControl.drop();
        history.replaceState(history.state, '', '#');
      }
    },
  });
  // The page's own notices (pageNotices.tsx): the bell lists them first, and the list's line under its header names whose work items are not shown.
  const ownNotices = pageNotices(store, { environments, dialog: environmentsView, list: listed, settings: { open: (page) => settingsPane.open(page) }, now: () => deps.now() });
  // The worktree browser (worktreeBrowser.tsx): its list in the page's store, its Changes and Files in a store of their own.
  const worktreeView = worktreeBrowser(store, browseStore, {
    requests: timers,
    environment: () => environments.routeId(dialogs.address()),
    choose: (id) => {
      const environment = id === null ? own : environments.byId(id);

      if (environment !== null) {
        dialogs.choose(environment.environment.address);
      }

      return environment !== null;
    },
    key: () => dialogs.client().link.key(),
    local: () => dialogs.client().link.local(),
    addRepository: () => settingsPane.open('repos'),
    post: dialogPost,
    switcher: () => h(EnvironmentPicker, { choice: dialogs }),
    loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null),
    signal,
    goTo: (workItemId, path, environment) => {
      // The work item of the environment that listed the worktree, never one of the same ID elsewhere.
      const holder = environment === null ? own : environments.byId(environment);

      if (holder === null) {
        toastBox.show(t('app.environment.gone.error'));
        return;
      }

      repository.pickOnOpen(workItemId, path);
      listView.drawer.close();
      void selecting.select(workItemId, null, false, holder.environment.own ? null : holder.environment.address);
    },
    opened: () => {
      held.close();
      listView.drawer.close();
    },
    chose: () => listView.drawer.close(),
    working: toastBox.working,
    pollMs: filePollMs,
  });

  // A browser opened on its address at the start reads its list once the stream gives the page key.
  environments.subscribe(() => worktreeView.keyed());
  // Another environment chosen: the dialogs open read it anew.
  signal.addEventListener(
    'abort',
    dialogs.subscribe(() => {
      if (worktreeView.isOpen()) {
        worktreeView.back();
        worktreeView.refresh();
      }
    }),
  );
  // Sessions reads anew once the environments it shows change, as one connecting or leaving the choices.
  signal.addEventListener('abort', environments.subscribe(() => held.reconcile()));
  signal.addEventListener('abort', listed.subscribe(() => held.reconcile()));
  // Server or Settings opening closes the browser.
  held.subscribe((next, before) => next.open && !before.open && worktreeView.close());
  // The browser closing, as by the icon strip's Worktrees while the drawer shows its list, takes the drawer with it.
  worktreeView.subscribe((next, before) => !next.open && before.open && listView.drawer.drop());

  // The artifact and file tabs (documents.ts): which are open, closed and unread, their opening and closing, and their readers, which draw them.
  // After the composer, whose quote the file viewer's Quote fills.
  const documents = documentsFeature(
    {
      store,
      openTabWindow,
      post,
      newOp,
      storage: device,
      keyOf: shown.keyOf,
      signal,
      pollMs: filePollMs,
      ...(deps.artifactsKept === undefined ? {} : { archiveKeep: deps.artifactsKept }),
      requests: timers,
      now: () => deps.now(),
      loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null),
      moments,
    },
    { connection: link, session, tabs, repository, composer },
  );
  // The list (listFeature.ts): its rows, row menus and controls, and the drawer.
  const listView: List = listFeature(
    {
      store,
      root,
      list,
      drawer: shell.side,
      backdrop: shell.backdrop,
      rowCard: shell.rowCard,
      head,
      dialogHost,
      listDialog,
      signal,
      callRoute,
      newOp,
      // A row's own controls go to the environment that holds it.
      clientOf: (address) => (address === null ? own : (environments.of(address) ?? own)),
      now: () => deps.now(),
      standalone: () => standalone(),
      openNewTab: (url) => openNewTab(url),
      focusAfterDraw: focus.after,
    },
    // The rows' menus and links follow the page's own connection: another environment's rows show only while it is reached.
    {
      list: listed,
      // A row's start draft is kept by the key of the environment that holds it, as its composer keeps it.
      starting: {
        draft: composer.start,
        changeStart: () => composer.changeStart(),
        keyOf: (row) => {
          const id = row.environment == null ? own.link.id() : (environments.of(row.environment)?.link.id() ?? null);

          return row.workItemId === null ? poolOwner(rowKey(row)) : itemKey(id, row.workItemId);
        },
      },
      session,
      connection: own.link,
      selection, rowControl, search, layout: shownLayout, links, selecting, documents, opened, history: historyTab, cards, toast: toastBox, settings: settingsPane, held, worktrees: worktreeView, apps,
      newSession: {
        isNew: cover.isNew,
        open: sessionForm.open,
        end: cover.end,
        pool: cover.pool,
        // The work item covered keeps its tabs for when it shows again.
        openPool: (key, url) => {
          workTabs.remember();
          cover.showPool(key);
          showCover();
          links.pool.open(url);
        },
        mayLeave: (go) => composer.mayLeave(go),
      } },
  );

  // Server leaves a plugin's page for Sessions once no plugin adds that page.
  signal.addEventListener('abort', plugins.subscribe(() => held.keep(plugins.serverPages().map(({ plugin }) => `plugin:${plugin}` as const))));

  // The plugins' work item tabs (pluginTabs.tsx), for the shown work item's row and its environment.
  const pluginTab = pluginTabs(store, {
    pages: plugins,
    item: () => {
      const row = listed.row();
      const workItem = row === null ? null : tabItemOf(row);

      return row === null || workItem === null ? null : { address: row.environment ?? own.environment.address, workItem };
    },
    take: (id) => tabs.take(id),
    pick: (kind) => tabs.pick(kind),
    choose: (kind) => tabs.choose(kind),
    chosen: () => Object.values(choice.kept()).includes(pluginTab.kind.id),
  });
  // With no session there is nothing to offer (operator decision 2026-12-29).
  const noTab = emptyKind(() => (session.session() === null ? [] : tabs.every()));
  const tabKinds: readonly TabKind[] = [conversationKind, repository.changesKind, repository.filesKind, historyKind, linksKind, documents.artifactsKind, documents.fileKind, pluginTab.kind, consoleKind, noTab];
  // Which tab each pane shows. The column's fallbacks: History while it is open, else the kind that opens as the column's fallback
  // (`TabKind.openAsFallback`), Changes, while its tab is in the strip, else the empty panel.
  const choice = tabs.register({ home: conversationKind, kinds: tabKinds, fallbacks: [historyKind, ...tabKinds.filter((kind) => kind.openAsFallback !== undefined), noTab] });
  // Each work item's tabs as this device left them (tabSets.ts): the tabs chosen and each feature's part, by its name.
  const keptTabs = tabSets({ storage: device, choice, keyOf: shown.keyOf, parts: { repository: repository.tabs, history: historyTab.tabs, links: links.tabs, documents: documents.tabs, plugins: pluginTab.tabs, console: consoles.tabs } });

  // Each work item's tabs as it opens and as the operator leaves them (workItemTabs.ts).
  const workTabs = workItemTabs(keptTabs, choice, tabKinds, { places, session, opened, routing, selection, layout: shownLayout, tabs, pool: links.pool, opening: () => openingShown() });

  // The page shows New session in this work item…'s draft in its head, Agent tab and note; the conversation stays at its end as the live words change the box's height, and comes to its end for a send.
  signal.addEventListener(
    'abort',
    composer.subscribe((next, before) => {
      if (next.live !== before.live) conversation.followEnd();
      if (next.sending && !before.sending) conversation.toEnd();
    }),
  );

  window.addEventListener('pagehide', () => workTabs.remember(), { signal });
  // Ctrl+W in the installed app closes the selected tab (closeTabShortcut.ts).
  closeTabShortcut({
    events: window,
    platform: navigator.platform,
    standalone,
    covered: () => away() || layers.modal(),
    closeShown: () => (inTabWindow() ? window.close() : tabs.closeShown()),
    signal,
  });

  /** The opening to draw: one whose work item is not the one the page shows yet. */
  // Until the work item's own hello clears it: a `scope` event alone brings none of its conversation.
  const openingShown = (): Opening | null => {
    const opening = selection.placeholder();

    return opening === null ? null : { ...opening, title: listed.titleOf(opening.workItemId) };
  };

  signal.addEventListener('abort', holdViewport(window));
  showMessages(window, signal);
  tips(shell.tip, signal);
  signal.addEventListener('abort', () => document.documentElement.classList.remove('phone'));

  // ---- Interactions (interactions.ts): question cards, a harness's requests and prompts in the terminal ----
  const asked = interactions(store, { callRoute, callRetrying, newOp }, signal, session, link, composer, (sessionId) => shown.keyOf(sessionId));
  // The question cards' mic (cardDictation.ts), which shares the page's voice with the composer's.
  const cardMic = cardDictation({ store, signal }, { session, layout: shownLayout, selection, asked, composer });
  // What the Agent tab's timeline draws, and its folds (timelineView.ts).
  const timeline = timelineView(
    { store, signal, now: () => deps.now(), panel },
    { session, connection: link, settings: settingsShown, list: listed, asked, console: { shows: consoles.available, open: consoles.open }, composer, cards, earlier, calls, documents, dictation: cardMic,
      // A message's sender: a session of the shown work item shows in place, another work item's is selected.
      sessions: { open: (workItemId, sessionId) => selecting.openSession(workItemId, sessionId) },
      // The background row opens the session dropdown, where the subagents are.
      subagents: { conversation: subagentView.conversation, capable: subagentView.capable, openSessions: () => root.querySelector<HTMLButtonElement>('.header button.picker[aria-expanded="false"]')?.click() } },
  );
  // The conversation's pane (conversationPane.tsx): the timeline, following its end and kept where the operator left it.
  // The reply fades (replyFades.ts), fitted to the replies the timeline draws.
  const fades = replyFades(root, timeline, signal);
  const conversation = conversationPane(panel, tabStorage, signal, { session, tabs, pool: links.pool, opened, cards, fades, scope: () => scrollScope(link) }, timeline);

  // The experimental hold-to-talk button (holdToTalk.tsx), which sends through the composer.
  const query = (text: string): MediaQueryList | null => (typeof window.matchMedia === 'function' ? window.matchMedia(text) : null);
  const holdTalk = holdToTalk(
    { store, touch: query(TOUCH_QUERY), portrait: query(PORTRAIT_QUERY), signal },
    // A subagent shown takes no message, so the key starts no dictation for it.
    { settings: settingsShown, session, composer, layout: shownLayout, connection: link, conversation, away: () => away() || links.pool.hides() || subagentShown() },
  );

  // A card sent brings the conversation to its end, after the draw, for the sent answer, the turn row and the reply.
  signal.addEventListener(
    'abort',
    asked.subscribe((next, before) => {
      if (cardsSending(next) > cardsSending(before)) conversation.toEnd();
    }),
  );

  // The invitation to add Volant Code to the home screen, in a phone's or tablet's browser (installInvite.tsx).
  installInvite({
    host: shell.installInvite,
    storage: device,
    now: () => deps.now(),
    events: window,
    browser: navigator as InviteBrowser,
    matches: (query) => typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    installed: () => standalone(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    signal,
  });

  return {
    layout: shownLayout,
    toast: toastBox,
    moments,
    diagrams,
    markdownLinks,
    openOwnWindow,
    places,
    dropFileIcons,
    dropWorkIcons,
    environments,
    link,
    /** The page's own environment's connection, whose loss takes over the page. */
    ownLink: own.link,
    session,
    listed,
    webSettings: settingsShown,
    seen,
    opened,
    routing,
    rowControl,
    tabFit,
    selection,
    tabs,
    selecting,
    cards,
    composer,
    holdTalk,
    repository,
    layers,
    links,
    consoles,
    stopping,
    settings: settingsPane,
    header: {
      toggleProject: (key: string): void => showProjects(() => listed.toggle(key)),
      search, dialogs: headerDialogs, environmentsDialog: environmentsView, pageNotices: ownNotices, environments, newSession: sessionForm, held, restart: holderRestart, update, setup, pluginBuild, postOf, headerLink: () => headerClient().link, dialogEnvironment: dialogs, toast: toastBox, settings: settingsPane, worktrees: worktreeView, apps },
    documents,
    list: listView,
    interactions: asked,
    tabKinds,
    choice,
    workTabs,
    opening: openingShown,
    cover,
    plugins,
    subagents: subagentView,
  };
}
