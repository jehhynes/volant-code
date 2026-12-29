import { t } from '@volant/shared/language/serverTexts';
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
      return server.installed !== null && server.installed !== server.build ? t('tray.olderBuild.status') : t('tray.running.status');
    case 'starting':
      return t('tray.starting.status');
    case 'stopped':
      return t('tray.stopped.status');
    case 'not-running':
      return t('tray.notRunning.status');
    case 'did-not-start':
      return t('tray.didNotStart.status');
    case 'not-answering':
      return t('tray.notAnswering.status');
  }
}

function holderWords(holder: HolderState): string {
  return holder.kind === 'running' ? (holder.older ? t('tray.olderBuild.status') : t('tray.running.status')) : holder.kind === 'not-running' ? t('tray.notRunning.status') : t('tray.notAnswering.status');
}

/** The server's lines and actions. `log` is whether its log is offered here, so the menu's foot leaves it out. */
function serverItems(server: ServerState): { items: MenuItem[]; log: boolean } {
  switch (server.kind) {
    case 'running': {
      const waiting = server.installed !== null && server.installed !== server.build;
      const line = waiting ? t('tray.server.installed.status', { build: short(server.build), installed: short(server.installed!) }) : t('tray.server.running.status', { version: server.version, build: short(server.build) });

      return { items: [status(line), { id: 'restart', label: t('tray.server.restart.label') }, { id: 'stop', label: t('tray.server.stop.label') }], log: false };
    }
    case 'starting':
      return { items: [status(t('tray.server.starting.status'))], log: false };
    case 'stopped':
      return { items: [status(t('tray.server.stopped.status', { time: clock(server.at) })), { id: 'start', label: t('tray.server.start.label') }], log: false };
    case 'not-running':
      return { items: [status(t('tray.server.notRunning.status')), { id: 'start', label: t('tray.server.start.label') }, { id: 'server-log', label: t('tray.server.log.label') }], log: true };
    case 'did-not-start':
      return {
        items: [status(t('tray.server.didNotStart.status')), status(server.reason), { id: 'start', label: t('tray.server.start.label') }, ...(server.settings ? [{ id: 'settings-file', label: t('tray.settingsFile.label') } as const] : []), { id: 'server-log', label: t('tray.server.log.label') }],
        log: true,
      };
    case 'not-answering':
      return { items: [status(server.pid === null ? t('tray.server.notAnswering.status') : t('tray.server.notAnsweringPid.status', { pid: String(server.pid) })), { id: 'end-server', label: t('tray.server.end.label') }, { id: 'server-log', label: t('tray.server.log.label') }], log: true };
  }
}

function holderItems(holder: HolderState): { items: MenuItem[]; log: boolean } {
  switch (holder.kind) {
    case 'running':
      return { items: [status(t(holder.older ? 'tray.holder.older.status' : 'tray.holder.running.status', { build: short(holder.build) }))], log: false };
    case 'not-running':
      return { items: [status(t('tray.holder.notRunning.status'))], log: false };
    case 'not-answering':
      return { items: [status(holder.pid === null ? t('tray.holder.notAnswering.status') : t('tray.holder.notAnsweringPid.status', { pid: String(holder.pid) })), { id: 'end-holder', label: t('tray.holder.end.label') }, { id: 'holder-log', label: t('tray.holder.log.label') }], log: true };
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

  return {
    icon: iconOf(services),
    tip: t('tray.tip', { server: serverWords(services.server), holder: holderWords(services.holder) }),
    menu: [
      { id: 'open', label: t('tray.open.label'), default: true },
      SEPARATOR,
      ...server.items,
      SEPARATOR,
      ...holder.items,
      SEPARATOR,
      { id: 'autostart', label: t('tray.autostart.label'), checked: services.autostart },
      { id: 'settings', label: t('tray.settings.label') },
      ...(server.log ? [] : [{ id: 'server-log', label: t('tray.server.log.label') } as const]),
      // Before the first session no terminal host has written a log to open.
      ...(holder.log || (services.holder.kind === 'not-running' && !services.holder.logged) ? [] : [{ id: 'holder-log', label: t('tray.holder.log.label') } as const]),
      { id: 'folder', label: t('tray.folder.label') },
      SEPARATOR,
      { id: 'quit', label: t('tray.quit.label') },
    ],
  };
}
