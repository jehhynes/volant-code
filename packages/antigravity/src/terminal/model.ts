import { screenLines } from '@volant/core/terminal/screenLines';
import type { ConversationPorts } from '@volant/domain/contract/conversation';
import type { Session } from '@volant/domain/model';
import type { HarnessModels } from '@volant/shared/models';
import { ANTIGRAVITY_ID, reverse, splitVariant, variantOf } from '../models.js';
import type { HookEvent } from '../sessions/events.js';
import type { AgyObserver } from '../sessions/observer.js';
import { agyOf } from '../view.js';
import { runsVariant } from './switch.js';

export interface TerminalModelDeps {
  observer: Pick<AgyObserver, 'hooks'>;
  /** The harness's latest model list, which reverse-maps the model `agy` reports. */
  models(): HarnessModels | null;
}

/** The model and effort each terminal session runs, as its hooks report it and as switches typed in its Console change it. */
export class TerminalModel {
  /** The model and effort each session's launch last reported in its hooks, and so already sent to `modelSwitched`. */
  readonly #running = new Map<string, { launch: string; model: string; effort: string | null }>();
  /** The last hook event of each session typed onto another model, whose model report the switch made stale. */
  readonly #switchedAt = new Map<string, HookEvent | null>();
  /** The last report of each session sent to `modelSwitched`, so one is sent once. */
  readonly #sent = new Map<string, string>();

  constructor(
    private readonly ports: Pick<ConversationPorts, 'store' | 'screen' | 'modelSwitched'>,
    private readonly deps: TerminalModelDeps,
  ) {}

  /** What the session's current launch runs; null while nothing has said. */
  running(session: Session): { model: string; effort: string | null; speed: null } | null {
    const found = this.#running.get(session.id);

    return found === undefined || found.launch !== session.launchId ? null : { model: found.model, effort: found.effort, speed: null };
  }

  /** A switch typed for the server took: it runs until a hook event after the switch names a model; the last one before it names the old one. */
  switched(session: Session, model: string, effort: string | null): void {
    this.#running.set(session.id, { launch: session.launchId!, model, effort });
    this.#switchedAt.set(session.id, this.deps.observer.hooks(session.launchId!).last);
    this.#sent.delete(session.id);
  }

  /** Reads the model the session's hooks name, and reports one that differs from the session's record. */
  async read(session: Session): Promise<void> {
    const hooks = session.launchId == null || agyOf(session, ANTIGRAVITY_ID)?.restarting !== undefined ? null : this.deps.observer.hooks(session.launchId);

    if (this.#switchedAt.has(session.id)) {
      if (hooks === null || hooks.last === this.#switchedAt.get(session.id) || hooks.last?.model == null) return;
      this.#switchedAt.delete(session.id);
    }

    if (hooks?.model == null) return;
    if (await this.#outdated(session, hooks.model)) this.#switchedAt.set(session.id, hooks.last);
    else this.#reported(session, hooks.model);
  }

  close(): void {
    this.#sent.clear();
  }

  /**
   * Whether the hooks' model differs from the record while the status line shows the record's variant: a switch typed since the hook event, as
   * by a server that stopped before the next one, which a model hook from before would otherwise undo.
   */
  async #outdated(session: Session, name: string): Promise<boolean> {
    const fresh = this.ports.store.sessions.session(session.id) ?? session;
    const mapped = this.#mapped(name);

    if (!fresh.launched || (fresh.launched === mapped.model && (fresh.effort ?? null) === mapped.effort)) return false;

    const snapshot = await this.ports.screen(session.id, 0).catch(() => null);

    return snapshot !== null && runsVariant((await screenLines(snapshot)).drawn, variantOf(fresh.launched, fresh.effort ?? null));
  }

  #mapped(name: string): { model: string; effort: string | null } {
    const list = this.deps.models();

    return (list === null ? null : reverse(name, list.models)) ?? splitVariant(name);
  }

  /**
   * The model the launch's hooks say the session runs, against the session's record read now: a difference, such as a `/model` made in the
   * Console or a restart whose old process kept running, goes to `modelSwitched` once, so a resume starts on what runs; a name no listed
   * variant gives is kept as it is. A restart under way, or a launch the session no longer runs under, reports nothing.
   */
  #reported(polled: Session, name: string): void {
    const session = this.ports.store.sessions.session(polled.id) ?? polled;
    const launch = polled.launchId!;

    if (session.launchId !== launch || agyOf(session, ANTIGRAVITY_ID)?.restarting !== undefined) return;

    const mapped = this.#mapped(name);
    // Sent once per pair of what runs and what the record says, so a record changed since, as by a restart that failed, is set right again.
    const key = `${launch}:${mapped.model}:${mapped.effort ?? ''}:${session.launched ?? ''}:${session.effort ?? ''}`;

    this.#running.set(session.id, { launch, ...mapped });

    if ((session.launched === mapped.model && (session.effort ?? null) === mapped.effort) || this.#sent.get(session.id) === key) return;

    this.#sent.set(session.id, key);
    this.ports.modelSwitched(session.id, session.launchId ?? null, { model: { requested: { id: mapped.model }, id: mapped.model }, effort: mapped.effort }, name);
  }
}
