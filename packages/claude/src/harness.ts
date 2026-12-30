import { t } from '@volant/shared/language/serverTexts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Exec, ModeSupport, HarnessEvent, HarnessDeclaration, HarnessValues, Reconciled, SessionLaunch, SessionOps, SessionRunner, StopTarget, HarnessContribution, HarnessPorts, HarnessRuntime } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import { entriesAfter } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { HeldResume } from './sessions/heldResume.js';
import type { HeldResumePorts } from './sessions/heldResume.js';
import { HeldStop } from '@volant/core/sessions/heldStop';
import type { HeldStopPorts } from '@volant/core/sessions/heldStop';
import { ClaudeSignals } from './sessions/signals.js';
import type { ClaudeSignalPorts } from './sessions/signals.js';
import { MarkerWatch } from './hooks/markerWatch.js';
import type { MarkerWatchPorts } from './hooks/markerWatch.js';
import { oneShot } from './triage/oneShot.js';
import { CLAUDE_INSTRUCTIONS } from './sessions/instructions.js';
import { CLAUDE_PROGRAM } from './program.js';
import { CLAUDE_SETTINGS, claudeOwnsModel, claudeSettings } from './settings.js';
import { ANTHROPIC, readModels } from './models.js';
import { scratchpadRoots } from './sessions/scratchpad.js';
import { ClaudeReports, SESSION_VARIABLE } from './sessions/reports.js';
import type { ClaudeReportPorts } from './sessions/reports.js';
import { claudeView } from './view.js';
import { CodeModeRunner } from './sessions/codeMode.js';
import type { CodeModeRunnerDeps } from './sessions/codeMode.js';
import { findTranscript } from './sessions/transcript.js';
import { readRoster } from './sessions/roster.js';
import { claudeSettingsPath, installHooks, removeHooks } from './hooks/install.js';
import type { HolderLookup } from '@volant/holder';
import { ClaudeTitles } from './conversation/titles.js';
import { transcriptRan } from './transcript/ran.js';
import { ClaudeTranscripts } from './transcript/file.js';
import { INTERRUPT_TAIL_BYTES, interruptedAt } from './transcript/transcript.js';
import { ClaudeConversationAdapter, claudePaths } from './conversation/adapter.js';
import type { ClaudeConversationDeps } from './conversation/adapter.js';
import { exportClaude } from './transcript/export.js';
import { claudeWindow } from './window.js';
import { ClaudeSubagents, claudeSubagents, NOTHING_RUNNING } from './transcript/subagents.js';
import type { ClaudeRunning } from './transcript/subagents.js';
import { heldOf, heldRecord, isHeld, isStructured } from './sessions/record.js';
import { randomUUID } from 'node:crypto';
import { claudeMode } from './settings.js';
import { StructuredSessions } from './structured/live.js';
import { StructuredRunner } from './structured/runner.js';
import { StructuredInput } from './structured/input.js';
import { ClaudeRunner } from './structured/dispatch.js';
import { ClaudeSwitch } from './structured/switch.js';
import { readTranscriptLimit } from './usage/limit.js';
import { TerminalPermissions } from './terminal/permissions.js';
import { TerminalTools } from './terminal/tools.js';
import type { SessionMode } from '@volant/domain/model';

/** The path of resources/claude-logo.svg in the Claude Code VS Code extension (anthropic.claude-code 2.1.329). */
const ICON =
  'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z';

/**
 * Every Claude session is held in the terminal holder, in Code Mode as `harnesses.claude.codeMode` says at its start; resumes keep the mode.
 * Its Claude session ID and launch are chosen before the start, so a server restarted during it finds the process in the holder.
 */
export function claudeLaunch(settings: HarnessValues, newUuid: () => string, mode: SessionMode = claudeMode(settings)): SessionLaunch {
  return { nativeSessionId: newUuid(), launchId: newUuid(), harnessRecord: heldRecord(claudeSettings(settings).codeMode, mode) };
}

/**
 * What the server can do with a Claude session: each refuses a report from a copy that is not its own, and a held one resumes in the
 * terminal holder, where its Console shows the session's own process; one an earlier server did not hold takes nothing else.
 */
export function claudeSession(session: Session, held: Pick<HeldResume, 'resume'>, reports: Pick<ClaudeReports, 'authorize'>): SessionOps {
  const authorizeReport = (environment: Readonly<Record<string, string>>) => reports.authorize(session, environment);

  if (!isHeld(session)) {
    return { authorizeReport };
  }

  return {
    authorizeReport,
    resume: () => held.resume(session.id),
    // The holder holds Claude's process under the Volant Code session ID; a structured leg has no terminal.
    ...(heldOf(session)?.mode === 'structured' ? {} : { terminal: () => ({ kind: 'session' as const, id: session.id }) }),
  };
}

/** What stops a held Claude session once Delete removes it: its process in the terminal holder in any state, a starting one included. */
export function claudeStopTarget(session: Session): StopTarget | null {
  return session.state === 'ended' || !isHeld(session) ? null : { sessionId: session.id, harness: session.harness, shortId: session.shortId };
}

/** Claude's sessions run in its terminal app or structured, one at a time; the operator switches them (§10), and `claude.mode` starts new ones. */
export const CLAUDE_MODES = { run: 'switch' } as const satisfies ModeSupport;

/** Claude Code as the server knows it before running it. */
export const CLAUDE: HarnessDeclaration = { label: 'Claude', icon: ICON, color: { dark: '#D97757', light: '#C96442' }, program: CLAUDE_PROGRAM, settings: CLAUDE_SETTINGS, ownsModel: claudeOwnsModel, view: claudeView, modes: CLAUDE_MODES, environment: [SESSION_VARIABLE], ownProvider: ANTHROPIC.id, removeHooks: ({ volantFolder, osHome, env }, log) => removeHooks(volantFolder, claudeSettingsPath(osHome, env), log) };

/** What Claude's Code Mode runner is built from. */
export interface ClaudeRunnerPorts extends Pick<CodeModeRunnerDeps, 'launch' | 'volantFolder' | 'holder' | 'now' | 'sleep' | 'idleMs' | 'makeArtifactsDir' | 'workItemKey' | 'artifactsDir' | 'credentials'> {
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  /** Logs the hook entries an install or a removal took out. */
  log(line: string, level?: LogLevel): void;
  /** A runner a test gives in place of the Code Mode runner. */
  held?: SessionRunner | undefined;
}

/**
 * Settles the Claude sessions a stopped server left in flight: each starting one through the Code Mode runner, and each ended held one a
 * read found running under its stored launch, as one a stopped server resumed, held again.
 */
export async function claudeReconcile(sessions: Session[], runner: Pick<SessionRunner, 'reconcile'>, held: Pick<HeldResume, 'revive'>): Promise<Reconciled[]> {
  for (const session of sessions.filter((one) => one.state === 'ended')) {
    held.revive(session.id);
  }

  const starting = sessions.filter((one) => one.state === 'starting');

  return starting.length === 0 ? [] : runner.reconcile(starting);
}

/** Claude Code as a harness, which also reads its hook markers when asked, as its own timer and watch do once `open` starts them. */
export interface ClaudeHarness extends Omit<HarnessRuntime, 'oneShot'>, Required<Pick<HarnessRuntime, 'oneShot'>> {
  readMarkers(): void;
  open(): void;
}

/**
 * Claude Code as a harness; `settingsPath` is Claude's user settings, whose routing variables triage runs get, `held` the ports that resuming
 * its held sessions uses, and `stops` those that stopping and releasing its sessions use, `signals` those reading its sessions,
 * markers, transcript limits and the holder's loss use, `markers` those watching and pruning its markers use, `reports` those its report
 * authorization and session-start hook use, `runners` what its Code Mode runner is built from, and `conversation` where its conversation adapter
 * finds Claude's files; each part takes the runner from here.
 */
export function claudeHarness(deps: {
  exec: Exec;
  env?: NodeJS.ProcessEnv;
  settingsPath: string;
  held: Omit<HeldResumePorts, 'runner'>;
  stops: Omit<HeldStopPorts, 'held'>;
  signals: Omit<ClaudeSignalPorts, 'held' | 'transcripts'>;
  markers: Omit<MarkerWatchPorts, 'read'>;
  reports: ClaudeReportPorts;
  runners: ClaudeRunnerPorts;
  /** Claude's projects folder, which holds the transcripts, and its global config. */
  conversation: { projectsDir: string; claudeConfig: string };
  /** Where a switch's recovery reports its steps. */
  switches?: { send(event: Extract<HarnessEvent, { type: 'mode-switch' }>): void };
}): ClaudeHarness {
  const { held: heldRunner, nodePath, log: hooksLog, ...holder } = deps.runners;
  const projects = join(dirname(deps.settingsPath), 'projects');
  const transcriptExists = (cwd: string, nativeSessionId: string) => findTranscript(projects, cwd, nativeSessionId) !== null;
  const transcriptHas = (cwd: string, nativeSessionId: string, uuid: string) => {
    const found = findTranscript(projects, cwd, nativeSessionId);

    try {
      return found !== null && readFileSync(found.path, 'utf8').includes(`"uuid":"${uuid}"`);
    } catch {
      return false;
    }
  };
  // The live Claude processes: they confirm a held process's new session ID after /clear, /branch or /resume, and refuse a leg while another
  // process runs the session (§10.3).
  const roster = async () => {
    const read = await readRoster(holder.launch(), deps.exec);

    return 'error' in read ? read : read.entries.map((entry) => ({ sessionId: entry.sessionId, ...(entry.pid === undefined ? {} : { pid: entry.pid }) }));
  };
  // One reader per transcript file for every part that reads it.
  const transcripts = new ClaudeTranscripts(deps.conversation.projectsDir);
  const log = (line: string, level?: 'warn' | 'debug') => deps.signals.log(level === undefined ? line : `${line}`);
  const streams = new StructuredSessions({
    holder: holder.holder,
    session: deps.stops.session,
    send: deps.signals.send,
    ending: () => false,
    transcriptLimit: (session) => {
      const file = session.nativeSessionId === null ? null : transcripts.file(session.cwd, session.nativeSessionId);

      return file === null ? null : readTranscriptLimit(file, holder.now());
    },
    now: holder.now,
    log,
  });
  // The permission requests of terminal launches; a request leaving the screen reads the markers again.
  /**
   * What the session's current launch shows of its subagents working: a structured leg's stream, or a terminal leg's last `Stop` and, while its
   * turn runs, transcript writes since the turn started; nothing for a session that is not live.
   */
  const subagentReads = new ClaudeSubagents(deps.conversation.projectsDir);
  const claudeRunning = (session: Session): ClaudeRunning =>
    session.state !== 'running' && session.state !== 'waiting' && session.state !== 'idle'
      ? NOTHING_RUNNING
      : isStructured(session)
        ? streams.runningAgents(session.id, session.launchId ?? null)
        : { tasks: permissions.backgroundAgents(session), agentCalls: new Set(), recent: session.state === 'idle' ? null : (session.turnAt ?? session.stateAt) };
  const permissions = new TerminalPermissions({ volantFolder: holder.volantFolder, session: deps.stops.session, screen: deps.signals.screen, now: holder.now, changed: () => signals.read() });
  // The running tool calls of terminal launches, from their tools logs.
  const tools = new TerminalTools(holder.volantFolder);
  // The end of each running session's transcript, read again only once it grew.
  const interrupts = new Map<string, { size: string; at: number | null }>();
  // When the screen last showed each session's prompt rewound, which ends its turn as an interruption does but leaves no transcript line.
  const rewinds = new Map<string, number>();
  const interruption = (session: Session): number | null => {
    const file = session.nativeSessionId === null ? null : transcripts.file(session.cwd, session.nativeSessionId);

    if (file === null) return null;

    const size = `${file.path} ${file.size()}`;
    const known = interrupts.get(session.id);

    if (known?.size === size) return known.at;

    const at = interruptedAt(file.tail(INTERRUPT_TAIL_BYTES));

    interrupts.set(session.id, { size, at });
    return at;
  };
  const interrupted = (session: Session): number | null => {
    const at = Math.max(interruption(session) ?? -Infinity, rewinds.get(session.id) ?? -Infinity);

    return at === -Infinity ? null : at;
  };
  const codeMode = new CodeModeRunner({ ...holder, nodePath, transcriptExists, roster, structuredQuiet: (sessionId) => streams.quiet(sessionId), permissions, interruptedAt: interrupted, log: hooksLog });
  const input = new StructuredInput({ sessions: streams, session: deps.stops.session, now: holder.now, log });
  const structuredRunner = new StructuredRunner({ held: codeMode, sessions: streams, holder: holder.holder, roster, transcriptExists, transcriptHas, newId: () => randomUUID(), log });
  const runner = new ClaudeRunner(heldRunner ?? codeMode, { runner: structuredRunner, sessions: streams, input }, deps.stops.session, (sessions) => switches.recover(sessions), (sessionId) => switches.running(sessionId), (cwd, nativeSessionId) => transcriptRan(transcripts.file(cwd, nativeSessionId)));
  const held = new HeldResume({ ...deps.held, runner });

  const switches = new ClaudeSwitch({ session: deps.stops.session, holder: holder.holder, sessions: streams, runner, launch: deps.held.launch, roster, send: (event) => deps.switches?.send(event), now: holder.now, sleep: holder.sleep, log });

  const reports = new ClaudeReports(deps.reports);
  const stops = new HeldStop({
    ...deps.stops,
    held: runner,
    releaseRefusal: async (session) => (isStructured(session) && session.launchId != null ? input.releaseRefusal(session.id, session.launchId) : null),
  });
  const signals = new ClaudeSignals({ ...deps.signals, held: runner, transcripts });
  const markers = new MarkerWatch({ ...deps.markers, read: () => signals.read() });
  const titles = new ClaudeTitles({ transcripts, now: holder.now });

  return {
    localRoots: (session) => scratchpadRoots(session),
    // A terminal session with background work reads running until it ends, so only a structured one is asked.
    session: (session) => ({ ...claudeSession(session, held, reports), ...(isStructured(session) ? { backgroundWork: () => streams.backgroundWork(session.id) } : {}) }),
    stopTarget: claudeStopTarget,
    stop: (action, settle) => stops.stop(action, settle),
    observe: (sessions) => signals.observe(sessions),
    open: () => markers.open(),
    close: () => {
      markers.close();
      permissions.close();
      streams.close();
      subagentReads.close();
    },
    readMarkers: () => signals.read(),
    titles,
    models: (values) => readModels(holder.launch(), deps.settingsPath, deps.exec, values, Date.now(), deps.env),
    oneShot: (input) => oneShot({ ...input, launch: deps.runners.launch(), settingsPath: deps.settingsPath }, deps.exec),
    prepare: claudeLaunch,
    conversation: ({ changed, ...ports }) => {
      return new ClaudeConversationAdapter({ ...ports, transcripts, claudeConfig: deps.conversation.claudeConfig, structured: { sessions: streams, input }, terminalPermissions: permissions, terminalTools: tools, terminalPermissionMode: (session) => signals.permissionMode(session), rewound: (sessionId, at) => (rewinds.set(sessionId, at), signals.read()) }, changed);
    },
    switchMode: (action, settle, operation) => switches.switchMode(action, settle, operation),
    start: (action) => runner.start(action),
    reconcile: (sessions) => claudeReconcile(sessions, runner, held),
    installHooks: async () => {
      try {
        return await installHooks(holder.volantFolder, deps.settingsPath, nodePath(), undefined, hooksLog);
      } catch (error) {
        return t('harness.hooksNotAdded.error', { file: deps.settingsPath, why: (error as Error).message });
      }
    },
    instructions: CLAUDE_INSTRUCTIONS,
    exportConversation: (session) => exportClaude(deps.conversation.projectsDir, session),
    subagents: (session) => claudeSubagents(deps.conversation.projectsDir, session, claudeRunning(session)),
    subagentConversation: async (session, id, after) => {
      const read = await subagentReads.conversation(session, id, claudeRunning(session));

      return 'error' in read ? read : entriesAfter(read, after);
    },
    contextWindow: async (model) => claudeWindow(model),
  };
}

/**
 * What a test gives Claude's contribution in place of what it builds: its Code Mode runner, the marker prune interval, the artifact folder maker,
 * and the wait between its runner's reads, a timer otherwise.
 */
export interface ClaudeOptions {
  runner?: SessionRunner;
  sleep?(ms: number): Promise<void>;
  pruneMs?: number;
  makeArtifactsDir?(dir: string): void;
}

/**
 * Claude Code as the composition root registers it: its declaration, and its parts built from the server's ports, with its marker watch started.
 * Its files are in the operator's profile (`CLAUDE_CONFIG_DIR`, else `~/.claude`) even when the Volant Code folder is elsewhere.
 */
export function claude(options: ClaudeOptions = {}): HarnessContribution<HolderLookup> {
  return {
    ...CLAUDE,
    create: (ports) => {
      const harness = claudeHarness(claudePorts(ports, options));

      harness.open();
      return harness;
    },
  };
}

const RESUMING = 'a session is being resumed';

/** Claude's parts' ports from the server's. */
function claudePorts(ports: HarnessPorts<HolderLookup>, options: ClaudeOptions): Parameters<typeof claudeHarness>[0] {
  const settingsPath = claudeSettingsPath(ports.osHome, ports.env);
  const claudeRoot = dirname(settingsPath).replaceAll('\\', '/');
  const { sessions, lanes } = ports;

  return {
    exec: ports.exec,
    env: ports.env,
    settingsPath,
    held: { holder: ports.holder, session: sessions.session, launch: ports.resumeLaunch, lanes, guard: ports.guard, readRoster: ports.readRoster, send: ports.send, run: (work) => ports.run(RESUMING, work), log: ports.log },
    stops: { session: sessions.session, idleMs: ports.idleMs, now: ports.now, log: ports.log },
    signals: { started: sessions.started, active: sessions.active, session: sessions.session, repeated: ports.repeated, readRoster: ports.readRoster, onHolderGone: ports.onHolderGone, screen: ports.terminals.screen, send: ports.send, now: ports.now, log: ports.log },
    markers: { volantFolder: ports.volantFolder, nativeSessionIds: sessions.nativeIds, launches: () => new Set(sessions.active().flatMap((one) => (one.launchId == null ? [] : [one.launchId]))), active: ports.running, ...(options.pruneMs === undefined ? {} : { pruneMs: options.pruneMs }), log: ports.log },
    reports: { readRoster: ports.readRoster },
    runners: {
      launch: ports.launch,
      nodePath: ports.nodePath,
      log: ports.log,
      volantFolder: ports.volantFolder,
      holder: ports.holder,
      workItemKey: ports.workItemKey,
      artifactsDir: ports.artifactsDir,
      credentials: ports.credentials,
      now: ports.now,
      sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      idleMs: ports.idleMs,
      ...(options.makeArtifactsDir === undefined ? {} : { makeArtifactsDir: options.makeArtifactsDir }),
      held: options.runner,
    },
    conversation: claudePaths(claudeRoot, ports.osHome, Boolean(ports.env['CLAUDE_CONFIG_DIR'])),
    switches: { send: ports.send },
  };
}
