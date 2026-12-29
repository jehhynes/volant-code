// Each Start sent to another environment (`start-ticket`, docs/multi-environment.md § Starting a ticket in another environment) while its
// answer is out. It is sent once under one request ID, as a local Start is; whatever came of it shows in the merged list. Only this module
// writes the slice.
import type { StartTicket } from '@volant/shared/routes/startTicketRoutes';
import { t } from '../language/pageTexts.js';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { Store } from '../shell/store.js';
import type { Toast } from '../shell/toast.js';

/** One start out to an environment: its destination by ID and machine name, what it sent, and the ticket's reference for the toast. */
export interface RemoteStart {
  readonly destination: string;
  readonly machine: string;
  readonly ref: string;
  readonly input: StartTicket;
}

export interface RemoteStartsDeps {
  /** Calls `start-ticket` at the environment with the ID `id`; null when the page does not reach it. */
  send(id: string, input: StartTicket): Promise<Called<{ workItemId: number }, Answer>> | null;
  toast: Pick<Toast, 'show'>;
  /** Opens the work item a start made in the environment with the ID `id`. */
  open(workItemId: number, id: string): void;
}

/** What came of a start: done, refused with why, or unknown. */
export type RemoteOutcome = { readonly done: true } | { readonly refused: string } | { readonly unknown: string };

/** Whether a failed answer came from the environment, which then started nothing: any 4xx, or 503 while its server restarts. */
const refused = (status: number): boolean => (status >= 400 && status < 500) || status === 503;

/** Adds the slice of starts out to other environments to the store, with its selectors and its command. */
export function remoteStarts(store: Store, deps: RemoteStartsDeps) {
  const slice = store.own<'remoteStarts', readonly RemoteStart[]>('remoteStarts', []);
  const done = (opId: string): void => slice.set(slice.get().filter((one) => one.input.opId !== opId));
  const lostText = (start: RemoteStart): string => t('list.remote.noAnswer.error', { environment: start.machine });
  const lost = (start: RemoteStart): void => deps.toast.show(lostText(start), 'danger');

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,
    /** The start out for a ticket of the project, by the ticket's URL; null with none. */
    of: (project: string, url: string): RemoteStart | null => slice.get().find((one) => one.input.project === project && one.input.url === url) ?? null,

    // ---- Commands ----
    /**
     * Sends a start to its environment once; its work item opens when it answers, and a refusal or no answer shows in a toast. Answers what came
     * of it: done, refused with why, or unknown, as when no answer came.
     */
    start: async (start: RemoteStart): Promise<RemoteOutcome> => {
      // Start is withheld from the row while one is out, so a second press of the ticket sends nothing.
      if (slice.get().some((one) => one.input.project === start.input.project && one.input.url === start.input.url)) {
        return { refused: t('list.remote.onItsWay.error', { ticket: start.ref }) };
      }

      const asked = deps.send(start.destination, start.input);

      if (asked === null) {
        const why = t('list.remote.notConnected.error', { environment: start.machine, ticket: start.ref });

        deps.toast.show(why, 'danger');
        return { refused: why };
      }

      slice.set([...slice.get(), start]);

      try {
        const answer = await asked;

        done(start.input.opId);

        if ('value' in answer) {
          deps.open(answer.value.workItemId, start.destination);
          return { done: true };
        }

        if (refused(answer.failed.status)) {
          const why = t('list.remote.refused.error', { environment: start.machine, ticket: start.ref, why: String(answer.failed.body['error'] ?? t('list.remote.status.error', { status: String(answer.failed.status) })) });

          deps.toast.show(why, 'danger');
          return { refused: why };
        }
      } catch {
        done(start.input.opId);
      }

      lost(start);
      return { unknown: lostText(start) };
    },
  };
}

export type RemoteStarts = ReturnType<typeof remoteStarts>;
