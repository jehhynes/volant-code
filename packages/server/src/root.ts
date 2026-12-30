import { t } from '@volant/shared/language/serverTexts';
import { manages as managesProject, soleProject, sourceProject } from '@volant/domain/settings/settings';
import { startTicketRoutes } from './link/startTicket.js';
import { hostPlatform } from '@volant/domain/git/pathCase';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { arch, homedir, hostname, release, type, version } from 'node:os';
import { dirname, join } from 'node:path';
import { setServerLanguage } from '@volant/shared/language/serverTexts';
import { registry } from '@volant/shared/registry';
import { reportTools } from '@volant/domain/reports/reports';
import { RepeatedLog } from '@volant/core/log';
import { spawnExec } from '@volant/core/exec';
import { Store } from './db/store.js';
import { deviceName } from '@volant/shared/routes/deviceRoutes';
import { isProfileFolder } from '@volant/core/folders/hookFolders';
import { artifactsDir, serverBundlePath, volantFolderOf } from '@volant/core/folders/paths';
import { harnessValues, sessionViewOf } from '@volant/domain/harnesses/harness';
import type { Session } from '@volant/domain/model';
import type { CodeHost } from '@volant/domain/contract/codeHost';
import type { Exec } from '@volant/domain/contract/harness';
import type { BuildSource } from '@volant/domain/contract/plugin';
import type { FlowEvent, FlowResult } from './flow/flow.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ReportTool } from '@volant/domain/reports/reports';
import type { Source, SourcePlugin } from '@volant/domain/contract/source';
import type { SourceSettings } from '@volant/domain/settings/settings';
import type { Registry } from '@volant/shared/registry';
import type { SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { Activity, tracker } from './activity.js';
import type { Contributions } from './contributions.js';
import { newPageAccess, pageApp, toOwnPages } from './app.js';
import { RemoteAccessReader } from './access/remoteAccess.js';
import { tailscaleRoutes } from './access/tailscaleSetup.js';
import { letPages } from './install/browserExtension.js';
import { LinkAccess } from './access/linkAccess.js';
import { keptWhois, tailscaleWhois } from './access/linkCaller.js';
import { tailscaleCli } from './access/tailscale.js';
import { linkCommands } from './link/linkCommands.js';
import { linkRoutes, shortName } from './link/linkRoutes.js';
import { LinkDevices } from './link/linkDevices.js';
import { LinkSender } from './link/linkSender.js';
import type { LinkPost } from './link/linkSender.js';
import { environmentIdentity, readMachineId } from './environment/identity.js';
import { PageAddress } from './access/pageAddress.js';
import { PageScopes } from './access/pageScopes.js';
import { projectsRoute, selectRoute } from './access/select.js';
import { windowsDir } from './access/workspaces.js';
import { NeedsAlerts } from './alerts/needsAlerts.js';
import { changeRoutes, itemBases } from './changes/changeRoutes.js';
import { IntentGroups } from './changes/intentGroups.js';
import { triageCall } from './triage/triageCall.js';
import { groupOf } from '@volant/domain/list/group';
import { taskPlaybook } from '@volant/domain/settings/playbook';
import { PageChanges } from './changes/changes.js';
import { explorerFolders, learnExplorerFolder } from './changes/explorer.js';
import type { ExplorerDeps } from './changes/explorer.js';
import { PageStack, pullLinkOf } from './changes/stack.js';
import { LinkStates } from './read-model/linkStates.js';
import { linkKey } from '@volant/domain/links/linkKinds';
import { PageTree } from './changes/tree.js';
import { PageWorktrees, worktreeRoutes } from './changes/worktreeRoutes.js';
import { Repositories } from './git/repositories.js';
import { WorktreeStatus } from './git/worktreeStatus.js';
import { ConversationService } from './conversation/conversation.js';
import { conversationRoutes } from './conversation/conversationRoutes.js';
import { subagentRoutes } from './conversation/subagentRoutes.js';
import { conversationTitles } from './conversation/conversationTitles.js';
import { Questions, questionIndex, questionRoutes } from './conversation/questions.js';
import { pageUploadRoute, UPLOADS } from './conversation/uploads.js';
import { pageResumeRoute, pageSessionStopRoute } from './sessions/pageResume.js';
import { interruptRoute, ModeSwitch } from './sessions/modeSwitch.js';
import { PagePrompts, pagePromptRoutes } from './sessions/terminalPrompts.js';
import { PermissionAnswers, permissionAnswerRoutes } from './conversation/permissions.js';
import { localFileRoutes, pageLocalFiles } from './files/localFileRoutes.js';
import { FlowRunner } from './flow/flowRunner.js';
import type { Git } from './git/command.js';
import { nodeGit } from './git/command.js';
import { gitProcess } from './git/gitProcess.js';
import { pageAsset } from './install/pageAssets.js';
import { launcher } from './launch.js';
import type { Launcher } from './launch.js';
import { itemHarness } from '@volant/domain/transitions/starts';
import { MinuteTimer, WAKE_MS } from './lifecycle/minuteTimer.js';
import { RunState } from './lifecycle/runState.js';
import type { ServerApp } from './lifecycle/serve.js';
import { closeEach, closeWhenQuiet } from './lifecycle/shutdown.js';
import { recoverOnStartup } from './lifecycle/startup.js';
import { listHeaderRoutes } from './list-header/listHeaderRoutes.js';
import { pageLogRoutes } from './log/pageLogRoutes.js';
import { labelSessions, workItemOfSession } from './log/logLabels.js';
import { readLog } from './log/serverLog.js';
import { serverLogRoute } from './log/serverLogRoute.js';
import { installedHarnesses, harnessListRoutes } from './new-session/harnessList.js';
import { Handoffs } from './handoff/handoff.js';
import { handoffRoutes } from './handoff/handoffRoutes.js';
import { startDraftRoutes } from './work-item-actions/startDraftRoute.js';
import { canonicalFolder, folderRootsOf, remoteNewFolder, sameSessionFolder } from './new-session/folders.js';
import { flowWork, newSessionRoutes } from './new-session/newSession.js';
import type { SkillSessionDeps } from './new-session/skillSession.js';
import { computerPlaces } from './files/places.js';
import { DoneSearch } from './read-model/doneSearch.js';
import { keptDismissals, Notices } from './read-model/notices.js';
import { pageHeader, pageList, projectCatalog, readModel, rowsOf } from './read-model/readModel.js';
import { keyLabelsOf } from './read-model/rows.js';
import type { KeyLabels } from './read-model/rows.js';
import { buildSnapshot } from './read-model/snapshot.js';
import type { Snapshot, SnapshotInputs } from './read-model/snapshot.js';
import { SnapshotBuilder } from './read-model/snapshotBuilder.js';
import { snapshotInputsOf } from './read-model/snapshotInputs.js';
import { extensionReads } from './routes/extensionReads.js';
import type { RouteHandler } from './routes/routeHandler.js';
import { consoleRoute, PageConsole } from './sessions/console.js';
import { HeldSessions } from './sessions/heldSessions.js';
import { heldRoutes } from './sessions/heldRoutes.js';
import { installedBuild } from './lifecycle/restart.js';
import { buildShown } from './updates/buildShown.js';
import { updateRoutes } from './updates/updateRoutes.js';
import { Updates } from './updates/updates.js';
import { HolderLink } from './sessions/holder.js';
import type { HolderLinkDeps } from './sessions/holder.js';
import { HookInstalls } from './sessions/hookInstalls.js';
import { ENDS, SessionLanes } from './sessions/lanes.js';
import type { OperationKind } from './sessions/lanes.js';
import { LimitContinue } from './sessions/limitContinue.js';
import { HarnessDetection, harnessStatusRoutes } from './harnesses/detection.js';
import { startAllowed } from '@volant/domain/harnesses/detection';
import { harnessDefects, harnessModesRefusal, harnessPorts, registerHarnesses } from './sessions/harnessPorts.js';
import type { Harnesses } from './sessions/harnessPorts.js';
import { reportRoutes } from './sessions/reportRoutes.js';
import { ReportService } from './sessions/reportService.js';
import { addChildWorktree, isFolder } from './git/worktrees.js';
import { messageApprovalRoutes, SessionCommands, sessionCommandRoutes } from './sessions/sessionCommands.js';
import type { MessageSender } from '@volant/domain/conversation/conversation';
import { ChildResults } from './conversation/childResults.js';
import { Roster } from './sessions/roster.js';
import { SessionStarts, folderRefusal } from './sessions/sessionStarts.js';
import { harnessRoots, sessionOpsOf, sessionResumes } from './sessions/sessionOps.js';
import { ConfigService } from './settings/configService.js';
import { readSettingsFile } from './settings/config.js';
import { draftRoutes } from './settings/draftRoutes.js';
import { autoStartSetter, pluginEntryWriter, pluginRepositoriesOf, pluginRepositoriesWriter, settingsRoutes, tailscaleTurnOn } from './settings/settingsRoutes.js';
import { seedModel } from './settings/modelSeed.js';
import type { HarnessModels } from '@volant/shared/models';
import { databaseVersion, projectPreflight } from './settings/preflight.js';
import { SetupOffer } from './setup/setupOffer.js';
import { setupRoutes } from './setup/setupRoutes.js';
import { PluginRegistry } from './sources/plugins.js';
import { PluginHost } from './plugins/pluginHost.js';
import { pluginSecrets } from './plugins/pluginSecrets.js';
import { pluginFailure, pluginInfos, pluginPageFile, pluginRoutes, pluginSlots, pluginWorkItems } from './plugins/pluginRoutes.js';
import { PluginIndex } from './plugins/pluginIndex.js';
import { PluginReleases } from './plugins/releases.js';
import { pruneInstalls } from './plugins/installs.js';
import { findBash } from './sources/bash.js';
import { SourcesService } from './sources/service.js';
import { TriageRunner } from './triage/triageRunner.js';
import { listedRowCommands } from './work-item-actions/listedRowCommands.js';
import { workItemActionRoutes } from './work-item-actions/rowCommands.js';
import { ENVIRONMENT_PAIRED, INTENTS, NOTICE, PLUGINS, VIEWED, WORKTREE_PICK } from '@volant/shared/routes/pageEvents';
import { PageEvents } from './page/pageEvents.js';
import { TabChoice, tabChoiceRoute } from './page/tabChoice.js';
import { PageSettings } from './settings/pageSettings.js';
import { backgroundImages, backgroundRoutes, backgroundVersions } from './settings/background.js';
import { Appearance, themeRoutes, withAppearance } from './appearance/appearance.js';
import { withLanguage } from './page/pageLanguage.js';
import { findVsCodeThemes } from './appearance/vsCodeThemes.js';
import { PageListStream } from './read-model/pageListStream.js';
import { pickerFilesRoute } from './files/filePicker.js';
import { ticketHistoryRoute } from './read-model/ticketHistory.js';

/** How long a session the server keeps stays idle before it is released, unless `--idle-release-ms` sets another limit. */
const IDLE_MS = 60 * 60_000;

/** What the session services are built from: the store, the settings in force, the OS and the root's contributions. */
export interface ServiceParts {
  /** The operator's home directory; the Volant Code folder is `<home>/.volant`. */
  home: string;
  /** This environment's ID, which decides whether it manages the project; left out, it manages it. */
  environment?(): string;
  /** The harnesses the composition root registers, in order, which the snapshot worker takes too. */
  harnesses: Contributions['harnesses'];
  /** The operator's home folder and the server's environment, where the harnesses' CLIs keep their own files. */
  osHome: string;
  env: Readonly<Record<string, string | undefined>>;
  /** The folder holding settings.json. */
  configDir: string;
  config: ConfigService;
  store: Store;
  exec: Exec;
  git: Git;
  /** Builds a polling source from its settings, or says why it cannot. Null for a source Volant Code does not know. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  /** The source kind's plugin label; undefined for a kind with no plugin. */
  kindInfo(kind: string): { label: string; icon?: SourceIcon } | undefined;
  /** The registered source kinds' key labels (`keyLabelsOf`). */
  keyLabels(): KeyLabels;
  now(): number;
  sleep(ms: number): Promise<void>;
  newSessionId(): string;
  /** The report tools: the reports the server takes, their checks and transitions. */
  reports: Registry<ReportTool>;
  linkKinds: Contributions['linkKinds'];
  log(line: string, level?: LogLevel): void;
  /** How long a session the server keeps stays idle before it is released, shorter than the default for tests and live acceptance (`--idle-release-ms`). */
  idleReleaseMs?: number;
  /** Stubs for the holder link's connection, lock check and start, for tests. */
  holder?: Partial<Pick<HolderLinkDeps, 'connect' | 'lockHeld' | 'launch' | 'killTree'>>;
  /** The server's running operations, which the restart onto a new build waits for. */
  activity: Activity;
  /** Why a session cannot run in a folder (`folderRefusal`); tests whose folders are only names replace it. */
  checkFolder?(path: string): string | null;
  /** Whether a listed repository's folder holds its checkout; tests whose folders are only names replace it. */
  hasCheckout?(folder: string): boolean;
  /** Whether a linked worktree's folder exists, so one that is gone takes no session; tests whose folders are only names replace it. */
  isFolder?(path: string): boolean;
  /** Shorter deadlines for the operations in a session's lane, for tests. */
  deadlines?: Partial<Record<OperationKind, number>>;
  /** Hears each harness model list detection reads (`seedModel`). */
  listed?(id: string, list: HarnessModels): void;
  /** Asks for a new build of the views after a change. */
  changed(): void;
  /** Gives the page a change before a worker build could land, such as a resume's start and end. */
  changedNow(): void;
  /** Adds a note to the session's conversation (`ConversationService.sessionNote`). */
  sessionNote(sessionId: string, text: string): void;
  /** Sends a message from one session to another (`ConversationService.sessionMessage`). */
  sessionMessage(from: string | MessageSender, to: string, text: string): { queued: boolean; id: string } | { refused: string };
  /** The parent's start or message opened or joined its child's result (`ChildResults.opened`). */
  resultOpened(childId: string, parentId: string, messageId: string | null): void;
  /** The parent stopped its child (`ChildResults.stoppedByParent`). */
  stoppedByParent(childId: string): void;
  /** The paired environments, which list and take messages for their sessions (`LinkSender`), built after the services. */
  peers: Pick<LinkSender, 'named' | 'sessionList' | 'sessionMessage' | 'sessionNew'>;
  /** The folder a paired environment's `session new` in project `project` runs in (`remoteNewFolder`), or why not. */
  remoteFolder(project: string, typed: string | undefined): { folder: string } | { refused: string };
  /** The name of the work item's artifact at `path`, with its session's folder `cwd`, or why it is none (`ConversationService.artifactNamed`). */
  artifactNamed(workItemId: number, cwd: string | null, path: string): { name: string } | { why: string };
}

/** The session services, and the steps that start, stop and close them in turn. */
export interface Services {
  harnesses: Harnesses;
  /** What each harness's program is on this computer. */
  detection: HarnessDetection;
  sources: SourcesService;
  flow: FlowRunner;
  reports: ReportService;
  /** The commands sessions run through `server.js session`. */
  sessionCommands: SessionCommands;
  roster: Roster;
  held: HeldSessions;
  limits: LimitContinue;
  config: ConfigService;
  minute: MinuteTimer;
  /** The terminal holder of this Volant Code folder, connected on first use. */
  holder: HolderLink;
  /** Each session's lane of starts, resumes, stops and releases. */
  lanes: SessionLanes;
  /** Resumes stored sessions through their harnesses, for a message or the page's Resume. */
  resumes: ReturnType<typeof sessionResumes>;
  /** Startup reconciliation. */
  startup(): Promise<void>;
  /** Starts the timers and the sources' polls, once the startup's recovery is done. */
  start(): void;
  /** Stops the timers, and has running operations end without acting on what they read. */
  stop(): void;
  /** Closes the harnesses, with their own timers and connections, and the connection to the terminal holder, once no operation uses them. */
  close(): void;
  /** Removes the hook entries this server installed, for a server that stops for good (`HookInstalls.removeForGood`). */
  removeHooks(): Promise<void>;
  snapshot(): Snapshot;
  snapshotInputs(): SnapshotInputs;
}

/** Builds and connects the session services: each is given the collaborators it uses. */
export function composeServices(parts: ServiceParts): Services {
  const { store, config, changed, now, log } = parts;
  const volantFolder = volantFolderOf(parts.home);
  const sessions = () => config.current().settings.sessions;
  const nodePath = () => sessions().nodePath;
  const send = (event: FlowEvent): FlowResult => flow.send(event);
  const run = new RunState();
  const stopped = () => run.stopped();
  const track = tracker(parts.activity, log);
  const repeated = new RepeatedLog(log, now);

  // Made now, so retention carries unresolved questions from the first item it deletes (`QuestionIndex`).
  questionIndex(store);

  const holder = new HolderLink({ volantFolder, nodePath, log, now, sleep: parts.sleep, ...parts.holder });
  // A resume can end before a worker build lands, so the page is given its start and end at once, for Stop to be offered while it runs.
  const lanes = new SessionLanes({ deadlines: parts.deadlines, changed: parts.changedNow, starting: (sessionId) => store.sessions.session(sessionId)?.state === 'starting' });
  // The root's contributions are the ones registered, so the main thread shows and checks what the snapshot worker does.
  const harnesses: Harnesses = registry();
  // Detection reads the declarations, so it is made before the harnesses, whose runs take the launches it finds.
  let detectedEarly = false;
  const detection = new HarnessDetection({
    harnesses: () => parts.harnesses,
    values: (id) => harnessValues(config.current().settings.harnesses, id),
    exec: parts.exec,
    env: parts.env,
    osHome: parts.osHome,
    // Registered below, before the first run reads a list.
    models: (id, values) => {
      const kind = harnesses.get(id);

      return kind === undefined ? Promise.reject(new Error(`${id} is not registered.`)) : kind.models(values);
    },
    ...(parts.listed === undefined ? {} : { listed: parts.listed }),
    // A status change re-runs the queue; one before the services start is applied when they do.
    changed: () => {
      changed();
      if (run.running()) void flow.send({ type: 'tick' });
      else detectedEarly = true;
    },
    // Runs only after startup begins, once `hooks` is made.
    launchChanged: (id) => hooks.launchChanged(id),
    now,
    log,
  });

  registerHarnesses(harnesses, parts.harnesses, (id, declaration) =>
    harnessPorts(
      {
        osHome: parts.osHome,
        env: parts.env,
        volantFolder,
        exec: parts.exec,
        launch: () => detection.launch(id),
        config: () => config.current(),
        run,
        idleMs: parts.idleReleaseMs ?? IDLE_MS,
        store,
        harnesses,
        reports: { sessionContract: (session) => reports.sessionContract(session) },
        holder,
        held: { screen: (id, scrollback) => held.screen(id, scrollback), live: (id) => held.live(id), read: () => held.read(), guard: (id, pids) => held.guard(id, pids) },
        lanes,
        readRoster: () => roster.read(),
        send: (event) => void flow.send(event),
        activity: parts.activity,
        track,
        repeated,
        now,
        log,
      },
      id,
      declaration,
    ),
  );
  const checkFolder = parts.checkFolder ?? folderRefusal;
  const held = new HeldSessions({
    holder,
    volantFolder,
    nodePath,
    store,
    lanes,
    ops: (session) => sessionOpsOf(harnesses, session),
    checkFolder,
    holds: (session) => sessionViewOf(harnesses.all(), session).held,
    stop: (session) => flow.send({ type: 'stop', workItemId: session.workItemId, sessionId: session.id }).refused,
    readRoster: (): Promise<void> => roster.read(),
    kill: (terminal) => holder.kill(terminal),
    track,
    changed,
    now,
    log,
  });
  const minute = new MinuteTimer({ send, harnesses, limits: { run: () => limits.run() }, track, recheck: () => {
    const { settings, playbooks } = config.current();

    for (const id of new Set(store.work.workItemsWithStatus('queued').map((item) => itemHarness(settings, playbooks, item)))) track('a harness a queued start waits for is being detected', () => detection.recheck(id, WAKE_MS));
  } });
  const environment = parts.environment;
  const manages = (source: string): boolean => environment === undefined || managesProject(config.current().settings.projects, sourceProject(config.current().settings, source), environment());
  const sources = new SourcesService({ config: () => config.current(), store, makeSource: parts.makeSource, git: parts.git, activity: parts.activity, send, enabledChanged: () => minute.wake(), sleep: parts.sleep, manages, log });
  const starts = new SessionStarts({ harnesses, detection, sessions: store.sessions, lanes, send, stopped, log, checkFolder, ...(parts.hasCheckout === undefined ? {} : { hasCheckout: parts.hasCheckout }) });
  const reports: ReportService = new ReportService({ sessions: store.sessions, work: store.work, playbooks: () => config.current().playbooks, reports: parts.reports, harnesses, credentials: store.credentials, sources, starts, git: parts.git, nodePath, volantFolder, send, refuse: (event, message) => flow.refuse(event, message), stopped, now, sleep: parts.sleep, artifactNamed: parts.artifactNamed, log });
  const sessionCommands = new SessionCommands({ sessions: store.sessions, work: store.work, harnesses, credentials: store.credentials, now, sleep: parts.sleep, harnessLabel: (harness) => harnesses.get(harness)?.label ?? harness, send, note: parts.sessionNote, addWorktree: (folder) => addChildWorktree(folder, parts.git, parts.isFolder ?? isFolder), message: parts.sessionMessage, opened: parts.resultOpened, stoppedByParent: parts.stoppedByParent, peers: parts.peers, mayReply: (sessionId, peer, peerSession) => store.conversations.mayReply(sessionId, peer, peerSession), addReplyGrant: (sessionId, peer, peerSession, started) => store.conversations.addReplyGrant(sessionId, peer, peerSession, now(), started), startedWith: (sessionId, peer, peerSession) => store.conversations.startedWith(sessionId, peer, peerSession), projects: () => config.current().settings.projects, harnessIds: () => harnesses.all().map(([id]) => id), remoteFolder: parts.remoteFolder, approvals: store.approvals, transaction: (fn) => store.transaction(fn), changed: parts.changed, background: (work) => track('a message to another environment is being sent', work), harnessRefusal: (harness) => (startAllowed(detection.status(harness), 'continue') ? null : detection.reason(harness)), stage: (sessionId) => store.conversations.latestState(sessionId)?.headline ?? null });
  const roster = new Roster({ sessions: store.sessions, work: store.work, harnesses, starts, lanes, held, sources, activity: parts.activity, track, send, observedRevision: (sessionId) => flow.observedRevision(sessionId), stop: (action) => flow.run(action), stopped, log });
  const flow: FlowRunner = new FlowRunner({
    store,
    config: () => config.current(),
    reports: parts.reports,
    linkKinds: parts.linkKinds,
    harnesses,
    reportCommand: () => reports.reportCommand(),
    triage: new TriageRunner({ sources, harnesses, detection, settings: () => config.current().settings, cwd: volantFolder, send, stopped, now, log }),
    starts,
    lanes,
    findSetupWorktrees: () => roster.findSetupWorktrees(),
    unguard: (sessionId) => held.guard(sessionId, null),
    guarded: (sessionId) => held.isGuarded(sessionId),
    detection,
    activity: parts.activity,
    track,
    stopped,
    changed,
    now,
    newSessionId: parts.newSessionId,
    ...(environment === undefined ? {} : { environment }),
    ...(parts.isFolder === undefined ? {} : { isFolder: parts.isFolder }),
    log,
  });
  const limits = new LimitContinue({
    sessions: store.sessions,
    work: store.work,
    holds: (session) => sessionViewOf(harnesses.all(), session).held,
    observe: (session) => roster.observe(session.harness, [session]),
    type: (sessionId, text, guard) => flow.continueAfterLimit(sessionId, text, guard),
    send,
    now,
    log,
  });
  const hooks = new HookInstalls({ harnesses, folders: { volantFolder, osHome: parts.osHome, env: parts.env, kept: isProfileFolder(volantFolder) }, launch: (id) => detection.foundLaunch(id), settings: () => config.current().settings, exec: parts.exec, track, changed, log });
  const snapshotInputs = snapshotInputsOf({ config: () => config.current(), sources, held, lanes, hooks, harnesses, harnessWaits: () => detection.waits(), harnessStatus: (id) => detection.status(id), kindInfo: parts.kindInfo, keyLabels: parts.keyLabels, configDir: parts.configDir, ...(environment === undefined ? {} : { environment }), now });

  config.onReload((_next, before) => {
    detection.reload((id) => harnessValues(before.settings.harnesses, id));
    hooks.reload(before.settings);
    sources.reload();
    minute.wake();
  });

  return {
    harnesses,
    detection,
    sources,
    flow,
    reports,
    sessionCommands,
    roster,
    held,
    limits,
    config,
    minute,
    holder,
    lanes,
    resumes: sessionResumes(harnesses, store.sessions, (harness) => detection.resumeRefusal(harness), checkFolder),
    startup: () => {
      track('harnesses are being detected', () => detection.all());
      return recoverOnStartup({ hooks, work: store.work, starts, send, roster, reports });
    },
    start: () => {
      run.start();
      if (detectedEarly) void flow.send({ type: 'tick' });
      roster.start();
      minute.start();
      sources.start();
    },
    stop: () => {
      run.stop();
      flow.close();
      sources.stop();
      roster.stop();
      minute.stop();
    },
    /** Closes every harness and the holder, each even when one before it fails; throws the first failure after. */
    close: () => {
      const failures: unknown[] = [];

      for (const close of [...harnesses.all().map(([, harness]) => () => harness.close()), () => holder.close()]) {
        try {
          close();
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length > 0) {
        throw failures[0];
      }
    },
    removeHooks: () => hooks.removeForGood(),
    snapshot: () => buildSnapshot(store, snapshotInputs(), harnesses.all()),
    snapshotInputs,
  };
}

export interface AppOptions {
  home: string;
  sourcePlugins: readonly SourcePlugin[];
  codeHosts(sources: () => Record<string, SourceSettings>): readonly CodeHost[];
  /** The harnesses, link kinds and work item actions the composition root registers, which it gives its snapshot worker too. */
  contributions: Contributions;
  /** The folder holding settings.json; the Volant Code folder when left out. */
  configDir?: string;
  /** The plugins included with this install (`included/<build>` beside the server bundle); none when left out. */
  includedFolder?: string | null;
  log(line: string, level?: LogLevel): void;
  /** How long a session the server keeps stays idle before it is released (`--idle-release-ms`); 1 hour when left out. */
  idleReleaseMs?: number;
  /** Stubs for the OS, the clock and the holder, for tests. */
  deps?: Partial<Pick<ServiceParts, 'exec' | 'makeSource' | 'now' | 'osHome' | 'newSessionId' | 'holder' | 'deadlines'>>;
  /** Snapshot worker script; without it, the snapshot is built on the main thread. */
  snapshotWorker?: string;
  /** The script git runs from as a process of its own (`gitProcess`); without it, the server starts git itself. */
  gitScript?: string;
  /** What the server starts for the web page, such as the browser for a link; tests replace it. */
  launch?: Launcher;
  /** How this server posts to another environment's link routes; tests replace it. */
  linkPost?: LinkPost;
  /** The version this server was released as, when it was packed, the npm registry that has later ones and the tar that unpacks them; none for a build from source, which never checks. */
  release?: { version: string; released: number | null; registry: string; tar: string };
  /** This server's build (`buildOf`) and, for one from source, its checkout and commit. */
  build?: string;
  source?: BuildSource | null;
}

/**
 * The composition root: opens the store and the settings, builds and connects every service, the page's and the
 * control port's routes and the page port, starts them, and stops and closes them in turn.
 */
export async function createServerApp(options: AppOptions): Promise<ServerApp & { services: Services; store: Store; activity: Activity; routes: readonly RouteHandler[] }> {
  const volantFolder = volantFolderOf(options.home);
  const configDir = options.configDir ?? volantFolder;
  mkdirSync(configDir, { recursive: true });
  const { harnesses, linkKinds, workActions } = options.contributions;
  const database = join(volantFolder, 'volant.db');
  const newInstall = databaseVersion(database) === null;
  const project = projectPreflight({ configDir, database, harnesses, log: (line) => options.log(line) });
  const store = Store.open(database, project === undefined ? {} : { project });
  const activity = new Activity();
  // Whether each included plugin runs is this environment's own choice, kept in the store, not in settings.json, which environments share.
  const pluginOn = {
    get: (id: string): boolean | null => {
      const kept = store.pageState.pagePref(`plugin-on:${id}`);

      return kept === null ? null : kept === '1';
    },
    set: (id: string, on: boolean | null): void => (on === null ? store.pageState.dropPagePref(`plugin-on:${id}`) : store.pageState.setPagePref(`plugin-on:${id}`, on ? '1' : '0')),
  };
  const plugins = new PluginRegistry(options.home, undefined, options.sourcePlugins, findBash(), { folder: options.includedFolder ?? null, enabled: (id, defaultOn) => pluginOn.get(id) ?? defaultOn });
  const log = (line: string, level?: LogLevel) => options.log(labelSessions(line, workItemOfSession(store.sessions)), level);
  const recorded = () => store.work.defaultRepositories();
  const tools = reportTools();
  const config = await ConfigService.open({ configDir, harnesses, plugins, recorded, log });
  const settings = () => config.current().settings;

  setServerLanguage(settings().web.language);

  const codeHosts = options.codeHosts(() => settings().sources);
  const now = options.deps?.now ?? Date.now;
  const exec = options.deps?.exec ?? spawnExec;
  const windows = windowsDir(options.home);
  const environment = environmentIdentity({ store: store.environment, machineId: await readMachineId(exec), now: now(), log });
  // The first listener, so no poll or schedule of a file just loaded runs before each project's auto-start is right in the database.
  config.onReload((next, before) => {
    setServerLanguage(next.settings.web.language);
    for (const [key, { managedBy }] of Object.entries(next.settings.projects)) {
      const manager = before.settings.projects[key]?.managedBy?.id ?? environment.id;

      // Tickets underway on the environment that managed the project show here as new, so none starts by itself until the operator looks. Read from
      // the file loaded, since the environment that managed it can share the file and so write it first.
      if (managedBy?.id === environment.id && manager !== environment.id) store.pageState.setAutoStart(key, false);
    }

    store.pageState.importAutoStart(next.settings.projects);
  });
  store.pageState.importAutoStart(config.current().settings.projects);
  const secrets = pluginSecrets(store.pageState, environment.id);
  const gitRunner = options.gitScript === undefined ? { git: nodeGit, close: () => {} } : gitProcess(options.gitScript, log);
  const { git } = gitRunner;
  let services: Services;
  const results = new ChildResults({
    results: store.results,
    sessions: store.sessions,
    work: store.work,
    conversations: store.conversations,
    harnessLabel: (harness) => services.harnesses.get(harness)?.label ?? harness,
    message: (from, to, text) => conversation.sessionMessage(from, to, text),
    restarting: (session) => conversation.restarting(session),
    note: (sessionId, text) => conversation.sessionNote(sessionId, text),
    folder: join(volantFolder, 'results'),
    writeFile: (path, text) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
    now,
    later: (ms, check) => void setTimeout(check, ms).unref(),
    settle: (workItemId) => void services.flow.send({ type: 'children-settled', workItemId }),
    log,
  });

  if (options.idleReleaseMs !== undefined) {
    log(`Idle timeout: ${options.idleReleaseMs} ms`);
  }

  try {
    services = composeServices({
      home: options.home,
      environment: () => environment.id,
      harnesses,
      osHome: homedir(),
      env: process.env,
      configDir,
      config,
      store,
      exec,
      git,
      makeSource: (name, source) => plugins.makeSource(name, source, linkKinds),
      kindInfo: (kind) => plugins.kindInfo(kind),
      keyLabels: () => keyLabelsOf(plugins.current.all()),
      now,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
      newSessionId: () => randomUUID().slice(0, 8),
      reports: tools,
      linkKinds,
      log,
      activity,
      listed: (id, list) => seedModel({ configDir, harnesses, plugins: plugins.current, enabled: services.sources.enabled(), recorded: recorded(), loadNow: () => config.loadNow(), log }, id, list),
      changed: () => builder.schedule(),
      // Built on the main thread after the operation that made the change.
      changedNow: () => queueMicrotask(() => builder.publishNow()),
      artifactNamed: (workItemId, cwd, path) => conversation.artifactNamed(workItemId, cwd, path),
      sessionNote: (sessionId, text) => conversation.sessionNote(sessionId, text),
      sessionMessage: (from, to, text) => conversation.sessionMessage(from, to, text),
      resultOpened: (childId, parentId, messageId) => results.opened(childId, parentId, messageId),
      stoppedByParent: (childId) => results.stoppedByParent(childId),
      peers: { named: (name) => linkSender.named(name), sessionList: (id, project, deadline) => linkSender.sessionList(id, project, deadline), sessionMessage: (id, message, deadline) => linkSender.sessionMessage(id, message, deadline), sessionNew: (id, request, deadline) => linkSender.sessionNew(id, request, deadline) },
      remoteFolder: (project, typed) => {
        // The state as it is now, not a worker build that may predate a work item done or a repository removed.
        const { repos, workItems } = builder.current().snapshot;
        // No git call: the link request answers within the sender's deadline, so a worktree counts while its folder exists.
        const roots = folderRootsOf([], { repos: repos.filter((repo) => repo.project === undefined || repo.project === project), workItems: workItems.filter((item) => item.ticket.project === project) }, (path) => canonicalFolder(path) !== null);

        return remoteNewFolder(typed, roots, project);
      },
      ...(options.idleReleaseMs === undefined ? {} : { idleReleaseMs: options.idleReleaseMs }),
      ...options.deps,
    });
  } catch (error) {
    // Nothing started yet holds the store: the harnesses built before the failure are closed.
    store.close();
    throw error;
  }

  const { flow, held, sources } = services;
  const registered = services.harnesses;
  const defect = harnessDefects(log);
  const harnessView = (session: Session) => sessionViewOf(registered.all(), session, defect);
  const launch = options.launch ?? launcher();
  const address = new PageAddress(() => settings().web.port);
  const pagePort = async () => (Number(new URL(await address.url()).port) === settings().web.port ? settings().web.port : null);
  const remote = new RemoteAccessReader({ exec, log, port: pagePort });

  /** The pages the browser extension serves besides the one it reaches: this computer's at its tailnet name and its paired environments'. */
  const extensionPages = (): string[] => {
    const own = remote.ownAddress();

    return [...(own === null ? [] : [own]), ...store.link.pairs(environment.id).map((pair) => `https://${pair.machine}`)];
  };
  const letExtensionPages = (): void => {
    const pages = extensionPages();

    try {
      if (letPages(join(volantFolder, 'web'), pages)) {
        log(`browser extension: lets ${pages.join(', ') || 'only the pages on this computer'} reach the extension; reload the extension in chrome://extensions`);
      }
    } catch (error) {
      log(`browser extension: could not name the pages that reach the extension: ${(error as Error).message}`, 'warn');
    }
  };

  // A Tailscale that stops answering takes this computer's page from no extension.
  remote.onChange(() => {
    if (remote.ownAddress() !== null) {
      letExtensionPages();
    }
  });

  /** A pairing began or ended, or a notice between environments changed. */
  const linkChanged = (): void => {
    letExtensionPages();
    builder.schedule();
  };
  // Each window sees only its own work item; views are built off the main thread and published whole.
  const scopes = new PageScopes({
    // Each page shows the projects it chose; what a route names is checked against them.
    projects: {
      keys: () => Object.keys(settings().projects),
      ticket: (ticketId) => store.work.ticket(ticketId)?.project ?? null,
      session: (sessionId) => store.sessions.session(sessionId)?.workItemId ?? null,
      source: (name) => settings().sources[name]?.project ?? null,
    },
    store: {
      workItem: (id) => store.work.workItem(id),
      ticket: (id) => store.work.ticket(id),
      sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId),
      worktreesFor: (ticketId) => store.work.worktreesFor(ticketId),
      worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick,
    },
    repliable: (sessionId) => conversation.repliable(sessionId),
  });
  // The bell's notices' first times and dismissals, and the one-time notices.
  // The page's events, which every feature sends through.
  const pageEvents = new PageEvents({ isPage: (key) => scopes.isPage(key), now });
  const notices = new Notices({ now, ...keptDismissals(store.pageState), pages: () => pageEvents.pages(), signIn: (key) => scopes.signInOf(key), send: (key, notice) => pageEvents.notify(key, NOTICE, { notice }) });
  // The link between environments: the projects this environment manages, its pairings with other environments and the notices it sends
  // the environments that manage its other projects.
  const managed = (): string[] => {
    const { projects } = settings();

    return Object.keys(projects).filter((key) => managesProject(projects, key, environment.id));
  };
  const linkAccess = new LinkAccess(store.link, () => environment.id, now);
  // The page's sign-ins, which auto pairing's relayed codes and its hourly device check also reach; the router ends their open pages.
  const pageAccess = newPageAccess({ access: store.access, now, scopes, pageEvents });
  let endSignIn: (signIn: string) => void = () => {};
  const linkSender = new LinkSender({ store: store.link, environment: () => environment.id, projects: () => settings().projects, now, log, changed: linkChanged, track: (work) => activity.run('notices are being sent', work), ...(options.linkPost === undefined ? {} : { post: options.linkPost }) });
  const linkDevices = new LinkDevices({
    access: pageAccess,
    ask: (id, ids) => linkSender.devices(id, ids),
    endSignIn: (signIn) => endSignIn(signIn),
    log,
    track: (work) => activity.run('relayed devices are being checked', work),
  });
  // The machine name of a paired environment that relayed sign-ins here; null once the pairing is gone.
  const relayedBy = (id: string): string | null => {
    const pair = store.link.pair(environment.id, id);

    return pair === null ? null : shortName(pair.machine);
  };
  const link = linkRoutes({
    access: linkAccess,
    environment: () => environment.id,
    remote: () => remote.current(),
    whois: keptWhois((address) => tailscaleWhois(exec, tailscaleCli(), address), now),
    managed,
    sourceProject: (name) => settings().sources[name]?.project ?? null,
    operations: store.operations,
    withAssignment: (url, apply) => sources.withAssignment(url, apply),
    claim: (event, done) => flow.send(event, (result) => done(result.notice!)).notice!,
    transaction: (fn) => store.transaction(fn),
    now,
    pageAccess: () => pageAccess,
    autoPair: () => settings().web.autoPair,
    changed: linkChanged,
    paired: (id) => toOwnPages({ access: store.access, scopes, pageEvents })(ENVIRONMENT_PAIRED, { id }),
    installPlugin: (id, release) => releases.installPin(id, release),
    pluginMessage: (id, machine, data) => pluginHost.receive(id, machine, data),
    sessionList: (project) => services.sessionCommands.peerList(project),
    sessionMessage: (peer, machine, input) => services.sessionCommands.peerMessage(peer, machine, input),
    sessionNew: (peer, machine, input) => (settings().projects[input.project] === undefined ? { refused: t('access.projectNotHere.error', { project: input.project }) } : services.sessionCommands.peerNew(peer, machine, input)),
    machineName: (peer) => linkSender.machineName(peer),
    log: (line) => log(line),
  });
  // The shown pull requests' and issues' states, which color their links; read after each build and every minute while a page is open.
  const linkStates = new LinkStates({
    codeHosts,
    shown: () => [...new Set(views().model.groups.flatMap((group) => group.rows.flatMap((row) => row.links.filter((link) => link.kind !== 'url').map((link) => linkKey(linkKinds, link.url)))))],
    active: () => pageEvents.pages().length > 0,
    changed: () => builder.schedule(),
    now,
    log,
  });
  const builder = new SnapshotBuilder({
    inputs: () => ({ ...services.snapshotInputs(), linkStates: linkStates.entries(), link: linkSender.reports(), update: updates?.notice() ?? null, pluginNotices: pluginHost.notices() }),
    defect,
    inThread: (inputs) => {
      const snapshot = buildSnapshot(store, inputs, registered.all(), defect);

      return { snapshot, model: readModel(snapshot, inputs.now, windows, linkKinds, workActions) };
    },
    // A finished build: windows bound to a new work item start from empty, every stream gets the new views, and needs-you alerts are raised.
    onBuilt: (built) => {
      // A held message whose session a newer one replaced, or whose work item is done, is dropped before the views are sent.
      services.sessionCommands.sweep();
      conversation.scopesChanged(scopes.update(built.snapshot));
      conversation.sessionsChanged();
      notices.observe(built.model.notices);
      notices.announce(built.model.info);
      alerts.published(built.snapshot);
      groupOnReady(built.snapshot);
      void linkStates.refresh();
    },
    worker: options.snapshotWorker === undefined ? null : { script: options.snapshotWorker, data: { kind: 'snapshot', db: join(volantFolder, 'volant.db'), windows } },
    now,
    log,
  });
  const updates = options.release === undefined ? null : new Updates({ ...options.release, home: options.home, enabled: () => settings().updates.check, exec, changed: () => builder.schedule(), now, log });

  config.onReload(() => void updates?.checkDue());

  const alerts = new NeedsAlerts({ projectsOf: (key) => scopes.projectsOf(key), pageEvents });
  // The ignored folders the Changes tree's Explore shows, and the file view reads.
  const explorer: ExplorerDeps = {
    volantFolder,
    store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), explorerFolders: (root) => store.pageState.explorerFolders(root), addExplorerFolder: (root, path, at) => store.pageState.addExplorerFolder(root, path, at) },
    settings,
    git,
    now,
  };
  // Where a read's bases come from: a work item's view of a worktree, and the repository's in Settings.
  const baseSources = { stored: (workItemId: number) => store.pageState.worktreeView(workItemId).bases, repository: (folder: string) => repositories.repoBase(folder) };
  const intentGroups = new IntentGroups({
    git,
    store: store.pageState,
    call: (input) => triageCall({ settings, harnesses: registered, detection: services.detection, cwd: volantFolder }, 'grouping', input),
    title: (id) => {
      const item = store.work.workItem(id);

      return item == null ? null : (item.name ?? store.work.ticket(item.ticketId)?.title ?? null);
    },
    changed: (workItemId, worktree) => scopes.listing(workItemId).forEach((key) => pageEvents.notify(key, INTENTS, { workItemId, worktree })),
    now,
    log,
  });
  // A work item entering Ready for review on a playbook with Group changes when ready for review groups the range its Changes tab shows first.
  // Its newest worktree whose folder is there, as the tabs show, else its session's folder.
  const groupOnReady = (snapshot: Snapshot): void =>
    intentGroups.reviewed(
      snapshot.workItems.filter((item) => groupOf(item) === 'review').map((item) => ({ workItemId: item.id, folder: item.worktrees.find((one) => existsSync(one.path))?.path ?? item.sessions.at(-1)?.cwd ?? null, groupChanges: taskPlaybook(config.current().playbooks, item.playbook)?.groupChanges === true })),
      (workItemId, folder) => itemBases(baseSources, { workItemId, folder }),
    );
  const pageChanges = new PageChanges({
    git,
    folders: (scope) => explorerFolders(explorer, scope),
    grouped: (workItemId, folder, read) => intentGroups.summary(workItemId, folder, read),
    viewed: { list: (workItemId, worktree, range) => store.pageState.viewedFiles(workItemId, worktree, range), set: (workItemId, worktree, range, path, hash) => store.pageState.setViewedFile(workItemId, worktree, path, hash, now(), range) },
    viewedChanged: (workItemId, from, payload) => scopes.listing(workItemId, from).forEach((key) => pageEvents.notify(key, VIEWED, { workItemId, ...payload })),
  });
  const pageStack = new PageStack({ git, codeHosts, pullLink: (workItemId) => pullLinkOf(linkKinds, store.work, workItemId), workItemAt: (path) => {
      const use = store.work.workItemsAtWorktrees([path]).get(path);

      return use === undefined ? null : { id: use.id, title: use.title };
    },
  });
  const pageTree = new PageTree({ git, folders: (scope) => explorerFolders(explorer, scope) });
  // The worktree browser's bound, Settings › Repositories, listed again after a change of Settings; each worktree's status, shared by every page.
  const repositories = new Repositories({ git, repos: () => settings().repos, now });
  const pageWorktrees = new PageWorktrees({
    status: new WorktreeStatus({ git, now }),
    repositories,
    pageState: store.pageState,
    operations: store.operations,
    transaction: (run) => store.transaction(run),
    actor: (key) => scopes.signInOf(key),
    isPage: (key) => scopes.isPage(key),
    picked: (workItemId, path) => void scopes.picked(workItemId, path),
    chosen: (workItemId, from, payload) => scopes.listing(workItemId, from).forEach((key) => pageEvents.notify(key, WORKTREE_PICK, { workItemId, ...payload })),
    workItemsAt: (paths) => store.work.workItemsAtWorktrees(paths),
    openCode: async (folder) => {
      const failed = await launch.openCode({ name: '', title: '', folders: [folder], file: null });

      if (failed !== undefined) {
        throw new Error(failed.message);
      }
    },
    now,
  });
  const pageConsole = new PageConsole({
    isPage: (key) => scopes.isPage(key),
    scope: (key) => scopes.scope(key),
    session: (id) => store.sessions.session(id),
    harnessView,
    view: (session, handlers) => held.view(session, handlers),
    reserve: (sessionId, start) => held.reserve(sessionId, start, 'send'),
    write: (session, data) => held.write(session, data, true),
    size: (session, cols, rows) => held.size(session, cols, rows),
    log,
  });
  const titles = conversationTitles(store.work, (event) => flow.send(event));
  const input = { reserve: (sessionId: string, start: string | null, kind: 'send' | 'answer') => held.reserve(sessionId, start, kind), write: (session: string, data: string, ifRev?: number) => held.write(session, data, false, ifRev), cannotType: () => held.cannotType() };
  const views = () => builder.views();
  const doneSearch = new DoneSearch(registered.all(), linkKinds, workActions);
  // What a page that names no project sees, as `PAGE_LIST` reads it: the first project, or the work of none while settings name none.
  const firstProject = (): string[] => (Object.keys(settings().projects).length === 0 ? [''] : Object.keys(settings().projects).slice(0, 1));
  // The page's list, as `PAGE_LIST` answers it and the list stream sends it.
  const listNow = () =>
    pageList(views().model, views().snapshot, (item) => questions.waiting(item));
  const questions = new Questions({
    index: questionIndex(store),
    conversations: store.conversations,
    sessions: store.sessions,
    operations: store.operations,
    transaction: (run) => store.transaction(run),
    pageScopes: scopes,
    pageEvents,
    harnessView,
    actor: (key) => scopes.signInOf(key),
    now,
    listChanged: () => listStream.changed(),
    gone: (sessionId) => conversation.gone(sessionId),
    // A dismissal can leave a session waiting on questions with none open.
    questionsSettled: (sessionId) => flow.questionsSettled(sessionId),
  });
  const projectAutoStart = (project: string): boolean => store.pageState.autoStart(project);
  const listStream = new PageListStream(pageEvents, {
    list: listNow,
    header: (shown) => pageHeader(views().model, views().snapshot, notices.header(views().model.notices), settings(), shown, projectAutoStart),
    projects: (groups) => projectCatalog(settings(), groups, projectAutoStart),
    projectsOf: (key) => scopes.projectsOf(key),
    isPage: (key) => scopes.isPage(key),
  });
  const conversation: ConversationService = new ConversationService({
    activity,
    results,
    adapters: (changed, sink, sessionLog, delivery) =>
      new Map(
        registered.all().map(([id, kind]) => [
          id,
          kind.conversation({ store, changed, sink, sessionLog, screen: (session, scrollback) => held.screen(session, scrollback), input, now, newId: randomUUID, harnessTitle: titles.harnessTitle, viewChanged: (calls) => conversation.sessionsChanged(calls), permissionEnded: (sessionId, request, end) => conversation.permissionEnded(sessionId, request, end), delivery, undelivered: (id, error) => conversation.undelivered(id, error), modelSwitched: (sessionId, launchId, to, resolved) => { flow.send({ type: 'model-switched', sessionId, launchId, to, resolved }); conversation.sessionsChanged(); }, log }),
        ]),
      ),
    conversations: store.conversations,
    sessions: store.sessions,
    work: store.work,
    pageScopes: scopes,
    pageEvents,
    questions,
    volantFolder,
    artifactTagged: (cwd, real) => {
      void learnExplorerFolder(explorer, cwd, real).then(
        (learned) => learned && log(`explorer: learned the ignored folder of ${real}`),
        (error: unknown) => log(`explorer: could not learn the folder of ${real}: ${String(error)}`, 'debug'),
      );
    },
    titles: new Map(registered.all().flatMap(([id, kind]) => (kind.titles === undefined ? [] : [[id, kind.titles] as const]))),
    input,
    now,
    newId: randomUUID,
    resume: services.resumes.message,
    pick: (workItemId, sessionId) => flow.pickSession(workItemId, sessionId),
    promptUnsent: (event) => void flow.send({ type: 'prompt-unsent', ...event }),
    ending: (sessionId) => (services.lanes.pending(sessionId, ENDS) ? services.lanes.enter(sessionId, 'send').then((hold) => hold.release()) : null),
    harnessView,
    models: (harness) => ({ label: registered.get(harness)?.label ?? harness, list: services.detection.modelList(harness) }),
    permissionModes: (session) => registered.get(session.harness)?.settings.permissionModes,
    recordPermissionMode: (sessionId, permissionMode) => store.sessions.updateSession(sessionId, { permissionMode }),
    restart: (sessionId, launchId, to, mode, consent, recheck) =>
      modes.restart(sessionId, consent, recheck, () => {
        if (to !== null) flow.send({ type: 'model-switched', sessionId, launchId, to, resolved: null });
      }, mode ?? undefined),
    record: (sessionId, launchId, to) => {
      flow.send({ type: 'model-switched', sessionId, launchId, to, resolved: null });
    },
    resuming: (sessionId) => services.lanes.resuming(sessionId),
    listChanged: () => listStream.changed(),
    stateAdded: () => builder.schedule(),
    commandFolders: async (session) => {
      const item = store.work.workItem(session.workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);
      const entry = await repositories.repoEntry(session.cwd);
      const project = entry?.project ?? ticket?.project;

      return [entry?.commandFolder, project === undefined ? undefined : settings().projects[project]?.commandFolder].filter((folder) => folder !== undefined);
    },
    serverRequests: (session) => services.sessionCommands.serverRequests(session),
    messageAdded: titles.messageAdded,
    log,
  });
  const modes = new ModeSwitch({
    session: (id) => store.sessions.session(id),
    harness: (session) => registered.get(session.harness),
    harnessView,
    harnessRefusal: (harness) => services.detection.resumeRefusal(harness),
    lanes: services.lanes,
    step: (sessionId, step) => flow.send({ type: 'mode-switch', sessionId, step }).refused,
    sessionsChanged: () => conversation.sessionsChanged(),
    log,
  });
  // Every harness and its adapter must have the members its declared modes need before the server takes a request or starts a timer.
  const refused = harnessModesRefusal(registered.all(), (harness) => conversation.adapterOf(harness));

  if (refused !== null) {
    // The refusal stays the error the server reports.
    await closeEach([() => conversation.stop(), () => services.close(), () => builder.close(), () => gitRunner.close(), () => store.close()], (error) => log(`server: could not close after the refusal: ${String(error)}`, 'warn'));
    throw new Error(refused);
  }

  pageEvents.register(questions);
  // Each stream's `hello` names this environment, so a page keeps its work items under its ID, gives its icon, and lists the environments it
  // is paired with, which its own page also reaches; its `127.0.0.1` page reaches none of them and links its tailnet page in their place.
  pageEvents.register({
    hello: () => {
      const address = remote.ownAddress();

      return { environment: environment.id, icon: store.environment.icon(), paired: linkSender.paired().map((one) => ({ id: one.environment, address: `https://${one.machine}` })), ...(address === null ? {} : { address }) };
    },
  });
  // The plugins' server code, made again as their keys change; each stream's `hello` lists their slots.
  // Volant Code's own memory, which plugins read (the load meter): the terminal host's last read, and its live sessions' process trees.
  const usage = {
    holder: () => services.holder.connected()?.memoryBytes ?? null,
    sessions: () => {
      const live = services.held.sessions().filter((one) => one.exitedAt === null && one.memoryBytes !== null);

      // A session's Console terminal is its own terminal but not another session.
      return { bytes: live.reduce((sum, one) => sum + one.memoryBytes!, 0), count: new Set(live.map((one) => one.session)).size };
    },
  };
  let started: () => void = () => {};
  const up = new Promise<void>((resolve) => (started = resolve));
  const pluginHost = new PluginHost({ log, workItems: (projects) => pluginWorkItems(views().snapshot, projects), events: pageEvents, usage, secret: secrets.get, server: { home: options.home, source: options.source ?? null, build: options.build ?? 'unknown', installedBuild: installedBuild(serverBundlePath(options.home)) },
    sendToEnvironments: (id, data) => Promise.all(linkSender.paired().map(async ({ environment: peer }) => ({ machine: linkSender.machineName(peer), error: await linkSender.pluginMessage(peer, id, data) }))),
    up,
    run: (label, work) => activity.run(label, work),
    noticesChanged: () => builder.schedule(),
  });
  // Settings › Plugins' Save and Reload answer once the plugins the file names are imported and running.
  // settings.json's `plugins` as the file holds it, so an entry the parser leaves out for a typo is not taken for a removal.
  const pluginsNamed = (): unknown => {
    const value = readSettingsFile(configDir).value;

    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value['plugins'] : undefined;
  };
  // A release whose pin a save took out goes from this computer.
  const activatePlugins = async (rebuilt = false): Promise<string | null> => {
    const refused = await config.reloadNow(rebuilt);

    await pluginHost.sync(plugins.current);
    if (refused === null) pruneInstalls(options.home, pluginsNamed());
    return refused;
  };
  // A plugin's page module, `plugin/<id>.mjs`, for the signed-in page that imports it.
  const pluginPage = (name: string) => {
    const id = /^plugin\/([a-z0-9][a-z0-9-]*)\.mjs$/.exec(name)?.[1];

    return id === undefined ? null : pluginPageFile(plugins.current, pluginHost, id);
  };
  const pluginEntry = (id: string): Record<string, unknown> | undefined => {
    const named = (pluginsNamed() as Record<string, unknown> | undefined)?.[id];

    return typeof named === 'object' && named !== null && !Array.isArray(named) ? (named as Record<string, unknown>) : undefined;
  };
  const pluginIndex = new PluginIndex(exec, now);
  const releases = new PluginReleases({
    home: options.home,
    exec,
    entry: pluginEntry,
    writeEntry: pluginEntryWriter({ configDir, harnesses, plugins, enabled: () => sources.enabled(), recorded }),
    activate: () => activatePlugins(),
    includes: (id) => plugins.includes(id),
    failure: (id) => pluginFailure(plugins.current, pluginHost, id),
    // "Also update my other environments": every paired environment at once, each answering for itself.
    others: (id, pin) => Promise.all(linkSender.paired().map(async ({ environment: peer, machine }) => ({ machine: shortName(machine), ...(await linkSender.installPlugin(peer, id, pin)) }))),
    index: pluginIndex,
    now,
  });

  // Each page hears of the plugins once they are made again, so a plugin added, removed or fixed shows without a reload.
  config.onReload(() => void pluginHost.sync(plugins.current).then(() => pageEvents.pages().forEach((key) => pageEvents.notify(key, PLUGINS, { plugins: pluginSlots(plugins.current, pluginHost) }))));
  // The short host name names the page's own environment on a loopback address, as in the load meter.
  const build = buildShown({ release: options.release ?? null, source: options.source ?? null, build: options.build ?? 'unknown' });

  pageEvents.register({ hello: () => ({ plugins: pluginSlots(plugins.current, pluginHost), host: shortName(hostname()), ...build }) });
  pageEvents.register(pluginHost);
  const setupOffer = new SetupOffer(store.pageState, pageEvents, config.current(), newInstall);

  config.onReload((next) => setupOffer.reloaded(next));
  const tabChoice = new TabChoice(pageEvents, scopes, store.pageState);
  // Each color scheme's background image in the Volant Code folder, which every page shows in that scheme; each change reaches every page with
  // its view settings.
  const background = backgroundImages(volantFolder, () => pageSettings.viewsChanged(), log);
  // The themes each scheme shows, from the themes folder beside settings.json or the bundled ones.
  const appearance = new Appearance(join(configDir, 'themes'), () => settings().web.appearance.theme);
  const pageSettings = new PageSettings(pageEvents, () => settings().web, () => backgroundVersions(background), () => appearance.current());

  config.onReload((next) => {
    remote.read(next.settings.web);
    pageSettings.reloaded();
    repositories.invalidate();
  });
  remote.read(settings().web);
  flow.setConversationReader({ read: (sessionIds) => conversation.readNow(sessionIds), catchUp: (sessionId) => conversation.catchUp(sessionId), continueAfterLimit: (sessionId, text, guard) => conversation.continueAfterLimit(sessionId, text, guard), dispatch: (messageId) => conversation.dispatch(messageId), refusesTyped: (session) => conversation.refusesTyped(session) });

  config.start();
  await pluginHost.sync(plugins.current);
  await services.startup();
  services.start();
  linkStates.start();
  conversation.start();
  linkSender.start();
  linkDevices.start();
  updates?.start();

  // How a command that starts a session shows it on the page that sent it.
  const pageShows = {
    show: (key: string, workItemId: number): void => {
      scopes.select(key, workItemId);
      conversation.scopesChanged([key]);
    },
    shown: (key: string): string | null => {
      const scope = scopes.scope(key);

      return scope === null ? null : `${scope.workItemId ?? ''} ${scope.earlier === true ? (scope.sessionId ?? '') : ''}`;
    },
    workItemChanged: (): void => conversation.workItemChanged(),
  };

  const startHarnesses = () => registered.all().map(([id, { label, modes, settings: declared }]) => ({ id, label, switches: modes.run === 'switch', permissionModes: declared.permissionModes }));
  const skillSessions: SkillSessionDeps = {
    harnesses: startHarnesses,
    project: (key) => scopes.projectsOf(key)[0] ?? null,
    operations: store.operations,
    actor: (key) => scopes.signInOf(key),
    now,
    newStandalone: flowWork(flow).newStandalone,
    ...pageShows,
    skillsFolder: options.includedFolder == null ? null : join(options.includedFolder, 'skills'),
    configDir,
    notReady: (harness) => services.detection.reason(harness),
  };

  const setAutoStart = autoStartSetter({
    configDir, harnesses, plugins, config: () => config.current(), enabled: () => sources.enabled(), recorded, store,
    changed: () => {
      builder.schedule();
      listStream.changed();
      pageSettings.fileChanged();
    },
  });

  // The routes the web page posts as page commands and the control port's, each declared beside its handler.
  const routes: RouteHandler[] = [
    ...settingsRoutes({
      git,
      configDir,
      harnesses,
      plugins,
      config: () => config.current(),
      enabled: () => sources.enabled(),
      recorded,
      snapshot: () => services.snapshot(),
      environment: async () => ({ id: environment.id, address: remote.ownAddress(), unserved: await remote.unserved(), copiedFrom: environment.copiedFrom, os: `${hostPlatform() === 'win32' ? version() : type()} ${release()} · ${arch()}`, ...(updates === null ? {} : { update: updates.info() }) }),
      setIcon: (icon) => store.environment.setIcon(icon),
      rename: { store, loadNow: () => config.loadNow(), environment: () => environment.id },
      pluginInfos: () => pluginInfos(plugins.current, pluginHost, secrets),
      themes: () => ({ themes: appearance.list(), themesFolder: appearance.folder }),
      activate: () => activatePlugins(),
      setAutoStart,
    }),
    ...setupRoutes(skillSessions, setupOffer),
    ...draftRoutes({ reloadPlugins: () => activatePlugins(true), pluginFailure: (id) => pluginFailure(plugins.current, pluginHost, id), configDir, harnesses, plugins, enabled: () => sources.enabled(), recorded, git, activate: () => activatePlugins(), currentTickets: (name, kind) => (settings().sources[name]?.kind === kind ? store.work.currentTickets(name) : []), makeSource: options.deps?.makeSource ?? ((name, source) => plugins.makeSource(name, source, linkKinds)) }),
    ...tailscaleRoutes({
      exec,
      cli: remote.cli,
      port: pagePort,
      turnOn: async () => (await tailscaleTurnOn({ configDir, harnesses, plugins, enabled: () => sources.enabled(), recorded })()) ?? (await activatePlugins()) ?? remote.refresh(settings().web),
    }),
    ...themeRoutes(appearance, () => pageSettings.fileChanged(), () => findVsCodeThemes(homedir(), process.env)),
    ...pluginRoutes({ plugins: () => plugins.current, host: pluginHost, projectsOf: (key) => scopes.projectsOf(key), home: options.home, reload: () => activatePlugins(true), activate: () => activatePlugins(), includes: (id) => plugins.includes(id), enabled: pluginOn, secrets, repositories: { get: () => pluginRepositoriesOf(configDir), set: pluginRepositoriesWriter({ configDir, harnesses, plugins, enabled: () => sources.enabled(), recorded }) }, releases, index: pluginIndex, environments: () => linkSender.paired().map(({ machine }) => shortName(machine)) }),
    ...listHeaderRoutes({ sources, setAutoStart, notices, doneSearch, store, views, snapshotInputs: () => services.snapshotInputs(), windows, pageList: () => rowsOf(listNow(), firstProject()), projectsOf: (key) => scopes.projectsOf(key), sourcesChanged: () => pageSettings.fileChanged(), noticesChanged: () => listStream.changed() }),
    ...harnessListRoutes(registered, () => config.current(), services.detection),
    ...harnessStatusRoutes(services.detection),
    ...linkCommands({
      access: linkAccess,
      sender: linkSender,
      remote: () => remote.current(),
      unserved: () => remote.unserved(),
      signInOf: (key) => scopes.signInOf(key),
      relayedThrough: (signIn) => {
        const via = store.access.pageSession(signIn)?.via ?? null;

        return via === null ? null : (relayedBy(via.environment) ?? t('access.environment.label', { environment: via.environment }));
      },
    }),
    ...newSessionRoutes({
      harnesses: startHarnesses,
      folderRoots: (project) => {
        const { repos, workItems } = views().snapshot;

        return folderRootsOf(store.pageState.recentFolders(project), { repos: repos.filter((repo) => repo.project === undefined || repo.project === project), workItems: workItems.filter((item) => item.ticket.project === project) });
      },
      project: (key) => scopes.projectsOf(key)[0] ?? null,
      computerPlaces: computerPlaces(),
      rememberFolder: (project, folder) => store.pageState.rememberFolders(project, [folder], sameSessionFolder),
      operations: store.operations,
      actor: (key) => scopes.signInOf(key),
      now,
      ...flowWork(flow),
      ...pageShows,
    }),
    ...startTicketRoutes({
      settings,
      environment: () => environment.id,
      withLookup: (source, url, apply) => sources.withLookup(source, url, apply),
      ticketByUrl: (url) => store.work.ticketByUrl(url),
      send: (event, done) => flow.send(event, done),
      enqueue: (fields) => void linkSender.enqueue(fields),
      sent: () => void linkSender.send(),
      operations: store.operations,
      actor: (key) => scopes.signInOf(key),
      now,
    }),
    ...startDraftRoutes({
      config: () => config.current(),
      workItem: (id) => store.work.workItem(id),
      ticket: (id) => store.work.ticket(id),
      triage: (workItemId) => store.work.triagesFor(workItemId).filter((entry) => entry.playbook !== null).at(-1) ?? null,
      poolTriage: (ticketId) => store.work.poolTriages(ticketId).filter((entry) => entry.playbook !== null).at(-1) ?? null,
      links: (ticketId) => store.work.linksFor(ticketId),
    }),
    ...handoffRoutes({
      handoffs: new Handoffs({
        sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId),
        harnesses: registered,
        installed: () => installedHarnesses(registered, () => config.current(), (id) => startAllowed(services.detection.status(id), 'continue'), (id) => services.detection.modelList(id)),
        start: (workItemId, prompt, harness, model, made, carried, { mode, ...levels }) => flow.startItemSession(workItemId, prompt, harness, { id: model }, made, carried, mode, levels),
        artifactsDir: (cwd, workItemId) => artifactsDir(cwd, workItemId, settings().sessions.artifactsFolder, volantFolder),
        conversationRevision: (sessionId) => store.conversations.conversationRevision(sessionId),
        now,
      }),
      operations: store.operations,
      actor: (key) => scopes.signInOf(key),
      now,
      ...pageShows,
    }),
    ...conversationRoutes(conversation),
    ...subagentRoutes({ sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), harness: (id) => registered.get(id) }),
    ...backgroundRoutes(background),
    ...questionRoutes(questions),
    pageUploadRoute({ session: (id) => store.sessions.session(id), refusesMessages: (session) => conversation.refusesMessages(session), now }),
    pageResumeRoute({ session: (id) => store.sessions.session(id), resume: services.resumes.page, sessionsChanged: () => conversation.sessionsChanged() }),
    pageSessionStopRoute((workItemId, sessionId) => flow.send({ type: 'stop', workItemId, sessionId }).refused),
    interruptRoute((scope) => conversation.interrupt(scope), { operations: store.operations, actor: (key) => scopes.signInOf(key), now }),
    ...permissionAnswerRoutes(
      new PermissionAnswers({
        session: (id) => store.sessions.session(id),
        adapter: (session) => conversation.adapter(session),
        input,
        // A page with no sign-in is one on this computer.
        device: (key) => {
          const signIn = scopes.signInOf(key);

          const device = signIn === null ? null : store.access.pageSession(signIn);

          return device === null ? t('access.thisComputer.label') : deviceName(device, t('settings.device.unnamed.label'));
        },
        changed: () => conversation.sessionsChanged(),
        log,
      }),
      { operations: store.operations, actor: (key) => scopes.signInOf(key), now },
    ),
    ...pagePromptRoutes(
      new PagePrompts({ session: (id) => store.sessions.session(id), harnessView, prompts: (session) => conversation.prompts(session), input, now, log }),
    ),
    selectRoute(scopes, (keys) => conversation.scopesChanged(keys)),
    projectsRoute(scopes, (keys) => conversation.scopesChanged(keys)),
    pickerFilesRoute(),
    tabChoiceRoute(tabChoice),
    ticketHistoryRoute({
      history: (ticketId) => store.ticketHistory(ticketId),
      now,
      harnessView,
      harnesses: () => registered.all().map(([id, { label }]) => ({ id, label })),
      keyLabels: () => keyLabelsOf(plugins.current.all()),
      reports: tools,
    }),
    consoleRoute(pageConsole),
    // A row command is checked against the state as it is now, not the last build the page was sent.
    ...workItemActionRoutes(listedRowCommands({ views: (target) => doneSearch.listFor(builder.current(), target, store, services.snapshotInputs(), windows), workActions, send: (event) => flow.send(event).refused, launch, windows, log })),
    ...heldRoutes({ held, buildNow: () => builder.buildNow(), current: () => builder.current(), stopRefusal: (key, sessionId) => scopes.projectRefusal(key, { session: 'id' }, { id: sessionId })?.body.error ?? null }),
    ...updateRoutes(updates, activity),
    ...changeRoutes(pageChanges, pageStack, pageTree, (wt, context) => pageWorktrees.target(wt, context), baseSources, intentGroups),
    ...worktreeRoutes(pageWorktrees),
    ...localFileRoutes(pageLocalFiles({ store, settings, harnessRoots: (session) => harnessRoots(registered, session), volantFolder, artifactAt: (scope, real) => conversation.pageArtifactAt(scope, real), uploads: UPLOADS })),
    serverLogRoute((lines, name) => readLog(volantFolder, name, lines)),
    ...pageLogRoutes((line, level) => log(line, level), now),
    ...reportRoutes({ reports: services.reports, tools, activity, sessions: store.sessions, harnesses: registered }),
    ...sessionCommandRoutes(services.sessionCommands, activity),
    ...messageApprovalRoutes(services.sessionCommands, { operations: store.operations, actor: (key) => scopes.signInOf(key), now }),
  ];

  return {
    services,
    store,
    routes,
    activity,
    ...pageApp({
      access: store.access,
      pageAccess,
      relayedBy,
      attachEndSignIn: (end) => (endSignIn = end),
      link, environment: () => environment.id, icon: () => store.environment.icon(), now, remote, address, scopes, notices, pageEvents, conversation, pageConsole, asset: (name) => (name === 'index.html' ? withLanguage(withAppearance(pageAsset(name, volantFolder), appearance), settings().web.language, options.release === undefined) : (appearance.asset(name) ?? pluginPage(name) ?? pageAsset(name, volantFolder))), volantFolder, extensionPages, iframeEnabled: () => settings().web.iframeBrowser }),
    pagePort: () => settings().web.port,
    extensionRoutes: extensionReads({ work: store.work, model: () => views().model, iframeEnabled: () => settings().web.iframeBrowser, pageUrl: () => address.url(), ownAddress: () => remote.ownAddress(), now }),
    started,
    busy: () => store.sessions.activeSessions().length > 0,
    pause: () => activity.pause(),
    // Stops admitting operations, stops the timers and watchers, waits for the running operations, conversation reads among them, and the
    // read-model worker, then closes the store, so no operation reads or writes it closed. The conversation
    // service stops after the operations, so a message being typed meanwhile gets its outcome.
    close: async () => {
      activity.pause();
      config.stop();
      services.stop();
      linkStates.stop();
      updates?.stop();
      void linkSender.stop();
      void linkDevices.stop();
      remote.stop();

      await closeWhenQuiet({
        quiet: activity.settled().then(() => {
          questions.stop();
          return conversation.stop();
        }),
        release: async () => {
          await intentGroups.close();
          await pluginHost.stop();
          pageConsole.close();
          services.close();
          await builder.close();
          gitRunner.close();
        },
        closeStore: () => store.close(),
        busy: () => activity.pause().busy,
        log,
      });
    },
    stopForGood: () => services.removeHooks(),
  };
}
