import { randomUUID } from 'node:crypto';
import type { HarnessKind, HarnessSessionView, SwitchStep } from '@volant/domain/contract/harness';
import type { Session, SessionMode } from '@volant/domain/model';
import { REFUSAL } from '@volant/shared/routes/route';
import { INTERRUPT, SWITCH_MODE, SWITCH_MODEL } from '@volant/shared/routes/sessionInputRoutes';
import type { Interrupt, Restart, SwitchMode, SwitchModel } from '@volant/shared/routes/sessionInputRoutes';
import type { SwitchRequest } from '@volant/shared/models';
import type { LogLevel } from '@volant/domain/contract/log';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { SessionLanes } from './lanes.js';
import { Repeats } from '../routes/repeats.js';
import type { RepeatPorts } from '../routes/repeats.js';

/** Why a session cannot switch: its harness does not switch modes, or it already runs in the mode asked for. */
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
 * Switches a session's mode for the page (`SWITCH_MODE`): checks the request against the session's view and state now (rule 14), then runs its
 * harness's `switchMode` in the session's lane, reporting each step to the flow. A Stop takes the lane from it, and its deadline invalidates it,
 * as for a resume.
 */
export class ModeSwitch {
  constructor(private readonly deps: ModeSwitchDeps) {}

  /**
   * `recheck`: why the page no longer shows the session, or null; checked again in the lane with the launch the request was admitted against, so
   * a queued switch never switches a session the page moved from or one relaunched meanwhile.
   */
  switch(sessionId: string, to: SessionMode, consent: Restart, recheck: () => string | null = () => null): Promise<{ error: string; background?: true } | null> {
    return this.#run(sessionId, to, consent, recheck, null);
  }

  /**
   * Stops the session's process and resumes it in its own mode, as a switch does, so the resume starts on the model and effort its record names:
   * `record` writes the choice once the switch has begun, before the old process ends.
   */
  restart(sessionId: string, consent: Restart, recheck: () => string | null, record: () => void): Promise<{ error: string; background?: true } | null> {
    const session = this.deps.session(sessionId);
    const modes = session === null ? null : this.deps.harnessView(session).modes;

    return modes?.run !== 'switch' ? Promise.resolve({ error: session === null ? 'The session is gone.' : NO_SWITCH }) : this.#run(sessionId, modes.mode, consent, recheck, record);
  }

  async #run(sessionId: string, to: SessionMode, consent: Restart, recheck: () => string | null, record: (() => void) | null): Promise<{ error: string; background?: true } | null> {
    const restarts = record !== null;
    const refused = this.#refusal(sessionId, to, restarts);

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
        const again = this.#refusal(sessionId, to, restarts);

        if (again !== null || session === null) {
          return { error: again ?? 'The session is gone.' };
        }

        const moved = recheck();

        if (moved !== null || session.launchId !== admitted) {
          return { error: moved ?? 'The session was relaunched meanwhile; check it and switch again.' };
        }

        const kind = this.deps.harness(session)!;
        const answer = await kind.switchMode!(
          { sessionId, to, launchId: session.launchId!, nextLaunchId: this.deps.newLaunchId?.() ?? randomUUID(), endsBackgroundWork: consent.endsBackgroundWork === true, interruptsTurn: consent.interruptsTurn === true },
          async (step) => {
            // The harness may have become unavailable while the switch read its state: refused here, the old process keeps running.
            const stepRefused = (step.step === 'begun' ? this.deps.harnessRefusal(session.harness) : null) ?? this.deps.step(sessionId, step);

            if (stepRefused === null && step.step === 'begun') record?.();
            return stepRefused;
          },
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

  /** Why the session cannot switch to `to`, or restart in it, now, from its stored state and its harness's view; null when it may try. */
  #refusal(sessionId: string, to: SessionMode, restarts: boolean): string | null {
    const session = this.deps.session(sessionId);

    if (session === null) {
      return 'The session is gone.';
    }

    const view = this.deps.harnessView(session);

    if (view.modes.run !== 'switch' || this.deps.harness(session)?.switchMode === undefined || (view.modes.mode === to) !== restarts) {
      return NO_SWITCH;
    }

    // A switch ends the running process before it starts the other leg, so it needs a harness that may start one.
    return view.modes.switchRefusal ?? (session.launchId == null ? 'The session has no process to switch.' : null) ?? this.deps.harnessRefusal(session.harness);
  }
}

/** The page's `switch-mode` route. */
export function switchModeRoute(modes: Pick<ModeSwitch, 'switch'>, ports: RepeatPorts): RouteHandler {
  const repeats = new Repeats<{ switched: true }>('switch-mode', ports);

  return handleSessionRoute(SWITCH_MODE, (input: SwitchMode, scope: SessionScope) =>
    repeats.run(scope.key, input.opId, [input.sessionId, input.to, input.endsBackgroundWork === true, input.interruptsTurn === true], async () => {
      const refused = await modes.switch(scope.sessionId, input.to, { endsBackgroundWork: input.endsBackgroundWork === true, interruptsTurn: input.interruptsTurn === true }, () => {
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
