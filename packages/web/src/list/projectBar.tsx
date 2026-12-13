// The list's notices about each checked project (docs/multi-environment.md § The web UI): when two environments name different managing
// environments, one leaves it out, or its manager is not reached. The search row's Projects button checks which projects show (projectsMenu.tsx).
import type { VNode } from 'preact';
import type { ListSlice } from './listSlice.js';

/** Names as a sentence lists them: `a`, `a and b`, `a, b and c`. */
const listed = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

/** The warnings about the checked projects, each starting with its project's name; nothing while there is none. */
export function ProjectBar({ list }: { list: Pick<ListSlice, 'projectNotices'> }): VNode | null {
  const notices = list.projectNotices();

  if (notices.length === 0) {
    return null;
  }

  return (
    <div class="project-bar">
      {notices.flatMap(({ name, managedTwice, managerLeftOut, unmanaged }) => [
        managedTwice ? <p class="project-notice">{`${name}: its environments name different managing environments; make the Managing environment on its General page in their Settings agree before starting its work in another environment.`}</p> : null,
        managerLeftOut.length === 0 ? null : <p class="project-notice">{`${name}: set its Managing environment on its General page in Settings on ${listed(managerLeftOut)} before starting work in another environment.`}</p>,
        unmanaged ? <p class="project-notice">{`${name}: the environment that manages it is not reached, so its sources and auto-start cannot be changed from here.`}</p> : null,
      ])}
    </div>
  );
}
