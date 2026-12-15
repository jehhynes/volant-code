import { afterEach, describe, expect, it } from 'vitest';
import { TRAY } from '@volant/shared/routes/controlRoutes';
import { call } from '../../lifecycle/http.js';
import { listenHttp } from '../../routes/http.js';
import type { HttpServer } from '../../routes/http.js';
import { declared } from '../../routes/test/declared.js';
import { trayRoute } from '../route.js';

const identity = { server: 'volant', protocol: 1, version: '0.1.0', pid: 99 };

let http: HttpServer;

afterEach(async () => {
  await http.close();
});

async function page(ownAddress: string | null): Promise<{ status: number; body: unknown }> {
  http = await listenHttp({ identity, onShutdown: () => {}, routes: [trayRoute({ pageUrl: async () => 'http://127.0.0.1:47700/page/', ownAddress: () => ownAddress })] });

  const reply = await call(http.port, 'GET', '/tray', http.token);

  return declared(TRAY, { status: reply!.status, body: JSON.parse(reply!.body) });
}

describe('GET /tray', () => {
  it("answers the local page while Tailscale names no machine, and the page at this computer's tailnet name once it does", async () => {
    expect(await page(null)).toEqual({ status: 200, body: { page: 'http://127.0.0.1:47700/page/' } });
    await http.close();
    expect(await page('https://desk.example-tailnet.ts.net')).toEqual({ status: 200, body: { page: 'https://desk.example-tailnet.ts.net/page/' } });
  });

  it('refuses a caller without the token', async () => {
    await page(null);

    expect((await call(http.port, 'GET', '/tray', null))?.status).toBe(401);
  });
});
