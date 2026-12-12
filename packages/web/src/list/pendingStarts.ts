// The pending starts slice: each Start sent to another environment (`start-ticket`, docs/multi-environment.md § Starting a ticket in another
// environment) until an answer settles it, kept apart from the rows, which the notice may remove meanwhile, and on this device by the
// destination's ID, the request ID and the payload, so a reload keeps it. A lost answer leaves its outcome unknown, and nothing is sent again
// by itself: the operator's Check asks that environment for the outcome it recorded for the request ID, starting nothing, and Dismiss drops
// it. Only this module writes it.
import type { StartTicket } from '@volant/shared/routes/startTicketRoutes';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import type { Toast } from '../shell/toast.js';

/** Where the device keeps the pending starts. */
export const PENDING_STARTS_KEY = 'volant.pendingStarts';

/** One start sent to an environment: its destination by ID, with its address and machine name as the page last knew them, and what it sent. */
export interface PendingStart {
  readonly destination: string;
  readonly address: string;
  readonly machine: string;
  /** The request as sent, with its request ID (`opId`); every repeat sends it unchanged. */
  readonly input: StartTicket;
  /** The ticket's reference and title, for the notice. */
  readonly ref: string;
  readonly title: string;
  /** `sending` while a request is out; `unknown` once an answer was lost, or after a reload. */
  readonly state: 'sending' | 'unknown';
}

export interface PendingStartsDeps {
  environments: {
    all(): readonly { readonly environment: { readonly address: string; readonly own: boolean }; readonly link: { connected(): boolean; id(): string | null; state(): string } }[];
    subscribe(listener: () => void): () => void;
    /** Calls `start-ticket` at the environment with the ID `id`; null when the page does not reach it. */
    send(id: string, input: StartTicket): Promise<Called<{ workItemId: number }, Answer>> | null;
  };
  storage: Pick<DeviceStorage, 'readJson' | 'writeJson'>;
  /** Runs `listener` when another tab of this device changes the kept starts; returns its end. */
  storageChanged(listener: () => void): () => void;
  toast: Pick<Toast, 'show'>;
  /** Opens the work item a start made, in the environment at `address` (null for the page's own). */
  open(workItemId: number, address: string | null): void;
  readonly signal: AbortSignal;
}

/** The pending starts kept on the device that read as such, with the state the tab that wrote it gave, else unknown. */
function kept(value: unknown): PendingStart[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((one: Partial<PendingStart> | null) => {
    const input = one?.input as Partial<StartTicket> | undefined;
    const texts = [one?.destination, one?.address, one?.machine, one?.ref, one?.title, input?.opId, input?.project, input?.source, input?.kind, input?.sourceKey, input?.url];
    const nullable = [input?.shown, input?.playbook, input?.guidance];

    return texts.every((text) => typeof text === 'string') && nullable.every((text) => text === null || typeof text === 'string') ? [{ ...(one as PendingStart), state: one?.state === 'sending' ? 'sending' : 'unknown' }] : [];
  });
}

/**
 * Whether a failed answer is a refusal that settles the start, the environment having started nothing: a 4xx other than a sign-in gone (401),
 * refused for this page's sign-in or key (403), a request timeout (408) or too many requests (429). Anything else, such as no answer, a server
 * error or an answer the page could not read, leaves the outcome unknown until the operator's Check or Dismiss.
 */
export function refusal(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
}

/** Adds the pending starts slice to the store, with its selectors and its commands. */
export function pendingStarts(store: Store, deps: PendingStartsDeps) {
  // On load each kept start's outcome is unknown, since the page that sent it is gone.
  const slice = store.own<'pendingStarts', readonly PendingStart[]>('pendingStarts', kept(deps.storage.readJson(PENDING_STARTS_KEY)).map((one) => ({ ...one, state: 'unknown' })));
  /** The request IDs being sent now, which are not sent again until they answer. */
  const sending = new Set<string>();
  /** The request IDs pressed on this page, whose work item opens when it answers. */
  const pressed = new Set<string>();
  /** Whether a start can go to an environment now: its stream is live, so its `hello` gave the page key and its handshake fit. */
  const ready = (link: { connected(): boolean; state(): string }): boolean => link.connected() && link.state() === 'live';
  /** The kept starts as the device holds them now, each with its state on this page, else as kept. */
  const read = (): readonly PendingStart[] => kept(deps.storage.readJson(PENDING_STARTS_KEY)).map((one) => slice.get().find((mine) => mine.input.opId === one.input.opId) ?? one);
  /**
   * Changes the kept starts as the device holds them now, so a start another tab of this device added or settled meanwhile is kept or stays
   * gone, and shows them.
   */
  const update = (change: (all: readonly PendingStart[]) => readonly PendingStart[]): void => {
    const next = change(read());

    deps.storage.writeJson(PENDING_STARTS_KEY, next);
    slice.set(next);
  };
  const change = (opId: string, patch: ((one: PendingStart) => PendingStart) | null): void =>
    update((all) => all.flatMap((one) => (one.input.opId !== opId ? [one] : patch === null ? [] : [patch(one)])));
  const settle = (start: PendingStart, answer: Called<{ workItemId: number }, Answer>, check: boolean): void => {
    const opId = start.input.opId;

    // A start removed meanwhile, with its environment or by another tab's answer, is settled already: its answer opens and says nothing.
    if (!read().some((one) => one.input.opId === opId)) {
      pressed.delete(opId);
      return;
    }

    if ('value' in answer) {
      change(opId, null);

      const reached = deps.environments.all().find((one) => one.link.id() === start.destination);

      if (pressed.delete(opId) && reached !== undefined) {
        deps.open(answer.value.workItemId, reached.environment.own ? null : reached.environment.address);
      }
    } else if (check && answer.failed.status === 404) {
      // No record of the request: its outcome stays unknown until the operator looks at that environment.
      change(opId, (one) => ({ ...one, state: 'unknown' }));
      pressed.delete(opId);
      deps.toast.show(`${start.machine}: ${String(answer.failed.body['error'] ?? 'no record of that start.')}`, 'warning');
    } else if (refusal(answer.failed.status)) {
      change(opId, null);
      pressed.delete(opId);
      deps.toast.show(`${start.machine} did not start ${start.ref}: ${String(answer.failed.body['error'] ?? `status ${answer.failed.status}`)}`, 'warning');
    } else {
      // A start pressed here whose answer was lost still opens its work item when a later answer comes.
      change(opId, (one) => ({ ...one, state: 'unknown' }));
    }
  };
  /** Sends a start to its environment, unless it is out already; one the page does not reach now keeps its outcome unknown. */
  const send = (start: PendingStart, check = false): void => {
    const opId = start.input.opId;

    if (sending.has(opId)) {
      return;
    }

    const asked = deps.environments.send(start.destination, check ? { ...start.input, check: true } : start.input);

    if (asked === null) {
      change(opId, (one) => ({ ...one, state: 'unknown' }));
      return;
    }

    sending.add(opId);
    void asked.then(
      (answer) => {
        sending.delete(opId);
        settle(start, answer, check);
      },
      () => {
        sending.delete(opId);
        change(opId, (one) => ({ ...one, state: 'unknown' }));
      },
    );
  };

  // An environment removed from the device takes its starts with it.
  deps.signal.addEventListener(
    'abort',
    deps.environments.subscribe(() => {
      const ids = deps.environments.all().map((one) => one.link.id());

      // Only once every environment's ID is known, so the page's own before its first `hello` takes nothing with it.
      if (!ids.includes(null) && slice.get().some((one) => !ids.includes(one.destination))) {
        update((all) => all.filter((one) => ids.includes(one.destination)));
      }
    }),
  );

  // Another tab's start shows here too, and withholds Start from its ticket's row; one it settled leaves here too.
  deps.signal.addEventListener('abort', deps.storageChanged(() => slice.set(read())));

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,
    /** The starts whose outcome is unknown, for the list's notices. */
    unknown: (): readonly PendingStart[] => slice.get().filter((one) => one.state === 'unknown'),
    /** The pending start of a ticket of the project, by the ticket's URL; null with none. */
    of: (project: string, url: string): PendingStart | null => slice.get().find((one) => one.input.project === project && one.input.url === url) ?? null,

    // ---- Commands ----
    /**
     * The operator's Check of a start of unknown outcome: asks its environment for the outcome it recorded for the request ID, starting nothing;
     * a start it made opens, a refusal it kept drops the start, and no record keeps the outcome unknown.
     */
    check: (opId: string): void => {
      const start = read().find((one) => one.input.opId === opId && one.state === 'unknown');
      const reached = start === undefined ? undefined : deps.environments.all().find((one) => one.link.id() === start.destination);

      if (start === undefined) {
        slice.set(read());
      } else if (reached === undefined || !ready(reached.link)) {
        deps.toast.show(`${start.machine} is not connected; check again once it is.`, 'warning');
      } else {
        pressed.add(opId);
        change(opId, (one) => ({ ...one, state: 'sending' }));
        send({ ...start, state: 'sending' }, true);
      }
    },
    /** The operator's Dismiss of a start of unknown outcome: forgets it, so its ticket offers Start again. */
    dismiss: (opId: string): void => change(opId, null),
    /** Sends a start to the environment `destination`, kept until an answer settles it; its work item opens when it answers. */
    start: (start: Omit<PendingStart, 'state'>): void => {
      const next: PendingStart = { ...start, state: 'sending' };
      const earlier = read().find((one) => one.input.project === start.input.project && one.input.url === start.input.url);

      // Another tab of this device may have sent a start of the ticket since this one drew its row.
      if (earlier !== undefined) {
        slice.set(read());
        deps.toast.show(`A start of ${earlier.ref} in ${earlier.machine} is already waiting for its answer.`, 'warning');
        return;
      }


      pressed.add(start.input.opId);
      update((all) => [...all.filter((one) => one.input.opId !== start.input.opId), next]);
      send(next);
    },
  };
}

export type PendingStarts = ReturnType<typeof pendingStarts>;
