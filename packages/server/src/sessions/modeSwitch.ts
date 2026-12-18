import { randomUUID } from 'node:crypto';
import type { HarnessKind, HarnessSessionView, SwitchStep } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { INTERRUPT, SWITCH_MODEL, SWITCH_PERMISSIONS } from '@volant/shared/routes/sessionInputRoutes';
import type { Interrupt, Restart, SwitchModel, SwitchPermissions } from '@volant/shared/routes/sessionInputRoutes';
import type { SwitchRequest } from '@volant/shared/models';
import type { LogLevel } from '@volant/domain/contract/log';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { SessionLanes } from './lanes.js';
import { Repeats } from '../routes/repeats.js';
import type { RepeatPorts } from '../routes/repeats.js';

/** Why a session cannot restart: its harness does not switch modes. */
export const NO_SWITCH = 'This session does not switch modes.';

export interface ModeSwitchDeps {
  session(id: string): Session | null;
  /** The session's harness, as registered; undefined for one that is not. */
  harness(session: Session): Pick<HarnessKind, 'switchMode'> | undefined;
  harnessView(session: Session): HarnessSessionView;
  /** Why the harness's status refuses a switch's new leg, which runs its program at once, as a Checking harness does; null when it may run. */
  harnessRefusal(harness: string): string | null;
  lanes: Pick<SessionLanes, 'run'>;
  /** Applies a switch step to the flow: why it was refused, or null. */
  step(sessionId: string, step: SwitchStep): string | null;
  newLaunchId?(): string;
  sessionsChanged(): void;
  log(line: string, level?: LogLevel): void;
}

/**
 * Restarts a session on its harness's `switchMode` into the mode it runs in, so the resume starts on the model and effort its record names:
 * checks the session's view and state now (rule 14), then runs in the session's lane, reporting each step to the flow. A Stop takes the lane from it, and its deadline invalidates it, as for a resume.
 */
export class ModeSwitch {
  constructor(private readonly deps: ModeSwitchDeps) {}

  /**
   * `recheck`: why the page no longer shows the session, or null; checked again in the lane with the launch the request was admitted against, so
   * a queued restart never restarts a session the page moved from or one relaunched meanwhile. `record` writes the choice once the restart has
   * begun, before the old process ends.
   */
  async restart(sessionId: string, consent: Restart, recheck: () => string | null, record: () => void, permissionMode?: string): Promise<{ error: string; background?: true } | null> {
    const refused = this.#refusal(sessionId);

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
        const again = this.#refusal(sessionId);

        if (again !== null || session === null) {
          return { error: again ?? 'The session is gone.' };
        }

        const moved = recheck();

        if (moved !== null || session.launchId !== admitted) {
          return { error: moved ?? 'The session was relaunched meanwhile; check it and switch again.' };
        }

        const view = this.deps.harnessView(session).modes;
        const to = view.run === 'together' ? 'terminal' : view.mode;
        const answer = await this.deps.harness(session)!.switchMode!(
          { sessionId, to, launchId: session.launchId!, nextLaunchId: this.deps.newLaunchId?.() ?? randomUUID(), endsBackgroundWork: consent.endsBackgroundWork === true, interruptsTurn: consent.interruptsTurn === true, ...(permissionMode === undefined ? {} : { permissionMode }) },
          async (step) => {
            // The harness may have become unavailable while the restart read its state: refused here, the old process keeps running.
            const stepRefused = (step.step === 'begun' ? this.deps.harnessRefusal(session.harness) : null) ?? this.deps.step(sessionId, step);

            if (stepRefused === null && step.step === 'begun') record();
            return stepRefused;
          },
          { current: () => operation.current() && !late.late },
        );

        this.deps.sessionsChanged();
        return answer;
      },
      (deadlineMs) => {
        late.late = true;
        this.deps.log(`session ${sessionId}: the restart did not finish within ${deadlineMs / 1000} seconds`, 'warn');
        return { error: `The switch did not finish within ${deadlineMs / 1000} seconds; the session may still be switching. Check it in a moment.` };
      },
      () => {
        late.late = true;
        return { error: 'The session was stopped while it switched.' };
      },
    );
  }

  /** Why the session cannot restart now, from its stored state and its harness's view; null when it may try. */
  #refusal(sessionId: string): string | null {
    const session = this.deps.session(sessionId);

    if (session === null) {
      return 'The session is gone.';
    }

    const view = this.deps.harnessView(session);

    // A harness of one mode restarts in it; one whose sessions run both modes at once has no process to restart alone.
    if (view.modes.run === 'together' || this.deps.harness(session)?.switchMode === undefined) {
      return NO_SWITCH;
    }

    // A restart ends the running process before it starts the new one, so it needs a harness that may start one.
    return (view.modes.run === 'switch' ? view.modes.switchRefusal : null) ?? (session.launchId == null ? 'The session has no process to switch.' : null) ?? this.deps.harnessRefusal(session.harness);
  }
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
/** The page's `switch-model` route: the conversation service's `switchModel` for the page's session. */
export function switchModelRoute(
  switchModel: (scope: SessionScope, launch: string | null, to: SwitchRequest | null, consent: Restart) => Promise<{ switched: 'confirmed' | 'pending' | 'undone' } | { error: string }>,
  ports: RepeatPorts,
): RouteHandler {
  const repeats = new Repeats<{ switched: 'confirmed' | 'pending' | 'undone' }>('switch-model', ports);

  return handleSessionRoute(SWITCH_MODEL, (input: SwitchModel, scope: SessionScope) =>
    repeats.run(scope.key, input.opId, [input.sessionId, input.launch, JSON.stringify(input.to), input.endsBackgroundWork === true, input.interruptsTurn === true], async () => {
      const result = await switchModel(scope, input.launch, input.to, { endsBackgroundWork: input.endsBackgroundWork === true, interruptsTurn: input.interruptsTurn === true });

      return 'error' in result ? { status: 409, body: { error: result.error } } : { status: 200, body: result };
    }),
  );
}

export function switchPermissionsRoute(switchMode: (scope: SessionScope, input: SwitchPermissions) => Promise<string | null>, ports: RepeatPorts): RouteHandler {
  const repeats = new Repeats<{ switched: true }>('switch-permissions', ports);

  return handleSessionRoute(SWITCH_PERMISSIONS, (input, scope) =>
    repeats.run(scope.key, input.opId, [input.sessionId, input.launch, input.mode, input.restart === true, input.endsBackgroundWork === true, input.interruptsTurn === true], async () => {
      const error = await switchMode(scope, input);
      return error === null ? { status: 200, body: { switched: true } } : { status: 409, body: { error } };
    }),
  );
}
