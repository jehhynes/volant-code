// An environment's icon, which each environment chooses for itself in Settings › Sessions and every device shows beside its name: codicons
// `vm` (Computer, the default), or one of Lucide's (ISC licence, credited in the page's CSS with the extra icons) drawn from its shapes.
import { h } from 'preact';
import type { VNode } from 'preact';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';

/** A machine as the page names it: an environment's name and icon. */
export interface Machine {
  readonly name: string;
  readonly icon: EnvironmentIcon;
}

/** Each icon's name in Settings. */
export const ICON_LABELS: Readonly<Record<EnvironmentIcon, string>> = { vm: 'Computer', laptop: 'Laptop', monitor: 'Desktop', server: 'Server', cloud: 'Cloud', house: 'Home' };

/** Lucide 1.90's shapes of the icons codicons lacks, on its 24 px grid. */
const LUCIDE: Readonly<Record<Exclude<EnvironmentIcon, 'vm'>, ReadonlyArray<readonly [string, Record<string, string>]>>> = {
  laptop: [
    ['path', { d: 'M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z' }],
    ['path', { d: 'M20.054 15.987H3.946' }],
  ],
  monitor: [
    ['rect', { width: '20', height: '14', x: '2', y: '3', rx: '2' }],
    ['line', { x1: '8', x2: '16', y1: '21', y2: '21' }],
    ['line', { x1: '12', x2: '12', y1: '17', y2: '21' }],
  ],
  server: [
    ['rect', { width: '20', height: '8', x: '2', y: '2', rx: '2', ry: '2' }],
    ['rect', { width: '20', height: '8', x: '2', y: '14', rx: '2', ry: '2' }],
    ['line', { x1: '6', x2: '6.01', y1: '6', y2: '6' }],
    ['line', { x1: '6', x2: '6.01', y1: '18', y2: '18' }],
  ],
  cloud: [['path', { d: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9' }]],
  house: [
    ['path', { d: 'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8' }],
    ['path', { d: 'M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }],
  ],
};

/** The icon at a codicon's size, in the current colour; decorative, since the machine's name always goes with it. */
export function MachineIcon({ icon }: { icon: EnvironmentIcon }): VNode {
  if (icon === 'vm') {
    return <span class="codicon codicon-vm machine-icon" aria-hidden="true" data-icon="vm"></span>;
  }

  return (
    <svg class="machine-icon" data-icon={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {LUCIDE[icon].map(([tag, attributes]) => h(tag, attributes))}
    </svg>
  );
}
