import { TRAY } from '@volant/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** `GET /tray`: the page's address, which only the running server knows: its tailnet name's page while Tailscale names it, else the local page. */
export function trayRoute(deps: { pageUrl(): Promise<string>; ownAddress(): string | null }): RouteHandler {
  return handleRoute(TRAY, async () => {
    const own = deps.ownAddress();

    return { status: 200, body: { page: own === null ? await deps.pageUrl() : `${own}/page/` } };
  });
}
