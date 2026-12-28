import { join } from 'node:path';
import { DEVICE_PAIRED } from '@volant/shared/routes/pageEvents';
import type { StreamEvent } from '@volant/shared/routes/event';
import type { Store } from './db/store.js';
import { PageAccess } from './access/pageAccess.js';
import type { PageAddress } from './access/pageAddress.js';
import type { PageScopes } from './access/pageScopes.js';
import type { RemoteAccessReader } from './access/remoteAccess.js';
import type { ConversationService } from './conversation/conversation.js';
import { browserExtensionZip } from './install/browserExtension.js';
import type { ServerApp } from './lifecycle/serve.js';
import type { PageEvents } from './page/pageEvents.js';
import type { Notices } from './read-model/notices.js';
import type { PageRoutes } from './routes/http.js';
import type { PageConsole } from './sessions/console.js';

export interface PageAppDeps {
  access: Store['access'];
  /** The page's sign-ins, when the caller made them (`newPageAccess`); made here without. */
  pageAccess?: PageAccess;
  /** The machine name of the environment whose relay gave a sign-in, which Devices names. */
  relayedBy?(environment: string): string | null;
  /** Takes the router's way to end a sign-in's open pages, for sign-ins ended outside a page route. */
  attachEndSignIn?(end: (signIn: string) => void): void;
  /** The link routes other environments call; none without it. */
  link?: PageRoutes['link'];
  /** This environment's ID. */
  environment?(): string;
  /** This environment's icon, which `/page/ping` answers. */
  icon?(): string;
  now(): number;
  remote: Pick<RemoteAccessReader, 'current' | 'unserved' | 'onChange'>;
  address: Pick<PageAddress, 'attach'>;
  scopes: Pick<PageScopes, 'openPage' | 'isPage' | 'close' | 'scope' | 'storedSession' | 'signInOf'>;
  notices: Pick<Notices, 'pageOpened'>;
  /** The page's events, which a page's own stream opens on. */
  pageEvents: Pick<PageEvents, 'open' | 'pages' | 'notify'>;
  conversation: Pick<ConversationService, 'windowClosed'>;
  pageConsole: Pick<PageConsole, 'open'>;
  /** A file of the page itself, by its name under `/page/`. */
  asset: PageRoutes['asset'];
  /** The Volant Code folder, whose `web` folder holds the browser extension's builds. */
  volantFolder: string;
  /** Whether the page lets the browser extension frame it (`web.iframeBrowser`). */
  iframeEnabled(): boolean;
  /** The pages a downloaded browser extension serves besides the one it reaches. */
  extensionPages(): string[];
}

/** Sends an event to this environment's own pages only, as Devices shows only on this computer's: of a new device, or a new pairing. */
export function toOwnPages(deps: Pick<PageAppDeps, 'access' | 'scopes' | 'pageEvents'>) {
  return <N extends string, T>(event: StreamEvent<N, T>, payload: NoInfer<T>): void => {
    for (const key of deps.pageEvents.pages()) {
      const signIn = deps.scopes.signInOf(key);
      const session = signIn === null ? null : deps.access.pageSession(signIn);

      if (session !== null && session.pageOrigin === null) {
        deps.pageEvents.notify(key, event, payload);
      }
    }
  };
}

/** The page's sign-ins, which tell this environment's own pages of a new device. */
export function newPageAccess(deps: Pick<PageAppDeps, 'access' | 'now' | 'scopes' | 'pageEvents'>): PageAccess {
  const notify = toOwnPages(deps);

  return new PageAccess(deps.access, deps.now, (id) => notify(DEVICE_PAIRED, { id }));
}

/**
 * The page port: a page's sign-in and its stream's page key, opened and closed with its scope and
 * notices; its console; the remote devices let in; and the page's own URL once served.
 */
export function pageApp(deps: PageAppDeps): Pick<ServerApp, 'windowClosed' | 'conversation' | 'page' | 'attachPageUrl' | 'attachRemote'> {
  const { scopes, conversation } = deps;

  return {
    windowClosed: (key) => {
      scopes.close(key);
      conversation.windowClosed();
    },
    conversation: (key, write) => deps.pageEvents.open(key, write),
    page: {
      access: deps.pageAccess ?? newPageAccess(deps),
      ...(deps.relayedBy === undefined ? {} : { relayedBy: deps.relayedBy }),
      ...(deps.attachEndSignIn === undefined ? {} : { attachEndSignIn: deps.attachEndSignIn }),
      ...(deps.environment === undefined ? {} : { environment: deps.environment }),
      ...(deps.icon === undefined ? {} : { icon: deps.icon }),
      remote: () => deps.remote.current(),
      unserved: () => deps.remote.unserved(),
      asset: deps.asset,
      opened: (_remote, signIn) => {
        const key = scopes.openPage(signIn ?? null);

        setImmediate(() => deps.notices.pageOpened(key));
        return key;
      },
      isPage: (key) => scopes.isPage(key),
      scopes,
      console: (scope, send, end) => deps.pageConsole.open(scope, send, end),
      browser: { iframeEnabled: deps.iframeEnabled, download: (origin) => browserExtensionZip(join(deps.volantFolder, 'web'), origin, deps.extensionPages()) },
      ...(deps.link === undefined ? {} : { link: deps.link }),
    },
    attachPageUrl: (url) => deps.address.attach(url),
    attachRemote: (changed) => deps.remote.onChange(changed),
  };
}
