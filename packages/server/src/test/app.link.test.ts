import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import { LINK_CODE, LINK_FORGET_ENVIRONMENT, LINK_PAIR_AT, LINKS } from '@volant/shared/routes/linkRoutes';
import { DEVICE_ENABLE } from '@volant/shared/routes/deviceRoutes';
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import { deviceRoutes } from '../access/deviceRoutes.js';
import { AUTO_START_SET } from '@volant/shared/routes/listHeaderRoutes';
import { ticketTriage } from '../work-item-actions/startDraftRoute.js';
import { START_TICKET } from '@volant/shared/routes/startTicketRoutes';
import { createServerApp } from '../root.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { listenHttp } from '../routes/http.js';
import type { LinkPost, LinkResponse } from '../link/linkSender.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { closers, noCli, routeOf, temp, toggleSource, useAppHome, writeSettings, CHOSEN } from './appFixtures.js';
import { tempHome, until } from './helpers.js';
import { migrated } from './migrated.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

const URL7 = 'https://github.com/o/r/issues/7';
const KEY = 'I:A';
const TICKET = { sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: URL7 };

/** Answers the server's Node.js check and `tailscale whois` on the laptop's address (100.64.0.2) and the desk's (100.64.0.5). */
const withWhois: Exec = async (file, args, options) => {
  const machine = file.endsWith('tailscale') ? { 'whois --json 100.64.0.2': 'laptop', 'whois --json 100.64.0.5': 'desk' }[args.join(' ')] : undefined;

  return machine === undefined ? noCli(file, args, options) : { code: 0, stdout: JSON.stringify({ Node: { Name: `${machine}.example.ts.net.`, Tags: [] }, UserProfile: { LoginName: 'alex@example.com' } }), stderr: '', missing: false, timedOut: false };
};

/**
 * Posts as `tailscale serve` on the machine a URL names would deliver a call from `from`'s address: to that machine's page port, which
 * `ports` gives by host. A host it does not give cannot be reached.
 */
function servePost(ports: Record<string, () => number>, from = '100.64.0.2'): LinkPost {
  return (url, body) =>
    new Promise<LinkResponse>((resolve, reject) => {
      const target = new URL(url);
      const port = ports[target.host];

      if (port === undefined) {
        reject(new Error(`connect ECONNREFUSED ${target.host}`));
        return;
      }

      const outgoing = request(
        { host: '127.0.0.1', port: port(), method: 'POST', path: target.pathname, headers: { Host: target.host, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': from, 'X-Forwarded-Host': target.host, 'Tailscale-User-Login': 'alex@example.com' } },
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

describe('two environments', () => {
  it('pair once, call each other both ways, and Forget on either side ends the pairing on both, the other side offline too', async () => {
    const source = (assigned: boolean) => ({ name: 'github', poll: async () => ({ tickets: assigned ? [{ ...TICKET, sourceId: null, assigned: true, pool: false, sortAt: null, enteredAt: null }] : [] }), keyOfBranch: () => null, context: async () => ({ context: '' }), assignmentAt: async () => ({ ticket: { ...TICKET, open: true }, assignmentKey: KEY, assigned: true }) });
    // Which machines' serve answers: a machine left out is offline.
    const ports: Record<string, () => number> = {};

    // The desk manages the project and polls issue #7, which is assigned.
    writeSettings({ sources: { github: { projectKey: 'acme' } }, projects: { acme: { name: 'ACME' } }, web: { allowedHosts: ['desk.example.ts.net'], allowedLogins: ['alex@example.com'] } });

    const desk = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: withWhois, makeSource: () => ({ source: source(true) }) }, linkPost: servePost(ports, '100.64.0.5') });

    closers.push(() => desk.close());

    const deskHttp = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: desk.routes, page: desk.page!, conversation: desk.conversation!, windowClosed: desk.windowClosed! });

    closers.push(() => deskHttp.close());
    ports['desk.example.ts.net'] = () => deskHttp.port;
    await toggleSource(desk, { name: 'github', enabled: true });

    const deskId = desk.store.environment.get()!.id;
    const ticketId = await until(() => desk.store.work.findTicket('github', '7')?.id ?? null);

    await until(() => (desk.store.work.workItemsForTicket(ticketId).length === 1 ? true : null));

    // The laptop runs the project, which the desk manages, and gives pairing codes to the environments paired with it.
    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());
    mkdirSync(join(laptopHome.home, '.volant'), { recursive: true });
    migrated.write(join(laptopHome.home, '.volant', 'volant.db'));
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({ sources: { github: { projectKey: 'acme' } }, projects: { acme: { name: 'ACME', managedBy: { id: deskId, address: 'https://desk.example.ts.net' } } }, web: { allowedHosts: ['laptop.example.ts.net'], allowedLogins: ['alex@example.com'], autoPair: true } }));

    const laptop = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: withWhois, makeSource: () => ({ source: source(false) }) }, linkPost: servePost(ports) });

    closers.push(() => laptop.close());

    const laptopHttp = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: laptop.routes, page: laptop.page!, conversation: laptop.conversation!, windowClosed: laptop.windowClosed! });

    closers.push(() => laptopHttp.close());
    ports['laptop.example.ts.net'] = () => laptopHttp.port;

    const laptopId = laptop.store.environment.get()!.id;

    expect(laptopId).not.toBe(deskId);
    expect(await routeOf(laptop, LINKS.path)({})).toEqual({ status: 200, body: { paired: [] } });

    // Each side's browser extension names the pages it serves, before Tailscale named either computer.
    const extensionPages = (home: string): unknown => (JSON.parse(readFileSync(join(home, '.volant', 'web', 'chrome', 'manifest.json'), 'utf8')) as { externally_connectable: { matches: string[] } }).externally_connectable.matches;

    for (const home of [temp.home, laptopHome.home]) {
      mkdirSync(join(home, '.volant', 'web', 'chrome'), { recursive: true });
      writeFileSync(join(home, '.volant', 'web', 'chrome', 'manifest.json'), JSON.stringify({ externally_connectable: { matches: ['http://127.0.0.1/*'] } }));
    }

    // A notice queued before the pairing waits for it.
    const requestId = 'r-7';

    laptop.store.link.enqueue({ requestId, self: laptopId, project: 'acme', source: 'github', sourceKey: '7', url: URL7, key: KEY, createdAt: Date.now() });

    // One code from the desk pairs both ways.
    const code = (await routeOf(desk, LINK_CODE.path)({})) as { status: number; body: { code: string } };

    expect(code.status).toBe(200);
    expect(await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: code.body.code, manager: deskId })).toMatchObject({ status: 200, body: { paired: [{ environment: deskId, machine: 'desk.example.ts.net' }] } });
    expect(await routeOf(desk, LINKS.path)({})).toMatchObject({ status: 200, body: { paired: [{ environment: laptopId, machine: 'laptop.example.ts.net' }] } });
    expect([extensionPages(temp.home), extensionPages(laptopHome.home)]).toEqual([['http://127.0.0.1/*', 'https://laptop.example.ts.net/*'], ['http://127.0.0.1/*', 'https://desk.example.ts.net/*']]);

    // The laptop calls the desk: pairing sends the waiting notice, which the desk applies.
    await until(() => laptop.store.link.notice(requestId)?.answer ?? null);
    expect(JSON.parse(laptop.store.link.notice(requestId)!.answer!)).toEqual({ answer: 'applied' });
    expect([desk.store.work.workItemsForTicket(ticketId), desk.store.link.ticketWork(ticketId), desk.store.work.ticket(ticketId)?.claimKey]).toEqual([[], laptopId, KEY]);

    // The desk calls the laptop: a page signed in to the desk gets a pairing code from the laptop for its device.
    const at = { host: 'desk.example.ts.net', login: 'alex@example.com', origin: 'https://desk.example.ts.net' } as const;
    const phone = desk.page!.access.exchangeCode(desk.page!.access.pair('desk.example.ts.net').code, undefined, at, 'Android · Chrome')!;
    const pageKey = desk.page!.opened(true, createHash('sha256').update(phone).digest('hex'));

    expect(await routeOf(desk, PAGE_PAIR_CODE.path)({ pageKey, environment: laptopId })).toEqual({ status: 200, body: { code: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/) } });

    // Forget on the desk ends the pairing on both sides.
    expect(await routeOf(desk, LINK_FORGET_ENVIRONMENT.path)({ environment: laptopId })).toEqual({ status: 200, body: { paired: [] } });
    expect(await routeOf(laptop, LINKS.path)({})).toEqual({ status: 200, body: { paired: [] } });
    expect([extensionPages(temp.home), extensionPages(laptopHome.home)]).toEqual([['http://127.0.0.1/*'], ['http://127.0.0.1/*']]);

    // Paired again, Forget on the laptop while the desk is offline ends the laptop's side; the desk drops its own at its next call.
    const again = (await routeOf(desk, LINK_CODE.path)({})) as { body: { code: string } };

    expect((await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: again.body.code })).status).toBe(200);
    delete ports['desk.example.ts.net'];
    expect(await routeOf(laptop, LINK_FORGET_ENVIRONMENT.path)({ environment: deskId })).toEqual({ status: 200, body: { paired: [] } });
    expect(desk.store.link.pairs(deskId)).toHaveLength(1);
    ports['desk.example.ts.net'] = () => deskHttp.port;
    expect(await routeOf(desk, PAGE_PAIR_CODE.path)({ pageKey, environment: laptopId })).toEqual({ status: 409, body: { error: 'This environment holds no pairing with that environment. Pair again.' } });
    expect(await routeOf(desk, LINKS.path)({})).toEqual({ status: 200, body: { paired: [] } });
  });

  it("start a desk ticket on the laptop through the page's start-ticket, whose notice removes the desk work item, answer a repeat with the same work item, and hold the desk's automatic start when the ticket returns", async () => {
    // Whether issue #7 is assigned, and the assignment's key.
    const assigned = { on: true, key: KEY };
    // The laptop's lookup finds the ticket blocked, so its queued work item starts no session in this test.
    const blocker = { url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'Blocker' };
    const issue = { ...TICKET, sourceId: null, assigned: true, pool: false, sortAt: null, enteredAt: null, keyed: true };
    const source = (polls: boolean) => ({
      name: 'github',
      poll: async () => ({ tickets: polls && assigned.on ? [issue] : [] }),
      lookup: async (url: string) => (url === URL7 ? { ticket: { ...issue, assigned: assigned.on, blockers: [blocker] }, assignmentKey: assigned.on ? assigned.key : null } : null),
      keyOfBranch: () => null,
      context: async () => ({ context: 'Issue 7 text' }),
      // The desk reads the claimed ticket's assignment, which the notice claimed.
      assignmentAt: async () => ({ ticket: { ...TICKET, open: true }, assignmentKey: assigned.on ? assigned.key : null, assigned: assigned.on }),
    });
    const playbooks = { 'dev:triage': { projectKey: 'acme', description: 'Triage', kind: 'triage', template: 'Classify.' }, 'dev:develop': { projectKey: 'acme', description: 'Develop', autoStart: true, template: 'Develop {{ticket.ref}}.' } };
    const sources = { github: { projectKey: 'acme', repo: 'o/r', logins: ['alex'], project: { owner: 'o', number: 1 }, namespace: 'dev', triagePlaybook: 'dev:triage' } };
    // The desk's classifier chooses dev:develop.
    const classify: Exec = async (file, args, options) => (args[0] === '-p' && !args.includes('--input-format') ? { code: 0, stdout: JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop' } }), stderr: '', missing: false, timedOut: false } : withWhois(file, args, options));

    // The project's auto-start is off at first, so the desk's own work item waits for Start.
    writeSettings({ harnesses: CHOSEN, sources, playbooks, projects: { acme: { name: 'ACME', autoStart: false } }, web: { allowedHosts: ['desk.example.ts.net'], allowedLogins: ['alex@example.com'] } });

    const desk = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: classify, makeSource: () => ({ source: source(true) }) } });

    closers.push(() => desk.close());

    const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: desk.routes, page: desk.page!, conversation: desk.conversation!, windowClosed: desk.windowClosed! });

    closers.push(() => http.close());
    await toggleSource(desk, { name: 'github', enabled: true });

    const deskId = desk.store.environment.get()!.id;
    const ticketId = await until(() => desk.store.work.findTicket('github', '7')?.id ?? null);
    const deskItem = await until(() => desk.store.work.workItemsForTicket(ticketId).find((one) => one.status === 'unstarted') ?? null);

    // The desk's row carries what another environment needs to start the ticket.
    expect((desk.services.snapshot() as Snapshot).workItems.find((one) => one.id === deskItem.id)?.startElsewhere).toEqual({ source: 'github', kind: 'github', sourceKey: '7', url: URL7, shown: 'dev:develop' });

    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());
    mkdirSync(join(laptopHome.home, '.volant'), { recursive: true });
    migrated.write(join(laptopHome.home, '.volant', 'volant.db'));
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({ harnesses: CHOSEN, sources: { ...sources, forum: { kind: 'forum', projectKey: 'acme' } }, playbooks, projects: { acme: { name: 'ACME', managedBy: { id: deskId, address: 'https://desk.example.ts.net' } } } }));

    const laptop = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: noCli, makeSource: () => ({ source: source(false) }) }, linkPost: servePost({ 'desk.example.ts.net': () => http.port }) });

    closers.push(() => laptop.close());
    // The laptop's sources work without being turned on, and one whose plugin is missing refuses no save, though turned on before.
    await toggleSource(laptop, { name: 'forum', enabled: true });
    expect(await routeOf(laptop, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 200, body: { done: true } });

    const laptopId = laptop.store.environment.get()!.id;
    const code = (await routeOf(desk, LINK_CODE.path)({})) as { status: number; body: { code: string } };

    expect((await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: code.body.code, manager: deskId })).status).toBe(200);

    // The page sends the laptop the desk row's ticket with the playbook chosen; the laptop makes its work item and tells the desk.
    const start = { opId: 'r-1', project: 'acme', source: 'github', kind: 'github', sourceKey: '7', url: URL7, shown: 'dev:develop', playbook: 'dev:develop', triage: ticketTriage({ workItem: (id) => desk.store.work.workItem(id), triage: (id) => desk.store.work.triagesFor(id).at(-1) ?? null, links: (id) => desk.store.work.linksFor(id) }, deskItem.id), prompt: 'Develop #7 with care.' };
    const started = await routeOf(laptop, START_TICKET.path)({ pageKey: laptop.page!.opened(false, 'sign-in-a'), ...start });

    expect(started).toMatchObject({ status: 200, body: { workItemId: expect.any(Number) } });

    const laptopItem = (started.body as { workItemId: number }).workItemId;

    expect(laptop.store.work.workItem(laptopItem)).toMatchObject({ status: 'queued', playbook: 'dev:develop', startPrompt: 'Develop #7 with care.' });
    // The laptop has no classifier here: it keeps the desk's triage.
    expect(laptop.store.work.triagesFor(laptopItem)).toEqual([expect.objectContaining({ playbook: 'dev:develop', context: expect.stringContaining('Issue 7 text') })]);
    await until(() => (desk.store.work.workItem(deskItem.id) === null ? true : null));
    expect(desk.store.link.ticketWork(ticketId)).toBe(laptopId);

    // The answer was lost: the page sends the same request again, from a reloaded page of the same sign-in, and gets the same work item.
    expect(await routeOf(laptop, START_TICKET.path)({ pageKey: laptop.page!.opened(false, 'sign-in-a'), ...start })).toEqual(started);
    expect(laptop.store.work.workItemsForTicket(laptop.store.work.findTicket('github', '7')!.id).map((one) => one.id)).toEqual([laptopItem]);

    // The ticket leaves and returns to the desk, auto-start now on: its playbook would start by itself, but the ticket was last worked on the laptop.
    expect(await routeOf(desk, AUTO_START_SET.path)({ enabled: true })).toEqual({ status: 200, body: { done: true } });
    await until(() => ((desk.services.snapshot() as Snapshot).autoStart ? true : null));
    assigned.on = false;
    await desk.services.sources.poll('github');
    await until(() => (desk.store.work.ticket(ticketId)?.assigned === false ? true : null));
    assigned.on = true;
    assigned.key = 'I:B';
    await desk.services.sources.poll('github');

    const held = await until(() => desk.store.work.workItemsForTicket(ticketId).find((one) => one.status === 'unstarted') ?? null);

    expect(held).toMatchObject({ playbook: 'dev:develop', error: expect.stringMatching(/^The ticket was last worked on in laptop/) });
  });

  it("relays a pairing code from the desk for a device of the laptop's page, which the page redeems for an ordinary sign-in that keeps where it came from", async () => {
    // The desk is on Tailscale, so it serves another environment's page, and gives pairing codes to environments paired with it.
    const tailscale: Exec = async (file, args, options) =>
      file.endsWith('tailscale') && args[0] === 'serve'
        ? { code: 0, stdout: JSON.stringify({ Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47616' } } } } }), stderr: '', missing: false, timedOut: false }
        : file.endsWith('tailscale') && args.join(' ') === 'status --json'
        ? { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.', UserID: 1, TailscaleIPs: ['100.64.0.1'] }, User: { '1': { LoginName: 'alex@example.com' } } }), stderr: '', missing: false, timedOut: false }
        : withWhois(file, args, options);

    writeSettings({ web: { tailscale: true, autoPair: true, allowedLogins: ['alex@example.com'] } });

    const desk = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: tailscale } });

    closers.push(() => desk.close());

    const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: desk.routes, page: desk.page!, conversation: desk.conversation!, windowClosed: desk.windowClosed! });

    closers.push(() => http.close());
    await until(() => desk.page!.remote!().machine ?? null);

    const deskId = desk.store.environment.get()!.id;
    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());
    mkdirSync(join(laptopHome.home, '.volant'), { recursive: true });
    migrated.write(join(laptopHome.home, '.volant', 'volant.db'));
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({}));

    const laptop = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: noCli }, linkPost: servePost({ 'desk.example.ts.net': () => http.port }) });

    closers.push(() => laptop.close());

    const laptopId = laptop.store.environment.get()!.id;

    // The laptop pairs with the desk by its address.
    const code = (await routeOf(desk, LINK_CODE.path)({})) as { status: number; body: { code: string } };

    expect(await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: code.body.code })).toMatchObject({ status: 200, body: { paired: [{ environment: deskId, machine: 'desk.example.ts.net' }] } });

    // Each `hello` lists the pairing; the desk's also names its page at its tailnet name, which the laptop, off Tailscale, has none of.
    const helloOf = (app: typeof desk): Record<string, unknown> => {
      const frames: string[] = [];

      app.conversation!(app.page!.opened(false, null), (frame) => frames.push(frame))!.close();
      return JSON.parse(/^data: (.*)$/m.exec(frames[0]!)![1]!) as Record<string, unknown>;
    };

    expect(helloOf(desk)).toMatchObject({ paired: [{ id: laptopId, address: 'https://laptop.example.ts.net' }], address: 'https://desk.example.ts.net' });
    expect(helloOf(laptop)).toMatchObject({ paired: [{ id: deskId, address: 'https://desk.example.ts.net' }] });
    expect(helloOf(laptop)).not.toHaveProperty('address');

    // A phone signed in to the laptop's page asks the laptop for a code from the desk.
    const at = { host: 'laptop.example.ts.net', login: 'alex@example.com', origin: 'https://laptop.example.ts.net' } as const;
    const phone = laptop.page!.access.exchangeCode(laptop.page!.access.pair('laptop.example.ts.net').code, undefined, at, 'Android · Chrome')!;
    const phoneHash = createHash('sha256').update(phone).digest('hex');
    const pageKey = laptop.page!.opened(true, phoneHash);
    const relayed = async (): Promise<string> => {
      const answer = await routeOf(laptop, PAGE_PAIR_CODE.path)({ pageKey, environment: deskId });

      expect(answer).toMatchObject({ status: 200 });
      return (answer.body as { code: string }).code;
    };

    // The page redeems it at the desk, as the Your environments dialog's Add does.
    const pairPage = (body: unknown, cookie?: string) =>
      new Promise<{ status: number; cookie: string; body: { error?: string } }>((resolve, reject) => {
        const outgoing = request(
          {
            host: '127.0.0.1',
            port: http.port,
            method: 'POST',
            path: '/v1/page/pair-page',
            headers: { Host: 'desk.example.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.7', 'X-Forwarded-Host': 'desk.example.ts.net', 'Tailscale-User-Login': 'alex@example.com', Origin: 'https://laptop.example.ts.net', 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/141.0 Mobile Safari/537.36', ...(cookie === undefined ? {} : { Cookie: cookie }) },
          },
          (response) => {
            let text = '';

            response.setEncoding('utf8');
            response.on('data', (chunk: string) => (text += chunk));
            response.on('end', () => resolve({ status: response.statusCode ?? 0, cookie: String(response.headers['set-cookie'] ?? '').split(';')[0]!, body: JSON.parse(text) as { error?: string } }));
          },
        );

        outgoing.on('error', reject);
        outgoing.end(JSON.stringify(body));
      });
    const paired = await pairPage({ code: await relayed() });

    expect(paired.status).toBe(200);
    expect(paired.cookie).toMatch(/^vc_page_[0-9a-f]{16}=[0-9a-f]{64}$/);

    const signIn = createHash('sha256').update(paired.cookie.split('=')[1]!).digest('hex');

    expect(desk.store.access.pageSession(signIn)).toMatchObject({ label: 'Android · Chrome', pageOrigin: 'https://laptop.example.ts.net', via: { environment: laptopId, device: phoneHash.slice(0, 8) }, enabled: true });

    // The desk's Devices names the laptop for it, and its On switch there is read-only.
    const devices = deviceRoutes({ access: desk.page!.access, signInOf: () => null, endSignIn: () => {}, relayedBy: desk.page!.relayedBy! });
    const enable = devices.find((one) => one.route.path === DEVICE_ENABLE.path)!;

    expect(await enable.answer({ id: signIn.slice(0, 8), enabled: false }, { key: 'k', remote: false })).toEqual({ status: 409, body: { error: "Turned on or off in laptop's Devices list, checked every hour." } });

    // Turned off, as the laptop's Devices list says at the next check: a relayed code does not replace it, a code from Pair a device does.
    desk.page!.access.enable(signIn, false);

    const refused = await pairPage({ code: await relayed() }, paired.cookie);

    expect([refused.status, refused.body.error]).toEqual([403, 'This device is turned off on desk.']);
    expect(desk.store.access.pageSession(signIn)?.enabled).toBe(false);
    expect((await pairPage({ code: desk.page!.access.pair('desk.example.ts.net').code }, paired.cookie)).status).toBe(200);
    expect(desk.store.access.pageSession(signIn)).toBeNull();

    // Another relayed sign-in, then Forget on the laptop: nothing checks that device any more, so the desk's own switch decides it.
    const kept = await pairPage({ code: await relayed() });
    const keptId = createHash('sha256').update(kept.cookie.split('=')[1]!).digest('hex').slice(0, 8);

    expect(await enable.answer({ id: keptId, enabled: false }, { key: 'k', remote: false })).toMatchObject({ status: 409 });
    expect(await routeOf(laptop, LINK_FORGET_ENVIRONMENT.path)({ environment: deskId })).toEqual({ status: 200, body: { paired: [] } });
    expect(desk.store.link.pairs(deskId)).toEqual([]);
    expect(await enable.answer({ id: keptId, enabled: false }, { key: 'k', remote: false })).toEqual({ status: 200, body: { enabled: false } });
  });
});
