// Each Start sent to another environment (`start-ticket`, docs/multi-environment.md § Starting a ticket in another environment) while its
// answer is out. It is sent once under one request ID, as a local Start is; whatever came of it shows in the merged list. Only this module
// writes the slice.
import type { StartTicket } from '@volant/shared/routes/startTicketRoutes';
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

/** Whether a failed answer came from the environment, which then started nothing: any 4xx, or 503 while its server restarts. */
const refused = (status: number): boolean => (status >= 400 && status < 500) || status === 503;

/** Adds the slice of starts out to other environments to the store, with its selectors and its command. */
export function remoteStarts(store: Store, deps: RemoteStartsDeps) {
  const slice = store.own<'remoteStarts', readonly RemoteStart[]>('remoteStarts', []);
  const done = (opId: string): void => slice.set(slice.get().filter((one) => one.input.opId !== opId));
  const lost = (start: RemoteStart): void => deps.toast.show(`${start.machine} did not answer; its list shows whether the work started.`, 'warning');

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,
    /** The start out for a ticket of the project, by the ticket's URL; null with none. */
    of: (project: string, url: string): RemoteStart | null => slice.get().find((one) => one.input.project === project && one.input.url === url) ?? null,

    // ---- Commands ----
    /** Sends a start to its environment once; its work item opens when it answers, and a refusal or no answer shows in a toast. */
    start: (start: RemoteStart): void => {
      // Start is withheld from the row while one is out, so a second press of the ticket sends nothing.
      if (slice.get().some((one) => one.input.project === start.input.project && one.input.url === start.input.url)) {
        return;
      }

      const asked = deps.send(start.destination, start.input);

      if (asked === null) {
        deps.toast.show(`${start.machine} is not connected, so ${start.ref} did not start.`, 'warning');
        return;
      }

      slice.set([...slice.get(), start]);
      void asked.then(
        (answer) => {
          done(start.input.opId);

          if ('value' in answer) {
            deps.open(answer.value.workItemId, start.destination);
          } else if (refused(answer.failed.status)) {
            deps.toast.show(`${start.machine} did not start ${start.ref}: ${String(answer.failed.body['error'] ?? `status ${answer.failed.status}`)}`, 'warning');
          } else {
            lost(start);
          }
        },
        () => {
          done(start.input.opId);
          lost(start);
        },
      );
    },
  };
}

export type RemoteStarts = ReturnType<typeof remoteStarts>;
