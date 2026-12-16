import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import { LINK_CODE, LINK_PAIR_AT } from '@volant/shared/routes/linkRoutes';
import { PLUGIN_RELEASE_INSPECT, PLUGIN_RELEASE_INSTALL } from '@volant/shared/routes/settingsRoutes';
import { createServerApp } from '../root.js';
import { listenHttp } from '../routes/http.js';
import type { LinkPost, LinkResponse } from '../link/linkSender.js';
import { readInstall } from '../plugins/installs.js';
import { fakeGh, pluginRelease } from '../plugins/test/ghRelease.js';
import type { FakeRepository } from '../plugins/test/ghRelease.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { closers, inProject, noCli, routeOf, temp, useAppHome } from './appFixtures.js';
import { tempHome } from './helpers.js';
import { migrated } from './migrated.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

const MACHINES = { desk: '100.64.0.5', laptop: '100.64.0.2' } as const;
type Machine = keyof typeof MACHINES;

/** `tailscale whois` naming the desk and the laptop by their addresses; the server's Node.js check as `noCli` answers it. */
const withWhois: Exec = async (file, args, options) => {
  const machine = file.endsWith('tailscale') ? (Object.keys(MACHINES) as Machine[]).find((name) => args.join(' ') === `whois --json ${MACHINES[name]}`) : undefined;

  return machine === undefined ? noCli(file, args, options) : { code: 0, stdout: JSON.stringify({ Node: { Name: `${machine}.example.ts.net.`, Tags: [] }, UserProfile: { LoginName: 'alex@example.com' } }), stderr: '', missing: false, timedOut: false };
};

/** Posts as tailscale serve on the machine a URL names delivers a call from `from`: to that machine's page port. A machine left out is offline. */
function servePost(ports: Partial<Record<Machine, number>>, from: Machine): LinkPost {
  return (url, body) =>
    new Promise<LinkResponse>((resolve, reject) => {
      const target = new URL(url);
      const port = ports[target.host.split('.')[0] as Machine];

      if (port === undefined) {
        reject(new Error(`connect ECONNREFUSED ${target.host}`));
        return;
      }

      const outgoing = request(
        { host: '127.0.0.1', port, method: 'POST', path: target.pathname, headers: { Host: target.host, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': MACHINES[from], 'X-Forwarded-Host': target.host, 'Tailscale-User-Login': 'alex@example.com' } },
        (response) => {
          let text = '';

          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (text += chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as unknown }));
        },
      );

      outgoing.on('error', reject);
      outgoing.end(JSON.stringify(body));
    });
}

const MANIFEST = { id: 'week-log', name: 'Week log', version: '1.0.0', protocol: 1, server: 'server.mjs' };
const files = (version: string): Record<string, string> => ({ 'volant-plugin.json': JSON.stringify({ ...MANIFEST, version }), 'server.mjs': 'export default { create: () => ({}) };' });

describe('the shared pin across two environments', () => {
  it("installs an update on the paired environment on opt-in, which installs the exact pin its own settings name, and says when it cannot be reached", async () => {
    const repo: FakeRepository = { full: 'octo/volant-week-log', id: 812345678, description: null, releases: [pluginRelease('week-log', 'v1.0.0', files('1.0.0'))] };
    const ports: Partial<Record<Machine, number>> = {};
    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());

    const homes: Record<Machine, string> = { desk: temp.home, laptop: laptopHome.home };
    const start = async (machine: Machine) => {
      mkdirSync(join(homes[machine], '.volant'), { recursive: true });
      if (machine === 'laptop') migrated.write(join(homes[machine], '.volant', 'volant.db'));
      writeFileSync(join(homes[machine], '.volant', 'settings.json'), JSON.stringify(inProject({ web: { allowedHosts: [`${machine}.example.ts.net`], allowedLogins: ['alex@example.com'] } })));

      const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: homes[machine], log: () => {}, deps: { exec: fakeGh([repo], withWhois) }, linkPost: servePost(ports, machine) });

      closers.push(() => app.close());

      const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes, page: app.page!, conversation: app.conversation!, windowClosed: app.windowClosed! });

      closers.push(() => http.close());
      ports[machine] = http.port;
      return app;
    };
    const desk = await start('desk');
    const laptop = await start('laptop');
    const install = async (app: typeof desk, everywhere = false) => {
      const staged = (await routeOf(app, PLUGIN_RELEASE_INSPECT.path)({ repository: 'octo/volant-week-log' })) as { status: number; body: { token: string; environments: string[] } };

      return { environments: staged.body.environments, installed: (await routeOf(app, PLUGIN_RELEASE_INSTALL.path)({ token: staged.body.token, ...(everywhere ? { everywhere } : {}) })).body };
    };
    const pinned = (machine: Machine): unknown => (JSON.parse(readFileSync(join(homes[machine], '.volant', 'settings.json'), 'utf8')) as { plugins?: Record<string, { release?: { tag?: string } }> }).plugins?.['week-log']?.release?.tag;

    const code = (await routeOf(desk, LINK_CODE.path)({})) as { body: { code: string } };

    expect((await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: code.body.code })).status).toBe(200);

    // Each environment installs v1.0.0 itself; the desk's confirm offers the laptop.
    expect(await install(desk)).toEqual({ environments: ['laptop'], installed: { done: true, message: 'v1.0.0 is on.', others: [] } });
    expect((await install(laptop)).installed).toMatchObject({ done: true });

    // v1.1.0 on the desk, with "Also update my other environments": the laptop installs the same pin, and its own settings.json pins it.
    repo.releases.push(pluginRelease('week-log', 'v1.1.0', files('1.1.0')));
    expect((await install(desk, true)).installed).toEqual({ done: true, message: 'v1.1.0 is on.', others: [{ machine: 'laptop', done: true, message: 'v1.1.0 is on.' }] });
    expect([pinned('desk'), pinned('laptop')]).toEqual(['v1.1.0', 'v1.1.0']);
    expect(readInstall(homes.laptop, 'week-log')).toMatchObject({ source: 'release', release: { tag: 'v1.1.0' } });

    // With the laptop offline, the desk's v1.2.0 says so, and the laptop keeps v1.1.0.
    delete ports.laptop;
    repo.releases.push(pluginRelease('week-log', 'v1.2.0', files('1.2.0')));
    expect((await install(desk, true)).installed).toEqual({ done: true, message: 'v1.2.0 is on.', others: [{ machine: 'laptop', done: false, message: 'laptop.example.ts.net could not be reached: connect ECONNREFUSED laptop.example.ts.net' }] });
    expect([pinned('desk'), pinned('laptop')]).toEqual(['v1.2.0', 'v1.1.0']);
  });
});
