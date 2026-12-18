import type { ModeSupport, HarnessContribution, HarnessRuntime, HarnessSessionView, SessionModes, SwitchAction, SwitchStep } from '@volant/domain/contract/harness';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { ConversationAdapter, ConversationPorts, ModelSwitch, TerminalPrompts } from '@volant/domain/contract/conversation';
import type { HarnessModel } from '@volant/shared/models';
import type { Session } from '@volant/domain/model';
import { CANNOT_RESUME, NO_TERMINAL } from '@volant/domain/harnesses/harness';
import type { HolderLookup } from '@volant/holder';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import { ANSWER, APPLY_CHOICE, INTERRUPT } from '@volant/shared/routes/sessionInputRoutes';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { operationKey } from '../routes/operations.js';
import { OUTCOME_UNKNOWN } from '../routes/repeats.js';
import { NEW_SESSION } from '@volant/shared/routes/newSessionRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { decodePageEvent } from '@volant/shared/routes/pageEvents';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { TURN_LOCK } from '@volant/domain/harnesses/models';
import type { Contributions } from '../contributions.js';
import { closers, noCli, routeOf, temp, useAppHome } from './appFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
// A made-up harness's program is Node.js, which detection finds on every computer.
import { stubProgram } from '../../../domain/src/harnesses/test/harnesses.js';

useAppHome();

/** The approval every session of a made-up harness shows through its adapter's `requests`. */
const REQUEST: NativeRequest = { shape: 'request', id: 'r1', title: 'Delete build/?', kind: 'permission', questions: [], decisions: [{ id: 'yes', label: 'Delete' }] };

/** What a made-up harness was asked to do. */
interface Calls {
  closed: string[];
  answers: string[];
  /** The mode each start was prepared in, as `<harness> <mode>`. */
  prepared?: string[];
  /** Each interrupt and switch asked of the harness, as `interrupt <session>` and `switch <session> <to> <consent> [<permission mode>]`. */
  asked?: string[];
  /** What the next switch answers: a refusal, or null to switch through the three steps. */
  switchAnswer?: { error: string; background?: true } | null;
  /** Runs as a switch has read its state, before its first step. */
  beforeBegin?: () => void;
  /** The harness's model list; none when left out. */
  models?: HarnessModel[];
  /** The ports its adapter was given. */
  ports?: ConversationPorts;
  /** Whether a message to an ended session resumes it (`messageResumes`); not when left out. */
  resumes?: boolean;
  /** Whether a harness of one mode restarts its sessions in it (`switchMode`); not when left out. */
  restarts?: boolean;
}

/** A harness's settings with no fields, or with a select of the modes that `launch.mode` names, whose default is `mode`. */
function modeSettings(id: string, mode: SessionMode | null): HarnessSettings {
  if (mode === null) {
    return { fields: [], permissionModes: [], launch: { permissionMode: '', model: '' } };
  }

  return { fields: [{ key: `${id}.mode`, label: 'Mode', type: 'select', default: mode, options: ['terminal', 'structured'] }], permissionModes: [], launch: { permissionMode: '', model: '', mode: `${id}.mode` } };
}

/**
 * A made-up harness declaring `modes`, whose sessions start at once, wait on `REQUEST`, and are shown in `shown`, or in the mode their start
 * was prepared in for a function; its adapter has the members `adapter` gives besides the ones every adapter has. Its runtime and adapter note
 * their `close` and each start's mode in `calls`. `settings` defaults to none.
 */
function madeUp(id: string, modes: ModeSupport, shown: SessionModes | ((prepared: SessionMode) => SessionModes), adapter: Partial<ConversationAdapter>, calls: Calls, settings = modeSettings(id, null)): readonly [string, HarnessContribution<HolderLookup>] {
  // The mode the harness's one session was prepared in.
  let prepared: SessionMode = 'terminal';
  const label = `${id[0]!.toUpperCase()}${id.slice(1)}`;
  const view = (session: Session): HarnessSessionView => ({
    displayId: session.shortId,
    messageResumes: calls.resumes === true,
    waitsOn: session.state === 'waiting' ? 'permission' : null,
    pending: session.state === 'waiting' ? [{ shape: 'terminal-prompt', title: `${label} asks`, asks: `${label} asks to approve a tool call.` }] : [],
    held: true,
    noMessages: null,
    noConsole: null,
    // A switch stores the mode the session runs in now.
    modes: typeof shown === 'function' ? shown(((session.harnessRecord?.data as { mode?: SessionMode } | undefined)?.mode) ?? prepared) : shown,
    limitContinues: null,
  });
  const runtime = (): HarnessRuntime => ({
    session: () => ({}),
    stopTarget: () => null,
    stop: async (_action, settle) => settle(null),
    observe: async (sessions) => ({ sessions: [], identities: [], lost: [], idle: [], idleSince: {}, unobserved: sessions.map((one) => one.id) }),
    close: () => void calls.closed.push(`${id} runtime`),
    models: async () => ({ from: 'catalog', at: 0, models: calls.models ?? [], providers: [] }),
    oneShot: async () => ({ error: 'No triage here.' }),
    prepare: (_values, _uuid, mode) => {
      prepared = mode;
      calls.prepared?.push(`${id} ${mode}`);
      return { launchId: `${id}-launch` };
    },
    start: async (action) => ({ shortId: `${id}-short`, nativeSessionId: `${id}-native`, startPrompt: 'waiting', launchId: action.launchId! }),
    reconcile: async () => [],
    installHooks: async () => null,
    instructions: { view: null },
    exportConversation: async () => [],
    contextWindow: async () => null,
    titles: { title: () => null },
    ...(modes.run === 'switch' || calls.restarts === true
      ? {
          // Reports the three steps of a switch, each on the record the step before it stored.
          switchMode: async (action: SwitchAction, settle: (step: SwitchStep) => Promise<string | null>) => {
            calls.asked?.push(`switch ${action.sessionId} ${action.to} ${String(action.endsBackgroundWork)}${action.permissionMode === undefined ? '' : ` ${action.permissionMode}`}`);

            if (calls.switchAnswer != null) {
              return calls.switchAnswer;
            }

            calls.beforeBegin?.();

            const ending = { version: 1, data: { phase: 'ending' } };
            const starting = { version: 1, data: { phase: 'starting' } };
            const refused = (await settle({ step: 'begun', to: action.to, expectedLaunch: action.launchId, previousRecord: null, harnessRecord: ending })) ??
              (await settle({ step: 'ended-old', to: action.to, expectedLaunch: action.launchId, previousRecord: ending, harnessRecord: starting })) ??
              (await settle({ step: 'done', to: action.to, expectedLaunch: action.launchId, previousRecord: starting, launchId: action.nextLaunchId, harnessRecord: { version: 1, data: { mode: action.to } } }));

            return refused === null ? null : { error: refused };
          },
        }
      : {}),
    conversation: (ports) => ({
      ...((calls.ports = ports), {}),
      poll: async () => {},
      readEnded: () => {},
      send: (_session, _message, _text, done) => done({ delivery: 'sent' }),
      resolve: (_message, _text, done) => done({ delivery: 'sent' }),
      commands: () => [],
      cannotSend: () => null,
      close: () => void calls.closed.push(`${id} adapter`),
      ...adapter,
    }),
  });

  return [id, { label, icon: '', program: stubProgram(label, () => [process.execPath]), settings, ownsModel: () => false, view, modes, create: runtime }];
}

/** Starts a server with `harnesses` and no source, code host or snapshot worker; it logs to `log`. */
async function serverWith(harnesses: Contributions['harnesses'], log: (line: string) => void = () => {}) {
  let ids = 0;
  const app = await createServerApp({ contributions: { harnesses, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: [], codeHosts: () => [], home: temp.home, log, deps: { exec: noCli, osHome: temp.home, newSessionId: () => `s${++ids}` } });

  closers.push(() => app.close());
  return app;
}

/** The page stream's frames as the page decodes them; a frame that does not parse fails the test. */
function decoded(frames: readonly string[]): PageEvent[] {
  return frames.flatMap((frame) => {
    const event = decodePageEvent(/^event: (.*)$/m.exec(frame)![1]!, /^data: (.*)$/m.exec(frame)![1]!);

    if (event === null) return [];
    if ('error' in event) throw new Error(event.error);
    return [event.value];
  });
}

describe('a harness whose members do not match the modes it declares', () => {
  it('stops the server from starting, naming the harness and why, and closes the harnesses and adapters built', async () => {
    const calls: Calls = { closed: [], answers: [] };
    const answer = async () => {};
    const harnesses = [
      madeUp('kite', { run: 'together' }, { run: 'together' }, { requests: () => [], answer, interrupt: async () => null }, calls),
      // Structured, but its adapter reads no native requests.
      madeUp('reel', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { answer, interrupt: async () => null }, calls),
    ];

    await expect(serverWith(harnesses)).rejects.toThrow('The harness reel cannot start: Reel runs structured sessions, but its conversation adapter has no requests and answer.');
    expect(calls.closed.sort()).toEqual(['kite adapter', 'kite runtime', 'reel adapter', 'reel runtime']);
  });

  it('closes every harness and adapter, and reports the refusal, when one of them fails to close', async () => {
    const calls: Calls = { closed: [], answers: [] };
    const answer = async () => {};
    const failing = (id: string): HarnessContribution<HolderLookup> => {
      const [, made] = madeUp(id, { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { requests: () => [], answer, interrupt: async () => null }, calls);

      return {
        ...made,
        create: (...args) => {
          const runtime = made.create(...args);

          return {
            ...runtime,
            close: () => {
              runtime.close();
              throw new Error(`${id} runtime did not close`);
            },
            conversation: (...parts) => ({
              ...runtime.conversation(...parts),
              close: () => {
                calls.closed.push(`${id} adapter`);
                throw new Error(`${id} adapter did not close`);
              },
            }),
          };
        },
      };
    };
    const harnesses = [['kite', failing('kite')] as const, madeUp('reel', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { answer, interrupt: async () => null }, calls)];

    await expect(serverWith(harnesses)).rejects.toThrow('The harness reel cannot start: Reel runs structured sessions, but its conversation adapter has no requests and answer.');
    expect(calls.closed.sort()).toEqual(['kite adapter', 'kite runtime', 'reel adapter', 'reel runtime']);
  });

  it('stops the server from starting when it switches modes without a mode setting', async () => {
    const calls: Calls = { closed: [], answers: [] };

    await expect(serverWith([madeUp('kite', { run: 'switch' }, { run: 'switch', mode: 'terminal', switchRefusal: null }, { requests: () => [], answer: async () => {}, interrupt: async () => null }, calls)])).rejects.toThrow(
      'The harness kite cannot start: Kite switches modes, but settings.launch.mode does not name a select field of terminal and structured with one of them as its default.',
    );
    expect(calls.closed.sort()).toEqual(['kite adapter', 'kite runtime']);
  });
});

describe("a session's active modes", () => {
  it('give native requests and their answers only in structured mode, terminal prompts and the console only in terminal mode', async () => {
    const calls: Calls = { closed: [], answers: [], prepared: [] };
    const answer = async (_session: Session, requestId: string) => void calls.answers.push(requestId);
    const prompts: TerminalPrompts = { read: async () => null, keys: () => ({ keys: [], confirm: false }), same: () => true };
    // Each adapter has requests and prompts alike, so only the session's modes decide what the page gets.
    const adapter = { requests: () => [REQUEST], answer, prompts, interrupt: async () => null };
    const app = await serverWith([
      madeUp('kite', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, adapter, calls),
      madeUp('reel', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'terminal' }, adapter, calls),
      madeUp('both', { run: 'together' }, { run: 'together' }, adapter, calls),
      // Switches modes; its setting starts new sessions structured.
      madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), adapter, calls, modeSettings('swap', 'structured')),
      // Declares terminal alone, but shows its sessions structured.
      madeUp('odd', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'structured' }, adapter, calls),
    ]);
    const page = app.page!.opened(false, 'operator');
    const frames: string[] = [];
    const stream = app.conversation!(page, (frame) => frames.push(frame))!;

    closers.push(() => {
      stream.close();
      app.windowClosed!(page);
    });

    const shown = async (harness: string) => {
      const made = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: `new-${harness}`, folder: temp.home, harness, model: `${harness}-1`, prompt: 'Tidy up' });
      const workItemId = (made.body as { workItemId: number }).workItemId;
      const sessionId = await vi.waitFor(() => {
        const session = app.store.sessions.sessionsFor(workItemId).find((one) => one.state === 'waiting');

        expect(session).toBeDefined();
        return session!.id;
      });
      const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: `select-${harness}`, workItemId })).body as { scopeGen: number };
      const session = await vi.waitFor(() => {
        const found = decoded(frames)
          .flatMap((event) => (event.type === 'session' ? [event.session] : event.type === 'hello' ? (event.sessions ?? []) : []))
          .filter((one) => one.id === sessionId)
          .at(-1);

        expect(found?.state).toBe('waiting');
        return found!;
      });
      const console: string[] = [];
      const opened = app.page!.console!({ ...app.page!.scopes.scope(page)!, sessionId } as never, (event, data) => (console.push(`${event} ${JSON.stringify(data)}`), true), () => {});

      opened.close();
      const answered = await routeOf(app, ANSWER.path)({ pageKey: page, scopeGen, sessionId, requestId: REQUEST.id, answer: 'yes' });

      return { interactions: session.interactions.map((one) => one.shape), console: console[0], answered: answered.status };
    };

    // The console's first event: why it has none, or its terminal's colours before the screen.
    expect(await shown('kite')).toEqual({ interactions: ['request'], console: `unavailable ${JSON.stringify({ reason: NO_TERMINAL })}`, answered: 200 });
    expect(await shown('reel')).toEqual({ interactions: ['terminal-prompt'], console: expect.stringMatching(/^terminal /), answered: 409 });
    expect(await shown('both')).toEqual({ interactions: ['request', 'terminal-prompt'], console: expect.stringMatching(/^terminal /), answered: 200 });
    expect(await shown('swap')).toEqual({ interactions: ['request'], console: `unavailable ${JSON.stringify({ reason: NO_TERMINAL })}`, answered: 200 });
    // A view in modes the harness does not declare takes no messages and has no console, as an unknown harness's.
    expect(await shown('odd')).toEqual({ interactions: [], console: `unavailable ${JSON.stringify({ reason: 'Odd showed this session in modes it does not declare, so this session has no console here.' })}`, answered: 409 });
    expect(calls.answers).toEqual(['r1', 'r1', 'r1']);
    expect(calls.prepared).toEqual(['kite structured', 'reel terminal', 'both structured', 'swap structured', 'odd terminal']);
  });

  it("warns once of a harness's view in modes it does not declare, however often the server reads it", async () => {
    const calls: Calls = { closed: [], answers: [] };
    const lines: string[] = [];
    const app = await serverWith([madeUp('odd', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'structured' }, { prompts: { read: async () => null, keys: () => ({ keys: [], confirm: false }), same: () => true } }, calls)], (line) => lines.push(line));
    const page = app.page!.opened(false, 'operator');

    closers.push(() => app.windowClosed!(page));
    await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'new-odd', folder: temp.home, harness: 'odd', model: 'odd-1', prompt: 'Tidy up' });

    const warned = (line: string) => /^Harness odd showed session s1 in modes it does not declare: /.test(line);

    await vi.waitFor(() => expect(lines.filter(warned)).toHaveLength(1));
    // Later lists show the session again without a second warning.
    app.page!.opened(false, 'operator');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lines.filter(warned)).toHaveLength(1);
  });
});

describe('switching and interrupting from the page', () => {
  /** Starts a session of `harness` from the page and selects it: the page key, its scope generation and the session. */
  async function opened(app: Awaited<ReturnType<typeof serverWith>>, harness: string, body: Record<string, unknown> = {}) {
    const page = app.page!.opened(false, 'operator');

    closers.push(() => app.windowClosed!(page));

    const made = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: `new-${harness}`, folder: temp.home, harness, model: `${harness}-1`, prompt: 'Tidy up', ...body });
    const workItemId = (made.body as { workItemId: number }).workItemId;
    const sessionId = await vi.waitFor(() => {
      const session = app.store.sessions.sessionsFor(workItemId).find((one) => one.state === 'waiting');

      expect(session).toBeDefined();
      return session!.id;
    });
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: `select-${harness}`, workItemId })).body as { scopeGen: number };

    return { page, scopeGen, sessionId };
  }

  /** Starts a session as `opened` does and lets its turn end, as a session the chip changes must be. */
  async function idle(app: Awaited<ReturnType<typeof serverWith>>, harness: string, body: Record<string, unknown> = {}) {
    const one = await opened(app, harness, body);

    app.store.sessions.updateSession(one.sessionId, { state: 'idle' });
    return one;
  }

  /** Sends `text` with the chip's `choice` from the page, as Send does. */
  function sendWith(app: Awaited<ReturnType<typeof serverWith>>, one: { page: string; scopeGen: number; sessionId: string }, opId: string, choice: unknown, more: object = {}) {
    return routeOf(app, SEND.path)({ pageKey: one.page, scopeGen: one.scopeGen, opId, sessionId: one.sessionId, launch: app.store.sessions.session(one.sessionId)!.launchId ?? null, text: 'Go on', choice, ...more });
  }

  /** Applies the chip's restart-only `choice` with an empty box, as Send does. */
  function applyChoice(app: Awaited<ReturnType<typeof serverWith>>, one: { page: string; scopeGen: number; sessionId: string }, opId: string, choice: unknown, more: object = {}) {
    return routeOf(app, APPLY_CHOICE.path)({ pageKey: one.page, scopeGen: one.scopeGen, opId, sessionId: one.sessionId, launch: app.store.sessions.session(one.sessionId)!.launchId ?? null, choice, ...more });
  }

  /** A server with a harness `swap` whose model switch restarts its sessions in their own mode, its view refusing with `refusal`. */
  async function restarting(calls: Calls, refusal: string | null = null) {
    const listed = (id: string): HarnessModel => ({ harness: 'swap', id, label: id.toUpperCase(), coding: null, efforts: ['low'], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2'), listed('m-1')];

    const models = { switches: () => ({ model: true, effort: true, speed: false, restarts: true as const }), running: () => null, switch: async (): Promise<void> => Promise.reject(new Error('A restart never switches in place.')) };

    return serverWith([madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: refusal }), { requests: () => [], answer: async () => {}, interrupt: async () => null, models }, calls, modeSettings('swap', 'terminal'))]);
  }

  it('refuses a restart whose harness became unavailable before its first step, so the old process keeps running', async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const app = await restarting(calls);
    const one = await idle(app, 'swap');
    const { sessionId } = one;
    const before = app.store.sessions.session(sessionId)!;

    // Admitted while Ready; the program is gone by the time the restart would end the old process.
    calls.beforeBegin = () => void vi.spyOn(app.services.detection, 'status').mockReturnValue('not-found');

    expect(await applyChoice(app, one, 'a', { model: { id: 'm-2' } })).toMatchObject({ status: 409, body: { error: 'Swap is not installed.' } });
    expect(calls.asked).toEqual([`switch ${sessionId} terminal false`]);
    expect(app.store.sessions.session(sessionId)).toMatchObject({ launchId: before.launchId, harnessRecord: before.harnessRecord, state: before.state });
  });

  it('refuses a restart whose session started a turn after it was admitted, at the last point before the old process stops', async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const app = await restarting(calls);
    const one = await idle(app, 'swap');
    const before = app.store.sessions.session(one.sessionId)!;

    calls.beforeBegin = () => app.store.sessions.updateSession(one.sessionId, { state: 'running' });

    expect(await applyChoice(app, one, 'a', { model: { id: 'm-2' } })).toMatchObject({ status: 409, body: { error: TURN_LOCK } });
    expect(app.store.sessions.session(one.sessionId)).toMatchObject({ launchId: before.launchId, harnessRecord: before.harnessRecord });
  });

  it("refuses a restart while its harness is Checking, or while the session's view refuses one", async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const checking = await restarting(calls);
    const one = await idle(checking, 'swap');

    vi.spyOn(checking.services.detection, 'status').mockReturnValue('checking');
    expect(await applyChoice(checking, one, 'a', { model: { id: 'm-2' } })).toMatchObject({ status: 409, body: { error: 'Checking Swap.' } });
    vi.restoreAllMocks();

    // The servers share a home, where the repeated New session finds the session it started.
    checking.store.sessions.updateSession(one.sessionId, { state: 'waiting' });

    const busy = await restarting(calls, 'A turn runs.');
    const two = await idle(busy, 'swap');

    expect((await applyChoice(busy, two, 'b', { model: { id: 'm-2' } })).body).toEqual({ error: 'A turn runs.' });
    expect(calls.asked).toEqual([]);
  });

  it("never runs again an interrupt a stopped server claimed but did not answer, and answers one it settled from the operations table", async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const interrupt = async (session: Session) => (calls.asked!.push(`interrupt ${session.id}`), null);
    const app = await serverWith([madeUp('kite', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { requests: () => [], answer: async () => {}, interrupt }, calls)]);
    const kite = await opened(app, 'kite');
    const claimed = operationKey('operator', 'interrupt', 'lost', [kite.sessionId]);
    const settled = operationKey('operator', 'interrupt', 'done', [kite.sessionId]);

    // As a server that stopped while the interrupt ran left it, and one that answered it before stopping.
    app.store.operations.save('operator', 'interrupt', 'lost', { input: claimed.input, result: '{"pending":true}' }, Date.now());
    app.store.operations.save('operator', 'interrupt', 'done', { input: settled.input, result: JSON.stringify({ status: 200, body: { interrupted: true } }) }, Date.now());

    expect(await routeOf(app, INTERRUPT.path)({ pageKey: kite.page, scopeGen: kite.scopeGen, opId: 'lost', sessionId: kite.sessionId })).toMatchObject({ status: 409, body: { error: OUTCOME_UNKNOWN } });
    expect(await routeOf(app, INTERRUPT.path)({ pageKey: kite.page, scopeGen: kite.scopeGen, opId: 'done', sessionId: kite.sessionId })).toMatchObject({ status: 200, body: { interrupted: true } });
    expect(calls.asked).toEqual([]);

    // A new one is claimed before it runs and settled with its answer.
    expect(await routeOf(app, INTERRUPT.path)({ pageKey: kite.page, scopeGen: kite.scopeGen, opId: 'new', sessionId: kite.sessionId })).toMatchObject({ status: 200 });
    expect(JSON.parse(app.store.operations.find('operator', 'interrupt', 'new')!.result)).toEqual({ status: 200, body: { interrupted: true } });
    expect(calls.asked).toEqual([`interrupt ${kite.sessionId}`]);
  });
  it("interrupts a structured or terminal session through its adapter once per opId, and refuses one whose adapter has no interrupt", async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const interrupt = async (session: Session) => (calls.asked!.push(`interrupt ${session.id}`), null);
    const app = await serverWith([
      madeUp('kite', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { requests: () => [], answer: async () => {}, interrupt }, calls),
      madeUp('reel', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'terminal' }, { interrupt }, calls),
      madeUp('moss', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'terminal' }, {}, calls),
    ]);
    const kite = await opened(app, 'kite');
    const reel = await opened(app, 'reel');
    const moss = await opened(app, 'moss');

    expect(await routeOf(app, INTERRUPT.path)({ pageKey: kite.page, scopeGen: kite.scopeGen, opId: 'i1', sessionId: kite.sessionId })).toMatchObject({ status: 200, body: { interrupted: true } });
    expect(await routeOf(app, INTERRUPT.path)({ pageKey: kite.page, scopeGen: kite.scopeGen, opId: 'i1', sessionId: kite.sessionId })).toMatchObject({ status: 200 });
    expect(await routeOf(app, INTERRUPT.path)({ pageKey: reel.page, scopeGen: reel.scopeGen, opId: 'i2', sessionId: reel.sessionId })).toMatchObject({ status: 200, body: { interrupted: true } });
    expect(await routeOf(app, INTERRUPT.path)({ pageKey: moss.page, scopeGen: moss.scopeGen, opId: 'i3', sessionId: moss.sessionId })).toMatchObject({ status: 409, body: { error: 'This session has no turn to interrupt.' } });
    expect(calls.asked).toEqual([`interrupt ${kite.sessionId}`, `interrupt ${reel.sessionId}`]);
  });

  it("switches a session's model and effort with the message Send takes, checked against the harness's list, and records what the harness took", async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const listed = (id: string, efforts: string[]): HarnessModel => ({ harness: 'kite', id, label: id.toUpperCase(), coding: null, efforts, speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2', ['low', 'high']), listed('m-1', ['low'])];

    const models = {
      switches: () => ({ model: true, effort: true, speed: false }),
      running: () => null,
      switch: async (session: Session, to: ModelSwitch) => {
        calls.asked!.push(`switch ${session.id} ${JSON.stringify(to)}`);
        calls.ports!.modelSwitched(session.id, session.launchId ?? null, to, to.model?.id === 'm-2' ? 'm-2-0001' : null);
      },
    };
    const app = await serverWith([
      madeUp('kite', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { requests: () => [], answer: async () => {}, interrupt: async () => null, models }, calls),
      madeUp('reel', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'terminal' }, { models: { ...models, switches: () => ({ readOnly: 'Reel switches in its console.' }) } }, calls),
    ]);
    const kite = await idle(app, 'kite', { model: 'm-1', modelRef: { id: 'm-1' } });
    const reel = await idle(app, 'reel');
    const ask = (opId: string, choice: unknown, more: object = {}) => sendWith(app, kite, opId, choice, more);

    expect((await ask('a', { effort: 'high' })).body).toEqual({ error: 'M-1 takes no effort high.' });
    expect((await ask('b', { speed: 'fast' })).body).toEqual({ error: 'Kite cannot switch speed in this session.' });
    expect((await sendWith(app, reel, 'd', { effort: 'low' })).body).toEqual({ error: 'Reel switches in its console.' });
    // Not with a slash command, and only while no turn runs.
    expect((await ask('c', { effort: 'low' }, { command: true, text: '/compact' })).status).toBe(400);
    app.store.sessions.updateSession(kite.sessionId, { state: 'running' });
    expect((await ask('f', { effort: 'low' })).body).toEqual({ error: TURN_LOCK });
    app.store.sessions.updateSession(kite.sessionId, { state: 'idle' });
    expect(calls.asked).toEqual([]);

    const sent = await ask('e', { model: { id: 'm-2' }, effort: 'high' });

    expect(sent).toMatchObject({ status: 200 });
    // A repeat answers the first message and switches nothing again.
    expect((await ask('e', { model: { id: 'm-2' }, effort: 'high' })).body).toMatchObject({ message: { id: (sent.body as { message: { id: string } }).message.id } });
    await vi.waitFor(() => expect(app.store.conversations.message((sent.body as { message: { id: string } }).message.id)?.delivery).toBe('sent'));
    expect(calls.asked).toEqual([`switch ${kite.sessionId} {"model":{"requested":{"id":"m-2"},"id":"m-2"},"effort":"high"}`]);
    await vi.waitFor(() => expect(app.store.sessions.session(kite.sessionId)).toMatchObject({ requested: { id: 'm-2' }, launched: 'm-2', effort: 'high' }));

    // The page's view of the session gives the chip what runs and what it can switch, and nothing for a session whose harness says read-only.
    const frames: string[] = [];
    const stream = app.conversation!(kite.page, (frame) => frames.push(frame))!;

    closers.push(() => stream.close());
    await vi.waitFor(() => {
      const view = decoded(frames).flatMap((event) => (event.type === 'session' ? [event.session] : event.type === 'hello' ? (event.sessions ?? []) : [])).filter((one) => one.id === kite.sessionId).at(-1);

      expect(view?.model).toEqual({ model: 'm-2', effort: 'high', speed: null, requested: { id: 'm-2' }, switches: { model: true, effort: true, speed: false }, readOnly: null });
    });

    // What a harness reports under a launch the session no longer runs changes nothing.
    calls.ports!.modelSwitched(kite.sessionId, 'an-old-launch', { effort: 'low' }, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(app.store.sessions.session(kite.sessionId)).toMatchObject({ launched: 'm-2', effort: 'high' });

    // History keeps the one switch taken, with the model the harness answered.
    const ticketId = app.store.work.workItem(app.store.sessions.session(kite.sessionId)!.workItemId)!.ticketId;
    const switches = app.store.ticketHistory(ticketId)!.events.flatMap((event) => (event.fact.type === 'model-switched' ? [event.fact] : []));

    expect(switches).toEqual([{ type: 'model-switched', model: 'm-2-0001', effort: 'high' }]);
  });

  it('restarts a session its harness restarts for a model, with an empty box: records the choice once the stop began, then resumes it in its own mode, with the consent passed', async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const listed = (id: string): HarnessModel => ({ harness: 'swap', id, label: id.toUpperCase(), coding: null, efforts: ['low'], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2'), listed('m-1')];

    const models = { switches: () => ({ model: true, effort: true, speed: false, restarts: true as const }), running: () => null, switch: async (): Promise<void> => Promise.reject(new Error('A restart never switches in place.')) };
    const app = await serverWith([madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), { requests: () => [], answer: async () => {}, interrupt: async () => null, models }, calls, modeSettings('swap', 'terminal'))]);
    const one = await idle(app, 'swap');
    const { sessionId } = one;
    const before = app.store.sessions.session(sessionId)!.launchId ?? null;
    const recorded: unknown[] = [];

    calls.beforeBegin = () => recorded.push(app.store.sessions.session(sessionId)!.launched ?? null);
    // A choice it takes in place goes with a message, not alone.
    expect((await applyChoice(app, one, 'x', { effort: 'low' })).body).toEqual({ error: 'This change goes with your next message.' });
    expect((await applyChoice(app, one, 'y', { model: { id: 'swap-1' } })).body).toEqual({ error: 'The session runs these settings already.' });
    expect(await applyChoice(app, one, 'm', { model: { id: 'm-2' }, effort: 'low' }, { endsBackgroundWork: true })).toMatchObject({ status: 200, body: { applied: true } });
    expect(calls.asked).toEqual([`switch ${sessionId} terminal true`]);
    // Nothing is recorded before the stop begins, so a refused restart leaves the session's choice as it was.
    expect(recorded).toEqual(['swap-1']);

    const after = app.store.sessions.session(sessionId)!;

    expect(after).toMatchObject({ requested: { id: 'm-2' }, launched: 'm-2', effort: 'low', harnessRecord: { version: 1, data: { mode: 'terminal' } } });
    expect(after.launchId).not.toBe(before);
  });

  it('switches the effort alone of a session its harness restarts for a model in place, without stopping it', async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const listed = (id: string): HarnessModel => ({ harness: 'swap', id, label: id.toUpperCase(), coding: null, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2'), listed('m-1')];

    const models = {
      switches: () => ({ model: true, effort: true, speed: false, restarts: true as const }),
      running: () => null,
      switch: async (session: Session, to: ModelSwitch) => {
        calls.asked!.push(`in place ${JSON.stringify(to)}`);
        calls.ports!.modelSwitched(session.id, session.launchId ?? null, to, null);
      },
    };
    const app = await serverWith([madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), { requests: () => [], answer: async () => {}, interrupt: async () => null, models }, calls, modeSettings('swap', 'terminal'))]);
    const one = await idle(app, 'swap');
    const { sessionId } = one;
    const launch = app.store.sessions.session(sessionId)!.launchId ?? null;

    expect((await applyChoice(app, one, 'x', { effort: 'high' })).body).toEqual({ error: 'This change goes with your next message.' });
    expect(await sendWith(app, one, 'e', { effort: 'high' })).toMatchObject({ status: 200 });
    await vi.waitFor(() => expect(calls.asked).toEqual(['in place {"effort":"high"}']));
    await vi.waitFor(() => expect(app.store.sessions.session(sessionId)).toMatchObject({ launchId: launch, effort: 'high' }));
  });

  it('restarts a session of a one-mode harness in its mode for an effort alone where its harness says so', async () => {
    const calls: Calls = { closed: [], answers: [], asked: [], restarts: true };
    const listed = (id: string): HarnessModel => ({ harness: 'mono', id, label: id.toUpperCase(), coding: null, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2'), listed('mono-1')];

    const models = { switches: () => ({ model: true, effort: true, speed: false, restarts: true as const, effortRestarts: true as const }), running: () => null, switch: async (): Promise<void> => Promise.reject(new Error('A restart never switches in place.')) };
    const app = await serverWith([madeUp('mono', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'terminal' }, { models }, calls)]);
    const one = await idle(app, 'mono');
    const { sessionId } = one;
    const before = app.store.sessions.session(sessionId)!.launchId ?? null;

    // With a message, the restart comes first and the message goes to the new launch.
    const sent = await sendWith(app, one, 'e', { effort: 'high' });
    const id = (sent.body as { message: { id: string } }).message.id;

    await vi.waitFor(() => expect(app.store.conversations.message(id)?.delivery).toBe('sent'));
    expect(calls.asked).toEqual([`switch ${sessionId} terminal false`]);

    const after = app.store.sessions.session(sessionId)!;

    expect(after).toMatchObject({ effort: 'high' });
    expect(after.launchId).not.toBe(before);
    expect(app.store.conversations.message(id)?.launch).toBe(after.launchId);
  });

  it("records a choice sent to an ended session for the resume its message starts, stopping nothing, and refuses one where the session cannot resume", async () => {
    const calls: Calls = { closed: [], answers: [], asked: [], resumes: true };
    const listed = (id: string): HarnessModel => ({ harness: 'swap', id, label: id.toUpperCase(), coding: null, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2'), listed('m-1')];

    const models = { switches: () => ({ model: true, effort: true, speed: false, restarts: true as const }), running: () => null, switch: async (): Promise<void> => Promise.reject(new Error('An ended session never switches in place.')) };
    const app = await serverWith([madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), { requests: () => [], answer: async () => {}, interrupt: async () => null, models }, calls, modeSettings('swap', 'terminal'))]);
    const one = await opened(app, 'swap');
    const { page, sessionId } = one;
    const launch = app.store.sessions.session(sessionId)!.launchId ?? null;
    const frames: string[] = [];
    const stream = app.conversation!(page, (frame) => frames.push(frame))!;
    const chip = () => decoded(frames).flatMap((event) => (event.type === 'session' ? [event.session] : event.type === 'hello' ? (event.sessions ?? []) : [])).filter((one) => one.id === sessionId).at(-1)?.model;

    closers.push(() => stream.close());
    app.store.sessions.updateSession(sessionId, { state: 'ended' });
    expect((await applyChoice(app, one, 'x', { effort: 'high' })).body).toEqual({ error: 'Send a message to resume this session on these settings.' });

    const sent = await sendWith(app, one, 'm', { model: { id: 'm-2' }, effort: 'high' });

    expect(sent).toMatchObject({ status: 200 });
    // The made-up harness cannot resume: the message comes back with why, and the record the resume would start on keeps the choice.
    await vi.waitFor(() =>
      expect(decoded(frames).some((event) => event.type === 'message' && event.message.delivery === 'not-sent' && event.message.error === "Session ended; it can't be resumed.")).toBe(true),
    );
    expect(calls.asked).toEqual([]);
    expect(app.store.sessions.session(sessionId)).toMatchObject({ state: 'ended', launchId: launch, requested: { id: 'm-2' }, launched: 'm-2', effort: 'high' });
    await vi.waitFor(() => expect(chip()).toEqual({ model: 'm-2', effort: 'high', speed: null, requested: { id: 'm-2' }, switches: { model: true, effort: true, speed: false }, readOnly: null }));

    calls.resumes = false;
    expect((await sendWith(app, one, 'n', { effort: 'low' })).body).toEqual({ error: CANNOT_RESUME });
    expect(app.store.sessions.session(sessionId)).toMatchObject({ effort: 'high' });
    void page;
  });

  it("writes the effort an older build's session runs at with a model switch, since its record names none", async () => {
    const calls: Calls = { closed: [], answers: [], asked: [] };
    const listed = (id: string): HarnessModel => ({ harness: 'swap', id, label: id.toUpperCase(), coding: null, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in' });

    calls.models = [listed('m-2'), listed('m-1')];

    const models = { switches: () => ({ model: true, effort: true, speed: false, restarts: true as const }), running: () => ({ model: 'm-1', effort: 'high', speed: null }), switch: async (): Promise<void> => Promise.reject(new Error('A restart never switches in place.')) };
    const app = await serverWith([madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), { requests: () => [], answer: async () => {}, interrupt: async () => null, models }, calls, modeSettings('swap', 'terminal'))]);
    const one = await idle(app, 'swap');
    const { sessionId } = one;

    app.store.sessions.updateSession(sessionId, { requested: null, launched: null, effort: null });
    expect(await applyChoice(app, one, 'm', { model: { id: 'm-2' } })).toMatchObject({ status: 200, body: { applied: true } });
    expect(app.store.sessions.session(sessionId)).toMatchObject({ launched: 'm-2', effort: 'high' });
  });

  it("takes a New session mode only for a harness that switches, keeping it for that session's start", async () => {
    const calls: Calls = { closed: [], answers: [], prepared: [] };
    const adapter = { requests: () => [], answer: async () => {}, interrupt: async () => null };
    const app = await serverWith([
      madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), adapter, calls, modeSettings('swap', 'structured')),
      madeUp('kite', { run: 'together' }, { run: 'together' }, adapter, calls),
    ]);
    const page = app.page!.opened(false, 'operator');

    closers.push(() => app.windowClosed!(page));
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'k', folder: temp.home, harness: 'kite', model: 'kite-1', prompt: 'Tidy up', mode: 'terminal' })).toMatchObject({ status: 400 });
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 's', folder: temp.home, harness: 'swap', model: 'swap-1', prompt: 'Tidy up', mode: 'terminal' })).toMatchObject({ status: 200 });
    // The same opId with another mode is another request.
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 's', folder: temp.home, harness: 'swap', model: 'swap-1', prompt: 'Tidy up', mode: 'structured' })).toMatchObject({ status: 409 });
    await vi.waitFor(() => expect(calls.prepared).toEqual(['swap terminal']));
  });
});