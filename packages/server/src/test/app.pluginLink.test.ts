import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import type { PluginPorts } from '@volant/domain/contract/plugin';
import { LINK_CODE, LINK_PAIR_AT } from '@volant/shared/routes/linkRoutes';
import { createServerApp } from '../root.js';
import { listenHttp } from '../routes/http.js';
import type { LinkPost, LinkResponse } from '../link/linkSender.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { closers, inProject, noCli, routeOf, temp, useAppHome } from './appFixtures.js';
import { tempHome, until } from './helpers.js';
import { migrated } from './migrated.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

const MACHINES = { desk: '100.64.0.5', laptop: '100.64.0.2' } as const;
type Machine = keyof typeof MACHINES;

const withWhois: Exec = async (file, args, options) => {
  const machine = file.endsWith('tailscale') ? (Object.keys(MACHINES) as Machine[]).find((name) => args.join(' ') === `whois --json ${MACHINES[name]}`) : undefined;

  return machine === undefined ? noCli(file, args, options) : { code: 0, stdout: JSON.stringify({ Node: { Name: `${machine}.example.ts.net.`, Tags: [] }, UserProfile: { LoginName: 'alex@example.com' } }), stderr: '', missing: false, timedOut: false };
};

/** Posts as tailscale serve on the machine a URL names delivers a call from `from`: to that machine's page port. */
function servePost(ports: Partial<Record<Machine, number>>, from: Machine): LinkPost {
  return (url, body) =>
    new Promise<LinkResponse>((resolve, reject) => {
      const target = new URL(url);
      const outgoing = request(
        { host: '127.0.0.1', port: ports[target.host.split('.')[0] as Machine], method: 'POST', path: target.pathname, headers: { Host: target.host, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': MACHINES[from], 'X-Forwarded-Host': target.host, 'Tailscale-User-Login': 'alex@example.com' } },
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

/** The bell's notices as a page that opens gets them. */
function noticeTexts(app: Awaited<ReturnType<typeof createServerApp>>): string[] {
  const frames: string[] = [];

  app.conversation!(app.page!.opened(false, null), (frame) => frames.push(frame))!.close();
  return (JSON.parse(/^data: (.*)$/m.exec(frames[0]!)![1]!) as { header: { notices: Array<{ text: string }> } }).header.notices.map((one) => one.text);
}

it("carries a plugin's message to the same plugin on the paired environment once its server is up, shows its notice in the bell and names its work to a restart", async () => {
  // Each environment's plugin hands its ports, and what it hears, to this test.
  const given = ((globalThis as { __pluginLink?: unknown }).__pluginLink = { ports: {} as Record<string, PluginPorts>, heard: [] as unknown[] });
  const ports: Partial<Record<Machine, number>> = {};
  const laptopHome = tempHome();

  closers.push(() => laptopHome.remove(), () => void delete (globalThis as { __pluginLink?: unknown }).__pluginLink);

  const homes: Record<Machine, string> = { desk: temp.home, laptop: laptopHome.home };
  const start = async (machine: Machine) => {
    const plugin = join(homes[machine], 'plugins', 'week-log');

    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, 'volant-plugin.json'), JSON.stringify({ id: 'week-log', name: 'Week log', version: '1.0.0', server: 'server.mjs' }));
    writeFileSync(join(plugin, 'server.mjs'), `export default { create: (_settings, ports) => { globalThis.__pluginLink.ports.${machine} = ports; ports.environments.received((from, data) => globalThis.__pluginLink.heard.push(['${machine}', from, data])); return {}; } };`);
    mkdirSync(join(homes[machine], '.volant'), { recursive: true });
    if (machine === 'laptop') migrated.write(join(homes[machine], '.volant', 'volant.db'));
    writeFileSync(join(homes[machine], '.volant', 'settings.json'), JSON.stringify(inProject({ plugins: { 'week-log': { path: '~/plugins/week-log' } }, web: { allowedHosts: [`${machine}.example.ts.net`], allowedLogins: ['alex@example.com'] } })));

    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: homes[machine], log: () => {}, build: `build-${machine}`, source: { checkout: '/code', commit: 'c1' }, deps: { exec: withWhois }, linkPost: servePost(ports, machine) });

    closers.push(() => app.close());

    const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes, page: app.page!, conversation: app.conversation!, windowClosed: app.windowClosed! });

    closers.push(() => http.close());
    ports[machine] = http.port;
    return app;
  };
  const desk = await start('desk');
  const laptop = await start('laptop');
  const code = (await routeOf(desk, LINK_CODE.path)({})) as { body: { code: string } };

  expect((await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: code.body.code })).status).toBe(200);
  expect(given.ports['desk']!.server).toMatchObject({ home: homes.desk, source: { checkout: '/code', commit: 'c1' }, build: 'build-desk' });
  expect(given.ports['desk']!.server.installedBuild()).toBeNull();

  const sent = given.ports['desk']!.environments.send({ commit: 'c1' });

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(given.heard).toEqual([]);
  desk.started!();
  expect(await sent).toEqual([{ machine: 'laptop', error: null }]);
  expect(given.heard).toEqual([['laptop', 'desk', { commit: 'c1' }]]);

  // The bell's list on a page.
  given.ports['laptop']!.notice('No board.');
  await until(() => (noticeTexts(laptop).includes('Week log: No board.') ? true : null));

  let end: () => void = () => {};
  const work = given.ports['laptop']!.run('the week is being logged', () => new Promise<void>((resolve) => (end = resolve)));
  const paused = laptop.pause!();

  paused.resume();
  expect(paused.busy).toContain('the week is being logged');
  end();
  await work;
});
