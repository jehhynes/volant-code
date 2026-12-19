// Seen marks: what the page tells the server the operator sees. While the page is focused and visible, an unread
// reply in view for `SEEN_MS` is reported seen (`seen`). Its timer ends with `signal`.
import { SEEN } from '@volant/shared/routes/selectionRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { keyText } from '../connection/environment.js';
import { useAfterDraw } from '../shell/frame.js';
import type { SessionSlice } from './sessionSlice.js';

/** How long an unread reply must be visible on a focused page before it counts as seen. */
export const SEEN_MS = 1_000;
const SEEN_CHECK_MS = 250;

export interface SeenMarksPorts {
  /** The shown environment's commands, which mark what is seen. */
  post: Post<Answer>;
  /** The panes in view: the conversation's, and on a wide page the column beside it. */
  panes(): readonly HTMLElement[];
  now(): number;
  signal: AbortSignal;
}

export function seenMarks(session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'key'>, ports: SeenMarksPorts) {
  const visibleSince = new Map<string, number>();
  const reported = new Set<string>();
  let seenFor: string | null = null;
  let hostFocused = false;
  const focusedVisible = (): boolean => document.visibilityState !== 'hidden' && (document.hasFocus() || hostFocused);

  /** Reports the unread items in view long enough, and starts the time of those just come into view. */
  const check = (): void => {
    const scope = session.scope();
    const shown = session.session();
    // The page key names the environment shown, so equal generations and session IDs of two environments differ.
    const key = scope === null || shown === null ? null : `${keyText(connection.key())} ${scope.scopeGen} ${shown.id}`;

    if (key !== seenFor) {
      seenFor = key;
      reported.clear();
      visibleSince.clear();
    }

    if (key === null || !focusedVisible()) {
      visibleSince.clear();
      return;
    }

    const visible = ports
      .panes()
      .flatMap((pane) => {
        const box = pane.getBoundingClientRect();

        return [...pane.querySelectorAll<HTMLElement>('[data-unread]')].filter((element) => {
          // A reply in a closed group is not drawn, though a browser may still give it a box; its group's line stands for it, and only while
          // the group is closed. The fold's own state decides, since the operator opens and closes it without a redraw.
          if (element.closest('details:not([open])') !== null || element.querySelector(':scope > details.updates-fold[open]') !== null) {
            return false;
          }

          const rect = element.getBoundingClientRect();
          const inView = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);

          return box.height === 0 || (inView > 0 && inView >= Math.min(rect.height, box.height) / 2);
        });
      })
      // A closed group of progress replies names every unread reply it holds.
      .flatMap((element) => element.dataset['unread']!.split(' '))
      .filter((id, index, ids) => !reported.has(id) && ids.indexOf(id) === index);
    const now = ports.now();

    for (const id of [...visibleSince.keys()].filter((id) => !visible.includes(id))) {
      visibleSince.delete(id);
    }

    const due: string[] = [];

    for (const id of visible) {
      const since = visibleSince.get(id) ?? now;

      visibleSince.set(id, since);

      if (now - since >= SEEN_MS) {
        due.push(id);
      }
    }

    const current = session.session();

    if (due.length > 0 && current !== null) {
      for (const id of due) {
        reported.add(id);
        visibleSince.delete(id);
      }

      void call(ports.post, SEEN, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, ids: due }).then((answer) => {
        if ('failed' in answer) {
          for (const id of due) {
            reported.delete(id);
          }
        }
      });
    }
  };
  const timer = setInterval(check, SEEN_CHECK_MS);

  ports.signal.addEventListener('abort', () => clearInterval(timer));
  window.addEventListener('focus', check, { signal: ports.signal });
  window.addEventListener('blur', check, { signal: ports.signal });
  document.addEventListener('visibilitychange', check, { signal: ports.signal });

  return {
    /**
     * In the page's tree, while it shows a work item: checks what is seen once each draw is done (`useAfterDraw`).
     */
    Check: (): null => {
      useAfterDraw(check);
      return null;
    },
    /** Checks what is seen now, as a stream of the environment shown opens again. */
    check,
    /** The extension's host says whether it has the focus, which counts as the page's. */
    hostFocus: (focused: boolean): void => {
      hostFocused = focused;
      check();
    },
  };
}

export type SeenMarks = ReturnType<typeof seenMarks>;
