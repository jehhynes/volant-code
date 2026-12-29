import { t } from '@volant/shared/language/serverTexts';
import { BOARD_TICKETS, IFRAME, SNOOZED } from '@volant/shared/routes/extensionRoutes';
import type { Store } from '../db/store.js';
import type { ReadModel } from '../read-model/readModel.js';
import { handleExtensionRoute } from './extension.js';
import type { ExtensionRouteHandler } from './extension.js';

export interface ExtensionReadsDeps {
  work: Pick<Store['work'], 'snoozedTickets'>;
  /** The list as it stands, whose cards the board shows. */
  model(): Pick<ReadModel, 'cards'>;
  /** `web.iframeBrowser`: whether the extension may frame the page. */
  iframeEnabled(): boolean;
  /** The local web page's URL. */
  pageUrl(): Promise<string>;
  /** This computer's page at its tailnet name, `https://<machine name>`; null before Tailscale names it. */
  ownAddress(): string | null;
  now(): number;
}

/**
 * What the browser extension reads, on the extension port and through the web page's origin: the snoozed
 * tickets' URLs, the board's cards, and whether the page may be framed, with this computer's page origins on the extension port, its tailnet
 * name's among them, which the extension checks a frame's page against and opens.
 */
export function extensionReads({ work, model, iframeEnabled, pageUrl, ownAddress, now }: ExtensionReadsDeps): ExtensionRouteHandler[] {
  return [
    handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls: work.snoozedTickets(now()).flatMap((ticket) => (ticket.url === '' ? [] : [ticket.url])) } })),
    handleExtensionRoute(BOARD_TICKETS, async () => ({ status: 200, body: { cards: model().cards } })),
    handleExtensionRoute(IFRAME, async (_input, { loopback }) => {
      const enabled = iframeEnabled();

      if (!loopback) {
        return { status: 200, body: { enabled } };
      }

      try {
        const origin = new URL(await pageUrl()).origin;
        const own = ownAddress();

        return { status: 200, body: { enabled, origins: [origin, origin.replace('127.0.0.1', 'localhost'), ...(own === null ? [] : [own])] } };
      } catch (error) {
        return { status: 503, body: { error: t('app.addressUnknown.error', { why: String(error) }), enabled: false, origins: [] } };
      }
    }),
  ];
}
