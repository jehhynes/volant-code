/** The server as the tray finds it. */
export type ServerState =
  | { kind: 'running'; version: string; build: string; /** The installed bundle's build, which differs from `build` while an update waits. */ installed: string | null }
  | { kind: 'starting' }
  | { kind: 'stopped'; at: number }
  | { kind: 'not-running' }
  | { kind: 'did-not-start'; /** The first line of why, from the server log. */ reason: string; /** Whether the reason names settings.json. */ settings: boolean }
  | { kind: 'not-answering'; pid: number | null };

/** The terminal host as the tray finds it. */
export type HolderState =
  | { kind: 'running'; build: string; older: boolean }
  | { kind: 'not-running'; /** Whether a terminal host ever wrote its log here, so the menu offers it. */ logged: boolean }
  | { kind: 'not-answering'; pid: number | null };

export interface Services {
  server: ServerState;
  holder: HolderState;
  /** Whether `server.js autostart` starts this Volant Code folder's server at login. */
  autostart: boolean;
}

/** What a menu item or the left click asks for. */
export type TrayAction =
  | 'open'
  | 'sign-in'
  | 'start'
  | 'stop'
  | 'restart'
  | 'end-server'
  | 'end-holder'
  | 'autostart'
  | 'settings'
  | 'settings-file'
  | 'server-log'
  | 'holder-log'
  | 'folder'
  | 'quit';

export type MenuItem = { id: TrayAction; label: string; checked?: boolean; default?: true } | { label: string; enabled: false } | { separator: true };

export type TrayIcon = 'running' | 'starting' | 'update' | 'stopped' | 'error';

export interface TrayView {
  icon: TrayIcon;
  /** Both services in words, within NotifyIcon's 63 characters. */
  tip: string;
  menu: MenuItem[];
}

const SEPARATOR: MenuItem = { separator: true };
const status = (label: string): MenuItem => ({ label, enabled: false });
const short = (build: string): string => build.slice(0, 7);
const clock = (at: number): string => {
  const date = new Date(at);

  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

function serverWords(server: ServerState): string {
  switch (server.kind) {
    case 'running':
      return server.installed !== null && server.installed !== server.build ? 'older build' : 'running';
    case 'starting':
      return 'starting';
    case 'stopped':
      return 'stopped';
    case 'not-running':
      return 'not running';
    case 'did-not-start':
      return 'did not start';
    case 'not-answering':
      return 'not answering';
  }
}

function holderWords(holder: HolderState): string {
  return holder.kind === 'running' ? (holder.older ? 'older build' : 'running') : holder.kind === 'not-running' ? 'not running' : 'not answering';
}

/** The server's lines and actions. `log` is whether its log is offered here, so the menu's foot leaves it out. */
function serverItems(server: ServerState): { items: MenuItem[]; log: boolean } {
  switch (server.kind) {
    case 'running': {
      const waiting = server.installed !== null && server.installed !== server.build;
      const line = waiting ? `Server: running · build ${short(server.build)}, ${short(server.installed!)} installed` : `Server: running · ${server.version} build ${short(server.build)}`;

      return { items: [status(line), { id: 'restart', label: 'Restart server' }, { id: 'stop', label: 'Stop server' }], log: false };
    }
    case 'starting':
      return { items: [status('Server: starting…')], log: false };
    case 'stopped':
      return { items: [status(`Server: stopped at ${clock(server.at)}`), { id: 'start', label: 'Start server' }], log: false };
    case 'not-running':
      return { items: [status('Server: not running'), { id: 'start', label: 'Start server' }, { id: 'server-log', label: 'Open server log' }], log: true };
    case 'did-not-start':
      return {
        items: [status('Server: did not start'), status(server.reason), { id: 'start', label: 'Start server' }, ...(server.settings ? [{ id: 'settings-file', label: 'Open settings.json' } as const] : []), { id: 'server-log', label: 'Open server log' }],
        log: true,
      };
    case 'not-answering':
      return { items: [status(`Server: not answering${server.pid === null ? '' : ` (pid ${server.pid})`}`), { id: 'end-server', label: 'End server process and start again' }, { id: 'server-log', label: 'Open server log' }], log: true };
  }
}

function holderItems(holder: HolderState): { items: MenuItem[]; log: boolean } {
  switch (holder.kind) {
    case 'running':
      return { items: [status(`Terminal host: running · ${holder.older ? 'older ' : ''}build ${short(holder.build)}`)], log: false };
    case 'not-running':
      return { items: [status('Terminal host: not running (starts with the first session)')], log: false };
    case 'not-answering':
      return { items: [status(`Terminal host: not answering${holder.pid === null ? '' : ` (pid ${holder.pid})`}`), { id: 'end-holder', label: 'End terminal host…' }, { id: 'holder-log', label: 'Open terminal host log' }], log: true };
  }
}

/** The worse state wins: Error, then Starting, Stopped, Update waiting and Running. */
function iconOf({ server, holder }: Services): TrayIcon {
  if (server.kind === 'not-running' || server.kind === 'did-not-start' || server.kind === 'not-answering' || holder.kind === 'not-answering') {
    return 'error';
  }

  if (server.kind === 'starting' || server.kind === 'stopped') {
    return server.kind;
  }

  return (server.installed !== null && server.installed !== server.build) || (holder.kind === 'running' && holder.older) ? 'update' : 'running';
}

/** The tray's icon, tooltip and flat menu: each service's line followed by its actions, then the setup and troubleshooting items. */
export function trayView(services: Services): TrayView {
  const server = serverItems(services.server);
  const holder = holderItems(services.holder);
  const running = services.server.kind === 'running';

  return {
    icon: iconOf(services),
    tip: `Volant Code: server ${serverWords(services.server)} · terminal host ${holderWords(services.holder)}`,
    menu: [
      { id: 'open', label: 'Open Volant Code', default: true },
      // The one-time link needs the running server.
      ...(running ? [{ id: 'sign-in', label: 'Sign in a browser on this computer' } as const] : []),
      SEPARATOR,
      ...server.items,
      SEPARATOR,
      ...holder.items,
      SEPARATOR,
      { id: 'autostart', label: 'Start automatically', checked: services.autostart },
      { id: 'settings', label: 'Open settings' },
      ...(server.log ? [] : [{ id: 'server-log', label: 'Open server log' } as const]),
      // Before the first session no terminal host has written a log to open.
      ...(holder.log || (services.holder.kind === 'not-running' && !services.holder.logged) ? [] : [{ id: 'holder-log', label: 'Open terminal host log' } as const]),
      { id: 'folder', label: 'Open Volant Code folder' },
      SEPARATOR,
      { id: 'quit', label: 'Quit tray' },
    ],
  };
}
