import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HeldResume } from '@volant/core/sessions/heldResume';
import { HeldStop } from '@volant/core/sessions/heldStop';
import { conversationRules } from '@volant/domain/conversation/conversationRules';
import { observeRunners } from '@volant/domain/harnesses/runner';
import { waitsOnLimit } from '@volant/domain/transitions/limit';
import type { HarnessContribution, HarnessDeclaration, HarnessInstructions, HarnessPorts, HarnessRuntime, Reconciled, SessionOps, StopTarget } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { HarnessModels } from '@volant/shared/models';
import type { HolderLookup } from '@volant/holder';
import { AgyConversationAdapter, modelLabel, transcriptPath } from './conversation/adapter.js';
import { installAgyHooks, removeAgyHooks } from './hooks/install.js';
import { agyWindow, ANTIGRAVITY_ID, antigravityModels, GOOGLE, variantOf } from './models.js';
import { AGY_PROGRAM } from './program.js';
import { AgyObserver } from './sessions/observer.js';
import type { Observed } from './sessions/observer.js';
import { AgyRestart } from './sessions/restart.js';
import { AgyRunner } from './sessions/runner.js';
import { agySettings, agyOwnsModel } from './settings.js';
import { exportAgy } from './transcript/export.js';
import { entriesAfter } from '@volant/domain/conversation/subagents';
import { AgySubagents } from './transcript/subagents.js';
import { runningSubagents } from './sessions/events.js';
import { AgyUsage, turnLimit } from './usage.js';
import { agyOf, agyRecord, agyView } from './view.js';

/** Antigravity's mark (the `antigravity` icon of the lobe-icons set), on a 24 by 24 box. */
const ICON =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z';

/** What an Antigravity session is told beyond the shared conversation rules: to ask in its reply, since `agy` cannot turn its question tool off. */
export const AGY_INSTRUCTIONS: HarnessInstructions = {
  view: '- Never use the ask_question tool: it holds the session in its terminal. Ask in your reply instead.',
};

/** Why triage does not run in Antigravity yet. */
export const NO_TRIAGE = 'Antigravity does not triage yet. Choose Claude or Codex for triage.';

const isAgy = (session: Pick<Session, 'harness' | 'harnessRecord'>) => agyOf(session, ANTIGRAVITY_ID) !== null;

/** The Antigravity CLI as the server knows it before running it: structured and terminal sessions. */
export const ANTIGRAVITY: HarnessDeclaration = {
  label: 'Antigravity',
  icon: ICON,
  color: { dark: '#8AB4F8', light: '#1A73E8' },
  program: AGY_PROGRAM,
  settings: agySettings(),
  ownsModel: agyOwnsModel,
  view: (session) => agyView(session, ANTIGRAVITY_ID),
  modes: { run: 'switch' },
  ownProvider: GOOGLE,
  noTriage: NO_TRIAGE,
  removeHooks: ({ volantFolder, osHome }, log) => removeAgyHooks(volantFolder, osHome, log),
};

/** What stops a held Antigravity session once Delete removes it: its process in the terminal holder in any state, a starting one included. */
export function agyStopTarget(session: Session): StopTarget | null {
  return session.state === 'ended' || !isAgy(session) ? null : { sessionId: session.id, harness: session.harness, shortId: session.shortId };
}

/** How long a launch's files stay after its session no longer runs under it. */
const KEEP_MS = 24 * 60 * 60_000;

/** Removes the files of launches no active session runs under that are older than `KEEP_MS`. */
export function pruneLaunches(volantFolder: string, active: ReadonlySet<string>, now: number): void {
  const dir = join(volantFolder, 'activity');
  let names: string[];

  try {
    names = readdirSync(dir);
  } catch {
    return;
  }

  for (const name of names) {
    const launch = /^(.+)\.agy(?:\.jsonl|-instructions\.md|-inject\.json|-settings\.json)$/.exec(name)?.[1];

    if (launch === undefined || active.has(launch)) continue;

    try {
      if (now - statSync(join(dir, name)).mtimeMs > KEEP_MS) rmSync(join(dir, name), { force: true });
    } catch {
      // Gone already, or kept for the next pass.
    }
  }
}

/** The Antigravity CLI as the composition root registers it. Its files are in the operator's profile (`~/.gemini`), which no variable moves. */
export function antigravity(): HarnessContribution<HolderLookup> {
  return { ...ANTIGRAVITY, create: (ports) => createAntigravity(ports) };
}

function createAntigravity(ports: HarnessPorts<HolderLookup>): HarnessRuntime {
  const { sessions } = ports;
  let list: HarnessModels | null = null;
  const variants = () => (list === null ? null : new Set(list.models.flatMap((model) => (model.efforts.length === 0 ? [model.id] : model.efforts.map((effort) => variantOf(model.id, effort))))));
  const observer = new AgyObserver({ volantFolder: ports.volantFolder, screen: (sessionId) => ports.terminals.screen(sessionId), now: ports.now });
  const subagents = new AgySubagents((conversation) => transcriptPath(ports.osHome, conversation));
  const agyRunning = (session: Session): ReadonlySet<string> => runningSubagents(session, (launchId) => observer.hooks(launchId));
  const runner = new AgyRunner({
    launch: ports.launch,
    volantFolder: ports.volantFolder,
    holder: ports.holder,
    nodePath: ports.nodePath,
    instructions: (contract, cwd, workItemId) => `${contract}\n\n${conversationRules(ports.artifactsDir(cwd, workItemId), AGY_INSTRUCTIONS)}`,
    variants,
    artifactsDir: ports.artifactsDir,
    workItemKey: ports.workItemKey,
    observer,
    idleMs: ports.idleMs,
    now: ports.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    credentials: ports.credentials,
    log: ports.log,
  });
  const held = new HeldResume({
    held: isAgy,
    notHeld: 'Volant Code did not hold this session in its terminal host, so it cannot reach it.',
    holder: ports.holder,
    session: sessions.session,
    launch: ports.resumeLaunch,
    lanes: ports.lanes,
    runner,
    guard: ports.guard,
    readRoster: ports.readRoster,
    send: ports.send,
    run: (work) => ports.run('a session is being resumed', work),
    log: ports.log,
  });
  const stops = new HeldStop({ session: sessions.session, held: runner, idleMs: ports.idleMs, now: ports.now, log: ports.log });
  const usage = new AgyUsage({ exec: ports.exec, launch: ports.launch, now: ports.now });
  const restart = new AgyRestart({
    session: sessions.session,
    holder: ports.holder,
    runner,
    screen: (sessionId) => ports.terminals.screen(sessionId),
    observer,
    launch: ports.resumeLaunch,
    send: ports.send,
    now: ports.now,
    log: ports.log,
  });
  /** Each session's state last sent between roster reads, so an unchanged one is not sent again. */
  const sent = new Map<string, string>();
  /** Each session's last turn end checked for a limit. */
  const limitsRead = new Map<string, string>();

  /**
   * Once per failed turn, the limit it failed at, sent after its state: a used-up limit of its model's group in a read of `agy usage` made
   * since, or a throttle its error names. How `agy` shows a used-up limit was not seen (AG31), so a turn that ends without an error is never
   * taken for one.
   */
  const readLimit = (session: Session, ended: Observed, at: number) => {
    const key = `${session.launchId}:${at}`;

    if (ended.state !== 'failed' || limitsRead.get(session.id) === key) return;

    limitsRead.set(session.id, key);
    void usage.read(at).then((buckets) => {
      const limit = turnLimit('error' in buckets ? [] : buckets, modelLabel(list, session.launched), ended);

      const now = sessions.session(session.id);

      // Another turn may have begun or ended while `agy usage` answered.
      if (limit !== null && now?.launchId === session.launchId && now?.state === 'failed' && observer.hooks(session.launchId!).last?.at === at) {
        ports.send({ type: 'limit-found', sessionId: session.id, limit, launchId: session.launchId! });
      }
    });
  };

  /** Sends each active session's state as its hooks and screen give it, and reads the roster once a starting session's conversation shows. */
  const observed = async (active: Session[]) => {
    // A restart decides its session's state until it is done.
    const own = active.filter((session) => isAgy(session) && session.launchId != null && agyOf(session, ANTIGRAVITY_ID)?.restarting === undefined);
    let started = false;

    for (const session of own) {
      if (session.state === 'starting') {
        started ||= observer.hooks(session.launchId!).conversation !== null;
        continue;
      }

      const read = await observer.state(session);
      const state = read?.observed;
      const now = sessions.session(session.id);

      // The roster may have observed the session while its screen was read; its state is then newer than this reading, which the next poll
      // compares again without what this one would have sent.
      if (now === null || now.launchId !== session.launchId || now.state !== session.state || now.stateDetail !== session.stateDetail || now.stateAt !== session.stateAt) {
        sent.delete(session.id);
        continue;
      }

      if (state == null) continue;

      readLimit(session, state, read!.hooks.last?.at ?? 0);

      const key = `${session.launchId}:${state.state}:${state.detail ?? ''}`;

      if (sent.get(session.id) !== key && (state.state !== session.state || state.detail !== session.stateDetail)) {
        ports.send({ type: 'state-observed', sessionId: session.id, state: state.state, detail: state.detail, launchId: session.launchId! });
      }

      sent.set(session.id, key);
    }

    observer.keep(own);

    for (const id of [...sent.keys(), ...limitsRead.keys()]) {
      if (!own.some((one) => one.id === id)) {
        sent.delete(id);
        limitsRead.delete(id);
      }
    }

    // The start's own wait may have ended unconfirmed; the roster read's reconcile then takes the conversation.
    if (started) await ports.readRoster();
  };

  return {
    session: (session): SessionOps =>
      !isAgy(session) ? {} : { resume: () => held.resume(session.id), ...(agyOf(session, ANTIGRAVITY_ID)?.structured ? {} : { terminal: () => ({ kind: 'session' as const, id: session.id }) }) },
    stopTarget: agyStopTarget,
    stop: (action, settle) => stops.stop(action, settle),
    wake: () => pruneLaunches(ports.volantFolder, new Set(sessions.active().flatMap((one) => (one.launchId == null ? [] : [one.launchId]))), ports.now()),
    // A session that is not held is read by nothing, so one still active has ended. One that waits on its usage limit carries when a terminal
    // attached to it last typed a key, which keeps the server from continuing it over the operator.
    observe: async (all) => {
      const own = all.filter(isAgy);

      await restart.recover(own);

      const typedAt: Record<string, number | null> = {};

      for (const session of own.filter(waitsOnLimit)) {
        const shot = await ports.terminals.screen(session.id).catch(() => null);

        if (shot !== null) typedAt[session.id] = shot.keyAt;
      }

      return { ...(await observeRunners([{ name: 'Antigravity', runner, sessions: own }], ports.repeated)), typedAt };
    },
    switchMode: (action, settle, operation) => restart.switchMode(action, settle, operation),
    close: () => {
      observer.close();
      subagents.close();
    },
    models: async () => {
      list = await antigravityModels(ports.exec, ports.launch(), ports.now());
      return list;
    },
    prepare: (_settings, newUuid, mode) => ({ launchId: newUuid(), harnessRecord: agyRecord(undefined, mode === 'structured') }),
    start: (action) => runner.start(action),
    reconcile: async (all): Promise<Reconciled[]> => {
      for (const session of all.filter((one) => one.state === 'ended')) held.revive(session.id);

      const starting = all.filter((one) => one.state === 'starting');

      return starting.length === 0 ? [] : runner.reconcile(starting);
    },
    installHooks: () => installAgyHooks({ volantFolder: ports.volantFolder, home: ports.osHome, nodePath: ports.nodePath, log: ports.log }),
    instructions: AGY_INSTRUCTIONS,
    exportConversation: async (session) => exportAgy(session, (conversation) => transcriptPath(ports.osHome, conversation)),
    subagents: (session) => subagents.subagents(session, agyRunning(session)),
    subagentConversation: async (session, id, after) => {
      const read = await subagents.conversation(session, id, agyRunning(session));

      return 'error' in read ? read : entriesAfter(read, after);
    },
    contextWindow: async (model) => agyWindow(model),
    conversation: (conversationPorts) =>
      new AgyConversationAdapter(conversationPorts, { observer, home: ports.osHome, models: () => list, observed, messages: join(ports.volantFolder, 'messages') }),
  };
}
