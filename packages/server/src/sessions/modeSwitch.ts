import { randomUUID } from 'node:crypto';
import type { ProviderKind, ProviderSessionView, SwitchStep } from '@volant/domain/contract/provider';
import type { Session, SessionMode } from '@volant/domain/model';
import { REFUSAL } from '@volant/shared/routes/route';
import { INTERRUPT, SWITCH_MODE } from '@volant/shared/routes/sessionInputRoutes';
import type { Interrupt, SwitchMode } from '@volant/shared/routes/sessionInputRoutes';
import type { LogLevel } from '@volant/domain/contract/log';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { SessionLanes } from './lanes.js';
import { pageClosed } from '../access/pageScopes.js';
import type { Store } from '../db/store.js';
import { OPERATION_REUSED, operationKey } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';

/** Why a session cannot switch: its provider does not switch modes, or it already runs in the mode asked for. */
export const NO_SWITCH = 'This session does not switch modes.';

export interface ModeSwitchDeps {
  session(id: string): Session | null;
  /** The session's provider, as registered; undefined for one that is not. */
  provider(session: Session): Pick<ProviderKind, 'switchMode'> | undefined;
  providerView(session: Session): ProviderSessionView;
  lanes: Pick<SessionLanes, 'run'>;
  /** Applies a switch step to the flow: why it was refused, or null. */
  step(sessionId: string, step: SwitchStep): string | null;
  newLaunchId?(): string;
  sessionsChanged(): void;
  log(line: string, level?: LogLevel): void;
}

/**
 * Switches a session's mode for the page (`SWITCH_MODE`): checks the request against the session's view and state now (rule 14), then runs its
 * provider's `switchMode` in the session's lane, reporting each step to the flow. A Stop takes the lane from it, and its deadline invalidates it,
 * as for a resume.
 */
export class ModeSwitch {
  constructor(private readonly deps: ModeSwitchDeps) {}

  /**
   * `recheck`: why the page no longer shows the session, or null; checked again in the lane with the launch the request was admitted against, so
   * a queued switch never switches a session the page moved from or one relaunched meanwhile.
   */
  async switch(sessionId: string, to: SessionMode, endsBackgroundWork: boolean, recheck: () => string | null = () => null): Promise<{ error: string; background?: true } | null> {
    const refused = this.#refusal(sessionId, to);

    if (refused !== null) {
      return { error: refused };
    }

    const admitted = this.deps.session(sessionId)?.launchId ?? null;

    const late = { late: false };

    return this.deps.lanes.run<{ error: string; background?: true } | null>(
      sessionId,
      'switch',
      async (operation) => {
        // Checked again in the lane: an operation before it may have changed the session.
        const session = this.deps.session(sessionId);
        const again = this.#refusal(sessionId, to);

        if (again !== null || session === null) {
          return { error: again ?? 'The session is gone.' };
        }

        const moved = recheck();

        if (moved !== null || session.launchId !== admitted) {
          return { error: moved ?? 'The session was relaunched meanwhile; check it and switch again.' };
        }

        const kind = this.deps.provider(session)!;
        const answer = await kind.switchMode!(
          { sessionId, to, launchId: session.launchId!, nextLaunchId: this.deps.newLaunchId?.() ?? randomUUID(), endsBackgroundWork },
          async (step) => this.deps.step(sessionId, step),
          { current: () => operation.current() && !late.late },
        );

        this.deps.sessionsChanged();
        return answer;
      },
      (deadlineMs) => {
        late.late = true;
        this.deps.log(`session ${sessionId}: the switch to ${to} did not finish within ${deadlineMs / 1000} seconds`, 'warn');
        return { error: `The switch did not finish within ${deadlineMs / 1000} seconds; the session may still be switching. Check it in a moment.` };
      },
      () => {
        late.late = true;
        return { error: 'The session was stopped while it switched.' };
      },
    );
  }

  /** Why the session cannot switch to `to` now, from its stored state and its provider's view; null when it may try. */
  #refusal(sessionId: string, to: SessionMode): string | null {
    const session = this.deps.session(sessionId);

    if (session === null) {
      return 'The session is gone.';
    }

    const view = this.deps.providerView(session);

    if (view.modes.run !== 'switch' || this.deps.provider(session)?.switchMode === undefined || view.modes.mode === to) {
      return NO_SWITCH;
    }

    return view.modes.switchRefusal ?? (session.launchId == null ? 'The session has no process to switch.' : null);
  }
}

/** The answer a claimed command stores until its outcome is known. */
const PENDING = '{"pending":true}';

/** Why a repeat of a command a stopped server claimed but never answered is not run again: it may have acted already. */
export const OUTCOME_UNKNOWN = 'The server restarted before this finished, so Volant Code does not know whether it happened. Check the session before trying again.';

/** The operations a command claims before it acts and settles with its answer. */
export type ClaimedOperations = Operations & Pick<Store['operations'], 'settle'>;

/** What the routes' repeats read and record: the stored operations, the sign-in holding a page key, and the clock. */
export interface RepeatPorts {
  operations: ClaimedOperations;
  actor(key: string): string | null;
  now(): number;
}

/**
 * Answers a repeat of a command's `opId` from the same sign-in, also after a reconnect or a server restart, so a retry after a lost answer never
 * interrupts or switches twice: the command is claimed in the operations table before it acts and settled with its answer. A repeat while it runs
 * shares its answer; one after a restart that left it unanswered is refused as unknown and never run; one with other input is refused.
 */
class Repeats<T> {
  readonly #running = new Map<string, Promise<RouteReply<T>>>();

  constructor(
    private readonly command: string,
    private readonly ports: RepeatPorts,
  ) {}

  run(pageKey: string, opId: string, input: unknown, work: () => Promise<RouteReply<T>>): Promise<RouteReply<T>> {
    const actor = this.ports.actor(pageKey);

    if (actor === null) {
      return Promise.resolve(pageClosed() as RouteReply<T>);
    }

    const key = operationKey(actor, this.command, opId, input);
    const id = `${actor}\n${opId}`;
    const earlier = this.ports.operations.find(actor, this.command, opId);

    if (earlier !== null) {
      if (earlier.input !== key.input) {
        return Promise.resolve({ status: 409, body: { error: OPERATION_REUSED } });
      }

      return this.#running.get(id) ?? Promise.resolve(earlier.result === PENDING ? { status: 409, body: { error: OUTCOME_UNKNOWN } } : (JSON.parse(earlier.result) as RouteReply<T>));
    }

    this.ports.operations.save(actor, this.command, opId, { input: key.input, result: PENDING }, this.ports.now());

    // A command that throws stays claimed and unsettled: whether it acted is unknown, so a repeat says so.
    const answer = work()
      .then((reply) => {
        this.ports.operations.settle(actor, this.command, opId, JSON.stringify(reply));
        return reply;
      })
      .finally(() => this.#running.delete(id));

    this.#running.set(id, answer);
    return answer;
  }
}

/** The page's `switch-mode` route. */
export function switchModeRoute(modes: Pick<ModeSwitch, 'switch'>, ports: RepeatPorts): RouteHandler {
  const repeats = new Repeats<{ switched: true }>('switch-mode', ports);

  return handleSessionRoute(SWITCH_MODE, (input: SwitchMode, scope: SessionScope) =>
    repeats.run(scope.key, input.opId, [input.sessionId, input.to, input.endsBackgroundWork === true], async () => {
      const refused = await modes.switch(scope.sessionId, input.to, input.endsBackgroundWork === true, () => {
        const moved = scope.recheck();

        return moved === null ? null : String((moved.body as { error?: unknown }).error ?? 'The page shows another conversation now.');
      });

      return refused === null ? { status: 200, body: { switched: true } } : { status: 409, body: { error: refused.error, ...(refused.background === true ? { code: REFUSAL.backgroundWork } : {}) } };
    }),
  );
}

/** The page's `interrupt` route: the conversation service's `interrupt` for the page's session. */
export function interruptRoute(interrupt: (scope: SessionScope) => Promise<string | null>, ports: RepeatPorts): RouteHandler {
  const repeats = new Repeats<{ interrupted: true }>('interrupt', ports);

  return handleSessionRoute(INTERRUPT, (input: Interrupt, scope: SessionScope) =>
    repeats.run(scope.key, input.opId, [input.sessionId], async () => {
      const why = await interrupt(scope);

      return why === null ? { status: 200, body: { interrupted: true } } : { status: 409, body: { error: why } };
    }),
  );
}