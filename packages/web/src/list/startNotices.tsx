// The list's notice for each Start sent to another environment whose answer was lost (pendingStarts.ts): its outcome is unknown until that
// environment answers the same request again (docs/multi-environment.md § Starting a ticket in another environment).
import type { VNode } from 'preact';
import type { PendingStarts } from './pendingStarts.js';
import { pendingText } from './startTargets.js';

/** A notice per start of unknown outcome in the open project, naming the ticket and the environment; none while every start is answered. */
export function PendingStartNotices({ starts, project }: { starts: Pick<PendingStarts, 'unknown'>; project: string | null }): VNode | null {
  const unknown = starts.unknown().filter((one) => one.input.project === project);

  return unknown.length === 0 ? null : (
    <ul class="environment-notices start-notices" aria-label="Starts in other environments">
      {unknown.map((one) => (
        <li class="environment-notice start-notice" data-environment={one.address} key={one.input.opId} title={one.title}>
          {pendingText(one.machine, one.ref, true)}
        </li>
      ))}
    </ul>
  );
}
