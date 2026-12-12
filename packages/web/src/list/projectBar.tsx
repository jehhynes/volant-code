// The project switcher and the list's notices about projects (docs/multi-environment.md § The web UI): it shows while the page reaches more than
// one project, marks one whose rows are the operator's turn, and says when two environments name different managing environments.
import type { VNode } from 'preact';
import type { ListSlice } from './listSlice.js';

/** The project switcher, with the warnings about the open project; nothing with one project and nothing to warn of. */
export function ProjectBar({ list }: { list: Pick<ListSlice, 'projects' | 'project' | 'openProject' | 'managedTwice' | 'managing'> }): VNode | null {
  const projects = list.projects();
  const open = list.project();
  const twice = list.managedTwice();
  const unmanaged = open !== null && list.managing() === null && projects.length > 0;

  if (projects.length < 2 && !twice && !unmanaged) {
    return null;
  }

  return (
    <div class="project-bar">
      {projects.length < 2 ? null : (
        <label class="project-switcher">
          <span class="project-switcher-label">Project</span>
          <select data-action="project-switch" value={open ?? ''} onChange={(event) => list.openProject((event.currentTarget as HTMLSelectElement).value)}>
            {projects.map((one) => (
              <option key={one.key} value={one.key}>
                {one.waiting ? `${one.name} ●` : one.name}
              </option>
            ))}
          </select>
          {projects.some((one) => one.waiting && one.key !== open) ? <span class="project-waiting" title="Another project has work waiting on you" aria-label="Another project has work waiting on you"></span> : null}
        </label>
      )}
      {twice ? <p class="project-notice">The environments of this project name different managing environments; make their Settings › Projects agree.</p> : null}
      {unmanaged ? <p class="project-notice">The environment that manages this project is not reached: its sources and auto-start cannot be changed from here.</p> : null}
    </div>
  );
}
