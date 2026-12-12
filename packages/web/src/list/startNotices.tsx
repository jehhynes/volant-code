// The list's notice for each Start sent to another environment whose answer was lost (pendingStarts.ts): its outcome is unknown until the
// operator's Check asks that environment about the same request, or Dismiss drops it (docs/multi-environment.md § Starting a ticket in another
// environment).
import type { VNode } from 'preact';
import type { PendingStarts } from './pendingStarts.js';

/** A notice per start of unknown outcome in the open project, naming the ticket and the environment, with Check and Dismiss; none while every start is answered. */
export function PendingStartNotices({ starts, project }: { starts: Pick<PendingStarts, 'unknown' | 'check' | 'dismiss'>; project: string | null }): VNode | null {
  const unknown = starts.unknown().filter((one) => one.input.project === project);

  return unknown.length === 0 ? null : (
    <ul class="environment-notices start-notices" aria-label="Starts in other environments">
      {unknown.map((one) => (
        <li class="environment-notice start-notice" data-environment={one.address} key={one.input.opId} title={one.title}>
          {`Start of ${one.ref} in ${one.machine}: outcome unknown.`}{' '}
          <button type="button" class="link" data-action="start-check" onClick={() => starts.check(one.input.opId)}>
            Check
          </button>{' '}
          <button type="button" class="link" data-action="start-dismiss" title="Forget this start, so its ticket offers Start again" onClick={() => starts.dismiss(one.input.opId)}>
            Dismiss
          </button>
        </li>
      ))}
    </ul>
  );
}
