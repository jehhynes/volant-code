import type { RouteReply } from './routeHandler.js';
import { pageClosed } from '../access/pageScopes.js';
import type { Store } from '../db/store.js';
import { OPERATION_REUSED, operationKey } from './operations.js';
import type { Operations } from './operations.js';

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
export class Repeats<T> {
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
