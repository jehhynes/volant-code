import { join } from 'node:path';
import { DEVICE_PAIRED } from '@volant/shared/routes/pageEvents';
import type { Store } from './db/store.js';
import { PageAccess } from './access/pageAccess.js';
import type { PageAddress } from './access/pageAddress.js';
import type { PageScopes } from './access/pageScopes.js';
import type { RemoteAccessReader } from './access/remoteAccess.js';
import type { PageTargets } from './alerts/pageTargets.js';
import type { ConversationService } from './conversation/conversation.js';
import { browserExtensionZip } from './install/browserExtension.js';
import type { ServerApp } from './lifecycle/serve.js';
import type { PageEvents } from './page/pageEvents.js';
import type { Notices } from './read-model/notices.js';
import type { PageRoutes } from './routes/http.js';
import type { PageConsole } from './sessions/console.js';

export interface PageAppDeps {
  access: Store['access'];
  /** The link routes other environments call; none without it. */
  link?: PageRoutes['link'];
  /** This environment's ID. */
  environment?(): string;
  /** This environment's icon, which `/page/ping` answers. */
  icon?(): string;
  now(): number;
  remote: Pick<RemoteAccessReader, 'current' | 'onChange'>;
  address: Pick<PageAddress, 'attach'>;
  scopes: Pick<PageScopes, 'openPage' | 'isPage' | 'close' | 'scope' | 'storedSession' | 'signInOf'>;
  pageTargets: Pick<PageTargets, 'opened' | 'closed'>;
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
}

/**
 * The page port: a page's sign-in and its stream's page key, opened and closed with its scope, alert target and
 * notices; its console; the remote devices let in; and the page's own URL once served.
 */
export function pageApp(deps: PageAppDeps): Pick<ServerApp, 'windowClosed' | 'conversation' | 'page' | 'attachPageUrl' | 'attachRemote'> {
  const { scopes, pageTargets, conversation } = deps;

  return {
    windowClosed: (key) => {
      pageTargets.closed(key);
      scopes.close(key);
      conversation.windowClosed();
    },
    conversation: (key, write) => deps.pageEvents.open(key, write),
    page: {
      // Only this environment's own pages hear of a new device; Devices lists it only where it lists devices, on this computer.
      access: new PageAccess(deps.access, deps.now, (id) => {
        for (const key of deps.pageEvents.pages()) {
          const signIn = scopes.signInOf(key);
          const session = signIn === null ? null : deps.access.pageSession(signIn);

          if (session !== null && session.pageOrigin === null) {
            deps.pageEvents.notify(key, DEVICE_PAIRED, { id });
          }
        }
      }),
      ...(deps.environment === undefined ? {} : { environment: deps.environment }),
      ...(deps.icon === undefined ? {} : { icon: deps.icon }),
      remote: () => deps.remote.current(),
      asset: deps.asset,
      opened: (installed, _remote, signIn) => {
        const key = scopes.openPage(signIn ?? null);

        pageTargets.opened(key, installed === true);
        setImmediate(() => deps.notices.pageOpened(key));
        return key;
      },
      isPage: (key) => scopes.isPage(key),
      scopes,
      console: (scope, send, end) => deps.pageConsole.open(scope, send, end),
      browser: { iframeEnabled: deps.iframeEnabled, download: (origin) => browserExtensionZip(join(deps.volantFolder, 'web'), origin) },
      ...(deps.link === undefined ? {} : { link: deps.link }),
    },
    attachPageUrl: (url) => deps.address.attach(url),
    attachRemote: (changed) => deps.remote.onChange(changed),
  };
}
