// The list's notices about the open project (docs/multi-environment.md § The web UI): when two environments name different managing
// environments, one leaves it out, or its manager is not reached. The project selector is the list header's title (projectSelector.tsx).
import type { VNode } from 'preact';
import type { ListSlice } from './listSlice.js';

/** Names as a sentence lists them: `a`, `a and b`, `a, b and c`. */
const listed = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

/** The warnings about the open project; nothing while there is none. */
export function ProjectBar({ list }: { list: Pick<ListSlice, 'projects' | 'project' | 'managedTwice' | 'managing' | 'managerLeftOut'> }): VNode | null {
  const projects = list.projects();
  const open = list.project();
  const twice = list.managedTwice();
  const unmanaged = open !== null && list.managing() === null && projects.length > 0;
  const leftOut = list.managerLeftOut();
  const name = projects.find((one) => one.key === open)?.name ?? open;

  if (!twice && !unmanaged && leftOut.length === 0) {
    return null;
  }

  return (
    <div class="project-bar">
      {twice ? <p class="project-notice">{`${name}: its environments name different managing environments; make their Settings › Projects agree before starting its work in another environment.`}</p> : null}
      {leftOut.length === 0 ? null : <p class="project-notice">{`${name}: set managedBy in Settings › Projects on ${listed(leftOut)} before starting work in another environment.`}</p>}
      {unmanaged ? <p class="project-notice">{`${name}: the environment that manages it is not reached, so its sources and auto-start cannot be changed from here.`}</p> : null}
    </div>
  );
}
