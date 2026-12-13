import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssignmentLookup } from '@volant/domain/contract/source';
import type { ProjectSettings } from '@volant/domain/settings/settings';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { Store } from '../../db/store.js';
import { devicesProof, devicesProofHolds, LinkAccess } from '../../access/linkAccess.js';
import { deviceId } from '../../access/pageAccess.js';
import type { PageOrigin } from '../../access/pageAccess.js';
import { LinkDevices } from '../linkDevices.js';
import type { WhoIs } from '../../access/linkCaller.js';
import { Rig, issue } from '../../flow/test/flowRig.js';
import { until } from '../../test/helpers.js';
import { linkRoutes } from '../linkRoutes.js';
import { fetchPost, LinkSender } from '../linkSender.js';
import { listenHttp } from '../../routes/http.js';
import { handleRoute } from '../../routes/routeHandler.js';
import { PageAccess } from '../../access/pageAccess.js';
import { LINK_CODE, LINK_DEVICES, LINK_FORGET, LINK_FORGET_ENVIRONMENT, LINK_PAIR_AT, LINK_PAIR_CODE, LINK_PAIR_WITH, LINK_REVOKE, LINKS } from '@volant/shared/routes/linkRoutes';
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import type { RouteHandler } from '../../routes/routeHandler.js';
import type { RemoteAccess } from '../../access/pageAccess.js';
import { linkCommands } from '../linkCommands.js';
import { linkNotices } from '../../read-model/notices.js';
import type { LinkPost, LinkResponse } from '../linkSender.js';

const M_ID = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
const S_ID = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';
const DESK = 'https://desk.example.ts.net';
const LAPTOP: WhoIs = { machine: 'laptop.example.ts.net', tagged: false, login: 'alex@example.com' };
const PHONE: WhoIs = { machine: 'phone.example.ts.net', tagged: false, login: 'alex@example.com' };
const URL7 = 'https://github.com/acme/widgets/issues/7';
const KEY = 'issue:assignment-1';
const NOTICE = { project: 'acme', source: 'github', sourceKey: '7', url: URL7, key: KEY };

/** The managing environment: a flow harness's store, its link routes over real HTTP, and the source's current assignment of issue #7. */
class Manager {
  readonly h = new Rig();
  readonly access = new LinkAccess(this.h.store.link, () => this.id, () => this.h.now);
  id = M_ID;
  assignment: string | null = KEY;
  closed = false;
  readFails: string | null = null;
  reads = 0;
  /** The paths called, in order. */
  readonly calls: string[] = [];
  managed = ['acme'];
  autoPair = false;
  readonly pageAccess = new PageAccess(this.h.store.access, () => this.h.now);
  server: Server | null = null;

  async listen(): Promise<number> {
    const routes = linkRoutes({
      access: this.access,
      environment: () => this.id,
      remote: () => ({ hosts: ['desk.example.ts.net'], logins: ['alex@example.com'], machine: { host: 'desk.example.ts.net', addresses: ['100.64.0.1'] } }),
      whois: async (address) => (address === '100.64.0.2' ? LAPTOP : address === '100.64.0.3' ? PHONE : null),
      managed: () => this.managed,
      sourceProject: (name) => (name === 'github' ? 'acme' : null),
      operations: this.h.store.operations,
      withAssignment: async <T>(url: string, apply: (name: string, lookup: Exclude<AssignmentLookup, { error: string }>) => T) => {
        this.reads++;
        await new Promise((done) => setTimeout(done, 5));

        return this.readFails !== null ? { error: this.readFails } : { value: apply('github', { ticket: { sourceKey: url.endsWith('/8') ? '8' : '7', ref: '#7', repo: '', title: 'Fix', url, open: !this.closed }, assignmentKey: this.assignment, assigned: this.assignment !== null }) };
      },
      claim: (event, done) => {
        const answer = this.h.send(event).notice!;

        done(answer);
        return answer;
      },
      transaction: (fn) => this.h.store.transaction(fn),
      now: () => this.h.now,
      pageAccess: () => this.pageAccess,
      autoPair: () => this.autoPair,
      peer: (id) => this.h.store.link.peer(this.id, id),
    });

    this.server = createServer((incoming, response) => {
      const path = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname;

      this.calls.push(path);
      routes.answer(incoming, response, path);
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done));
    return (this.server.address() as AddressInfo).port;
  }

  close(): Promise<void> {
    return new Promise((done) => (this.server === null ? done() : this.server.close(() => done())));
  }
}

/** Posts to `https://desk.example.ts.net` as `tailscale serve` would deliver it from the laptop: to the manager's port, with serve's headers. */
function servePost(port: () => number, headers: Record<string, string> = {}): LinkPost {
  return (url, body) =>
    new Promise<LinkResponse>((resolve, reject) => {
      const target = new URL(url);
      const text = JSON.stringify(body);
      const outgoing = request(
        { host: '127.0.0.1', port: port(), method: 'POST', path: target.pathname, headers: { Host: target.host, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'X-Forwarded-Host': target.host, 'Tailscale-User-Login': 'alex@example.com', ...headers } },
        (response) => {
          let answer = '';

          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (answer += chunk));
          response.on('end', () => {
            let parsed: unknown = null;

            try {
              parsed = JSON.parse(answer);
            } catch {
              // Kept as null.
            }

            resolve({ status: response.statusCode ?? 0, body: parsed });
          });
        },
      );

      outgoing.on('error', reject);
      outgoing.end(text);
    });
}

let dir: string;
let manager: Manager;
let port: number;
let senderStore: Store;
let projects: Record<string, ProjectSettings>;

/** The sending environment, with `post` in place of the HTTP one. */
function sender(post: LinkPost = servePost(() => port)): LinkSender {
  return new LinkSender({ store: senderStore.link, environment: () => S_ID, projects: () => projects, post, now: () => manager.h.now, log: () => {}, changed: () => {} });
}

async function paired(post?: LinkPost): Promise<LinkSender> {
  const one = sender(post);

  expect(await one.pair('acme', manager.access.code('desk.example.ts.net', ['acme']).code)).toBeNull();
  return one;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'link-'));
  manager = new Manager();
  port = await manager.listen();
  senderStore = Store.open(join(dir, 'sender.db'));
  projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: DESK } } };
  // Issue #7 arrived at the managing environment, which made it a work item that never started.
  manager.h.poll(issue('7'));
});

afterEach(async () => {
  await manager.close();
  senderStore.close();
  rmSync(dir, { recursive: true, force: true });
});

const ticketId = (): number => manager.h.store.work.findTicket('github', '7')!.id;

describe('pairing', () => {
  it('exchanges a code once for a token and secret the sender keeps under its own ID, and the manager lists the grant by machine', async () => {
    const code = manager.access.code('desk.example.ts.net', ['acme']).code;
    const one = sender();

    expect(await one.pair('acme', code)).toBeNull();
    expect(senderStore.link.peer(S_ID, M_ID)).toMatchObject({ address: DESK, projects: ['acme'] });
    expect(manager.access.grants()).toEqual([expect.objectContaining({ sender: S_ID, machine: 'laptop.example.ts.net', login: 'alex@example.com', projects: ['acme'] })]);
    expect(await one.pair('acme', code)).toMatch(/wrong or has expired/);
    expect(one.view()).toEqual([{ project: 'acme', manager: M_ID, address: DESK, paired: true, waiting: 0, waitingSince: null, lastError: null }]);
  });

  it('is refused for another managing environment, a project the code does not cover, an older sender and through anything but serve', async () => {
    projects = { acme: { name: 'ACME', managedBy: { id: S_ID.replace('b2', 'c3'), address: DESK } } };
    expect(await sender().pair('acme', manager.access.code('desk.example.ts.net', ['acme']).code)).toMatch(/^This is environment 6f0d/);

    projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: DESK } } };
    expect(await sender().pair('acme', manager.access.code('desk.example.ts.net', ['other']).code)).toMatch(/^That code pairs this machine for other, not acme\./);

    const old = await servePost(() => port)(`${DESK}/v1/link/pair`, { code: manager.access.code('desk.example.ts.net', ['acme']).code, environment: S_ID, manager: M_ID, project: 'acme', protocol: { version: 1, oldest: 1, capabilities: [] } });

    expect([old.status, (old.body as { code: string }).code, (old.body as { error: string }).error]).toEqual([409, 'incompatible', expect.stringMatching(/Update Volant Code on laptop\.example\.ts\.net/)]);
    expect(await sender(servePost(() => port, { 'X-Forwarded-For': '100.64.0.9' })).pair('acme', manager.access.code('desk.example.ts.net', ['acme']).code)).toMatch(/did not name the calling machine/);
    expect(senderStore.link.peers(S_ID)).toEqual([]);
  });

  it('is not kept when another environment answers at the address', async () => {
    manager.id = '11111111-2222-4333-8444-555555555555';
    projects = { acme: { name: 'ACME', managedBy: { id: manager.id, address: DESK } } };

    // The server answers its own ID, which the sender checks against settings before keeping anything.
    const forged: LinkPost = async (url, body) => {
      const answer = await servePost(() => port)(url, body);

      return { ...answer, body: { ...(answer.body as object), environment: M_ID } };
    };

    expect(await sender(forged).pair('acme', manager.access.code('desk.example.ts.net', ['acme']).code)).toMatch(/is environment 6f0d.*not 11111111/);
    expect(senderStore.link.peers(S_ID)).toEqual([]);
  });
});

describe('notices', () => {
  it('waits while not paired, then is applied once paired: the never-started work item goes and the ticket names the sender', async () => {
    const one = sender();
    const requestId = one.enqueue(NOTICE);

    await one.send();
    expect([senderStore.link.notice(requestId)?.answer, manager.calls]).toEqual([null, []]);
    expect(one.view()).toEqual([expect.objectContaining({ paired: false, waiting: 1 })]);

    expect(await one.pair('acme', manager.access.code('desk.example.ts.net', ['acme']).code)).toBeNull();
    await one.send();

    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'applied' });
    expect(manager.calls).toEqual(['/v1/link/pair', '/v1/link/challenge', '/v1/link/notice']);
    expect([manager.h.store.work.workItemsForTicket(ticketId()), manager.h.store.link.ticketWork(ticketId())]).toEqual([[], S_ID]);
  });

  it('is sent again with the same request ID after a lost answer, and has its effect once', async () => {
    let lose = true;
    const post = servePost(() => port);
    const one = await paired(async (url, body) => {
      const answer = await post(url, body);

      if (lose && url.endsWith('/v1/link/notice')) {
        lose = false;
        throw new Error('socket hang up');
      }

      return answer;
    });
    const requestId = one.enqueue(NOTICE);

    await one.send();
    expect(senderStore.link.notice(requestId)).toMatchObject({ answer: null, attempts: 1, lastError: expect.stringContaining('socket hang up') });

    // Meanwhile the assignment changed: the recorded answer stands, the claim is not read or applied again.
    manager.assignment = 'issue:assignment-2';
    await one.send();

    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'applied' });
    expect(manager.reads).toBe(1);
    expect(manager.h.store.ticketHistory(ticketId())!.events.filter((one) => one.type === 'environment-claim')).toHaveLength(1);
  });

  it('settles a stale assignment without changing anything', async () => {
    const one = await paired();
    const requestId = one.enqueue({ ...NOTICE, key: 'issue:assignment-0' });

    await one.send();
    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'stale' });
    expect(manager.h.store.work.workItemsForTicket(ticketId())).toHaveLength(1);
  });

  it('keeps waiting when the managing environment cannot read the assignment, and records nothing there', async () => {
    const one = await paired();
    const requestId = one.enqueue(NOTICE);

    manager.readFails = 'GitHub did not answer';
    await one.send();
    expect(senderStore.link.notice(requestId)).toMatchObject({ answer: null, lastError: expect.stringContaining('GitHub did not answer') });
    expect(manager.h.store.operations.find(`environment:${S_ID}`, 'link-notice', requestId)).toBeNull();
    expect(one.view()).toEqual([expect.objectContaining({ paired: true, waiting: 1, waitingSince: manager.h.now, lastError: expect.stringContaining('GitHub did not answer') })]);

    manager.readFails = null;
    await one.send();
    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'applied' });
  });

  it('does not send its token when the proof fails, as from a relay or with another secret', async () => {
    const one = await paired();
    const peer = senderStore.link.peer(S_ID, M_ID)!;
    const requestId = one.enqueue(NOTICE);

    senderStore.link.savePeer({ ...peer, secret: 'ef'.repeat(32) });
    await one.send();
    expect(manager.calls.at(-1)).toBe('/v1/link/challenge');
    expect(senderStore.link.notice(requestId)?.lastError).toMatch(/did not prove it is environment 6f0d/);

    // A proof the real manager gave for its own address does not hold at another address the settings name.
    senderStore.link.savePeer(peer);
    projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: 'https://relay.example.ts.net' } } };

    const relay = servePost(() => port);

    await sender(async (url, body) => relay(url.replace('relay.example.ts.net', 'desk.example.ts.net'), body)).send();
    expect(manager.calls.filter((path) => path === '/v1/link/notice')).toEqual([]);
    expect(senderStore.link.notice(requestId)?.answer).toBeNull();
  });

  it('drops the pairing when the managing environment revoked it, and shows the project not paired', async () => {
    const one = await paired();
    const requestId = one.enqueue(NOTICE);

    expect(manager.access.revoke(S_ID)).toBe(true);
    await one.send();
    expect([senderStore.link.peer(S_ID, M_ID), senderStore.link.notice(requestId)?.answer]).toEqual([null, null]);
    expect(one.view()).toEqual([expect.objectContaining({ paired: false, waiting: 1 })]);
  });

  it('settles a notice as moot once this environment manages the project, and sends none queued under another environment ID', async () => {
    const one = await paired();
    const copied = 'copied-request';

    senderStore.link.enqueue({ ...NOTICE, requestId: copied, self: 'another-environment', createdAt: 1 });

    const requestId = one.enqueue(NOTICE);

    projects = { acme: { name: 'ACME', managedBy: { id: S_ID, address: null } } };
    await one.send();
    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'moot' });
    expect(senderStore.link.notice(copied)?.answer).toBeNull();
    expect(manager.calls.filter((path) => path === '/v1/link/notice')).toEqual([]);
  });
});

describe('the notice route', () => {
  const post = (body: object) => servePost(() => port)(`${DESK}/v1/link/notice`, { requestId: 'r1', ...NOTICE, protocol: PROTOCOL, ...body });

  /** Pairs and answers the token the managing environment gave. */
  const token = async (): Promise<string> => {
    await paired();
    return senderStore.link.peer(S_ID, M_ID)!.token;
  };

  it('refuses a project the grant does not cover or the manager does not manage, a source it does not have and an unknown token', async () => {
    const given = await token();

    expect((await post({ token: given, project: 'other' })).status).toBe(403);
    manager.managed = [];
    expect((await post({ token: given })).status).toBe(409);
    manager.managed = ['acme'];
    expect((await post({ token: given, source: 'zoho' })).status).toBe(409);
    expect(await post({ token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(manager.reads).toBe(0);
  });

  it("refuses the token from another machine, and another request's details under a used request ID", async () => {
    const given = await token();

    expect((await servePost(() => port, { 'X-Forwarded-For': '100.64.0.9' })(`${DESK}/v1/link/notice`, { token: given, requestId: 'r1', ...NOTICE, protocol: PROTOCOL })).status).toBe(403);
    expect(await post({ token: given })).toMatchObject({ status: 200, body: { answer: 'applied' } });
    expect((await post({ token: given, key: 'issue:assignment-9' })).status).toBe(409);
  });

  it('applies two copies of one request sent at once a single time', async () => {
    const given = await token();
    const answers = await Promise.all([post({ token: given }), post({ token: given })]);

    expect(answers.map((one) => one.body)).toEqual([{ answer: 'applied' }, { answer: 'applied' }]);
    expect(manager.reads).toBe(1);
  });

  it('answers no challenge for a sender without a grant from that machine', async () => {
    await token();

    const challenge = (headers: Record<string, string>, environment: string) => servePost(() => port, headers)(`${DESK}/v1/link/challenge`, { environment, manager: M_ID, nonce: 'ab'.repeat(32), protocol: PROTOCOL });

    expect((await challenge({}, S_ID)).status).toBe(200);
    expect((await challenge({}, '99999999-2222-4333-8444-555555555555')).status).toBe(401);
    expect((await challenge({ 'X-Forwarded-For': '100.64.0.9' }, S_ID)).status).toBe(403);
    // The answer holds a proof, never the token or the secret.
    expect(JSON.stringify((await challenge({}, S_ID)).body)).not.toContain(senderStore.link.peer(S_ID, M_ID)!.secret);
  });
});

describe('fetchPost', () => {
  it('refuses a redirect', async () => {
    const redirecting = createServer((_incoming, response) => {
      response.writeHead(307, { Location: 'http://127.0.0.1:1/elsewhere' });
      response.end();
    });

    await new Promise<void>((done) => redirecting.listen(0, '127.0.0.1', done));

    try {
      await expect(fetchPost(`http://127.0.0.1:${(redirecting.address() as AddressInfo).port}/v1/link/notice`, {})).rejects.toThrow();
    } finally {
      await new Promise((done) => redirecting.close(done));
    }
  });
});

describe('the page port', () => {
  it('answers the link paths through the link routes before any page sign-in, and the link token reaches no page route', async () => {
    const asked: string[] = [];
    const http = await listenHttp({
      identity: { server: 'volant', protocol: 1, version: 't', pid: 1 },
      onShutdown: () => {},
      routes: [handleRoute(LINKS, async () => ({ status: 200, body: { grants: [], peers: [], paired: [] } }))],
      page: {
        access: new PageAccess(senderStore.access),
        asset: () => null,
        opened: () => 'k',
        isPage: () => false,
        scopes: {} as never,
        link: {
          answer: (incoming, response, path) => {
            incoming.resume();
            asked.push(`${incoming.method ?? ''} ${path}`);
            response.writeHead(204);
            response.end();
          },
        },
      },
    });

    try {
      const call = (path: string, headers: Record<string, string>) =>
        new Promise<number>((resolve, reject) => {
          const outgoing = request({ host: '127.0.0.1', port: http.port, method: 'POST', path, headers: { 'Content-Type': 'application/json', ...headers } }, (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          });

          outgoing.on('error', reject);
          outgoing.end('{}');
        });

      expect(await call('/v1/link/notice', { Host: `127.0.0.1:${http.port}`, Cookie: `vc_page=${'ab'.repeat(32)}` })).toBe(204);
      expect(await call('/v1/link/pair', { Host: `127.0.0.1:${http.port}` })).toBe(204);
      expect(asked).toEqual(['POST /v1/link/notice', 'POST /v1/link/pair']);
      expect(await call(`${LINKS.path}?pageKey=k`, { Host: `127.0.0.1:${http.port}`, Cookie: 'vc_link=1', Origin: `http://127.0.0.1:${http.port}` })).toBe(401);
    } finally {
      await http.close();
    }
  });
});

describe('the link commands', () => {
  const answer = async (handlers: RouteHandler[], route: { path: string }, input: unknown) => handlers.find((one) => one.route.path === route.path)!.answer(input, { key: 'k', remote: false });

  it('give a link code for the first remote host and the projects this environment manages, or say why not', async () => {
    let remote: RemoteAccess = { hosts: [], logins: [] };
    let managed = ['acme'];
    const handlers = linkCommands({ access: manager.access, sender: sender(), remote: () => remote, managed: () => managed, signInOf: () => null });

    expect(await answer(handlers, LINK_CODE, {})).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^Pairing an environment needs remote access/) } });
    remote = { hosts: ['desk.example.ts.net'], logins: ['alex@example.com'] };
    expect(await answer(handlers, LINK_CODE, {})).toMatchObject({ status: 200, body: { host: 'desk.example.ts.net', projects: ['acme'] } });
    // With no project managed, the code pairs an environment outside any project.
    managed = [];
    expect(await answer(handlers, LINK_CODE, {})).toMatchObject({ status: 200, body: { projects: [] } });
  });

  it('pair, list, revoke and forget', async () => {
    const one = sender();
    const handlers = linkCommands({ access: manager.access, sender: one, remote: () => ({ hosts: ['desk.example.ts.net'], logins: ['alex@example.com'] }), managed: () => ['acme'], signInOf: () => null });
    const code = ((await answer(handlers, LINK_CODE, {})) as { body: { code: string } }).body.code;

    expect(await answer(handlers, LINK_PAIR_WITH, { project: 'acme', code })).toMatchObject({ status: 200, body: { grants: [expect.objectContaining({ environment: S_ID, machine: 'laptop.example.ts.net' })], peers: [expect.objectContaining({ project: 'acme', paired: true })] } });
    expect(await answer(handlers, LINK_PAIR_WITH, { project: 'acme', code })).toMatchObject({ status: 409 });
    expect(await answer(handlers, LINK_REVOKE, { environment: S_ID })).toEqual({ status: 200, body: { revoked: 1 } });
    expect(await answer(handlers, LINK_REVOKE, { environment: S_ID })).toMatchObject({ status: 404 });
    expect(await answer(handlers, LINK_FORGET, { project: 'acme' })).toMatchObject({ status: 200, body: { peers: [expect.objectContaining({ paired: false })] } });
    expect(await answer(handlers, LINK_FORGET, { project: 'acme' })).toMatchObject({ status: 409 });
  });
});

describe('the bell', () => {
  it('says a project managed elsewhere is not paired, and that its notices waited ten minutes, with why', () => {
    const now = 1_000_000_000;
    const peer = { project: 'acme', manager: M_ID, address: DESK, paired: true, waiting: 2, waitingSince: now - 10 * 60_000, lastError: 'desk.example.ts.net could not be reached' };

    expect(linkNotices({ link: [{ ...peer, paired: false, waiting: 0, waitingSince: null, lastError: null }] }, now)).toEqual([
      { id: `link:unpaired:acme:${M_ID}`, class: 'action', text: `Work started here in acme is not reported to its managing environment ${M_ID} at ${DESK}, since this machine is not paired with it. Pair on the project's General page in Settings.`, dismiss: null, action: { kind: 'settings', label: 'Open Settings' } },
    ]);
    expect(linkNotices({ link: [peer] }, now)).toEqual([expect.objectContaining({ class: 'transient', text: `2 notices of work started here in acme have waited 10 minutes for environment ${M_ID} at ${DESK}: desk.example.ts.net could not be reached` })]);
    expect(linkNotices({ link: [{ ...peer, waitingSince: now - 10 * 60_000 + 1 }] }, now)).toEqual([]);
    expect(linkNotices({ link: [{ ...peer, waiting: 0, waitingSince: null, lastError: null }] }, now)).toEqual([]);
  });
});

describe('review fixes', () => {
  it('sends each token only to the address whose proof it holds, when the address changes between two notices of a round', async () => {
    const post = servePost(() => port);
    const sent: string[] = [];
    const one = await paired(async (url, body) => {
      sent.push(url);

      // The second address is another machine: it answers the challenge with a proof it cannot make.
      if (url.startsWith('https://other.example.ts.net')) {
        return url.endsWith('/v1/link/challenge') ? { status: 200, body: { protocol: PROTOCOL, proof: 'ab'.repeat(32) } } : { status: 200, body: { answer: 'applied' } };
      }

      // Settings move the managing environment after the first notice was sent.
      if (url.endsWith('/v1/link/notice')) {
        projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: 'https://other.example.ts.net' } } };
      }

      return post(url, body);
    });
    const first = one.enqueue(NOTICE);

    manager.h.now += 1;

    const second = one.enqueue({ ...NOTICE, sourceKey: '8', url: URL7.replace('/7', '/8') });

    await one.send();
    expect(JSON.parse(senderStore.link.notice(first)!.answer!)).toEqual({ answer: 'applied' });
    expect(senderStore.link.notice(second)).toMatchObject({ answer: null, lastError: expect.stringMatching(/did not prove/) });
    expect(sent.filter((url) => url.startsWith('https://other.example.ts.net'))).toEqual(['https://other.example.ts.net/v1/link/challenge']);
  });

  it('keeps a notice answer past the seven days other operations are kept', async () => {
    const one = await paired();
    const requestId = one.enqueue(NOTICE);

    await one.send();
    manager.h.now += 8 * 86_400_000;
    manager.h.store.operations.save('someone', 'other', 'x', { input: 'i', result: '{}' }, manager.h.now);
    expect(manager.h.store.operations.find(`environment:${S_ID}`, 'link-notice', requestId)).not.toBeNull();
  });

  it('refuses another payload under a request ID that is being applied', async () => {
    await paired();

    const token = senderStore.link.peer(S_ID, M_ID)!.token;
    const send = (body: object) => servePost(() => port)(`${DESK}/v1/link/notice`, { token, requestId: 'r2', ...NOTICE, protocol: PROTOCOL, ...body });
    const [first, other] = await Promise.all([send({}), send({ key: 'issue:assignment-9' })]);

    expect([first.status, other.status]).toEqual([200, 409]);
  });

  it('answers a notice for a closed ticket as stale', async () => {
    const one = await paired();
    const requestId = one.enqueue(NOTICE);
    const closed: Manager['assignment'] = KEY;

    manager.assignment = closed;
    manager.closed = true;
    await one.send();
    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'stale' });
  });

  it('keeps a newer pairing when a late answer revokes the token before it, and one an unproven address refuses', async () => {
    const one = await paired();
    const old = senderStore.link.peer(S_ID, M_ID)!;

    senderStore.link.savePeer({ ...old, token: 'cd'.repeat(32) });
    expect(senderStore.link.dropPeer(S_ID, M_ID, old.token)).toBe(false);
    expect(senderStore.link.peer(S_ID, M_ID)?.token).toBe('cd'.repeat(32));

    // A new address that answers the challenge with revoked has proven nothing, so the pairing stays.
    projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: 'https://other.example.ts.net' } } };

    const refusing = sender(async () => ({ status: 401, body: { error: 'no', code: 'link-revoked' } }));

    refusing.enqueue(NOTICE);
    await refusing.send();
    expect(senderStore.link.peer(S_ID, M_ID)).not.toBeNull();
    void one;
  });

  it('treats a pairing that does not cover the project as not paired, and the notice waits', async () => {
    const one = await paired();
    const peer = senderStore.link.peer(S_ID, M_ID)!;

    senderStore.link.savePeer({ ...peer, projects: ['other'] });

    const requestId = one.enqueue(NOTICE);

    await one.send();
    expect([senderStore.link.notice(requestId)?.attempts, one.view()[0]?.paired]).toEqual([0, false]);
  });

  it('writes nothing once stopped, while an answer is on its way', async () => {
    let release = (): void => {};
    const held = new Promise<void>((done) => (release = done));
    const post = servePost(() => port);
    const one = await paired(async (url, body) => {
      const answer = await post(url, body);

      if (url.endsWith('/v1/link/notice')) await held;
      return answer;
    });
    const requestId = one.enqueue(NOTICE);
    const round = one.send();

    await until(() => (manager.calls.includes('/v1/link/notice') ? true : null));

    const stopped = one.stop();

    release();
    await Promise.all([round, stopped]);
    expect(senderStore.link.notice(requestId)).toMatchObject({ answer: null, attempts: 0 });
    await one.send();
    expect(senderStore.link.notice(requestId)?.answer).toBeNull();
  });

  it("holds no grant of the environment a store was copied from", () => {
    const original = new LinkAccess(manager.h.store.link, () => M_ID, () => manager.h.now);
    const copy = new LinkAccess(manager.h.store.link, () => '99999999-2222-4333-8444-555555555555', () => manager.h.now);
    const { token } = original.grant(S_ID, { host: 'desk.example.ts.net', machine: LAPTOP.machine, login: 'alex@example.com' }, ['acme']);

    expect([copy.grants(), copy.holder(token, { host: 'desk.example.ts.net', machine: LAPTOP.machine, login: 'alex@example.com' })]).toEqual([[], null]);
  });
});

describe('auto pairing', () => {
  // A device on the desk's tailnet name, which a relayed code signs in for the laptop's page.
  const AT: PageOrigin = { host: 'desk.example.ts.net', login: 'alex@example.com', origin: DESK };
  const LAPTOP_PAGE = 'https://laptop.example.ts.net';

  async function pairedAt(post?: LinkPost): Promise<LinkSender> {
    const one = sender(post);

    expect(await one.pairAt('desk.example.ts.net', manager.access.code('desk.example.ts.net', []).code)).toBeNull();
    return one;
  }

  it('pairs by address with no project or manager, keeping the ID the environment answers, and forgets it', async () => {
    const one = sender();

    expect(await one.pairAt('desk.example.ts.net/page', 'AAAA-AAAA')).toMatch(/wrong or has expired/);
    expect(await one.pairAt('http://desk.example.ts.net:8080', 'AAAA-AAAA')).toMatch(/^Type the environment's page address/);
    expect(await one.pairAt('desk.example.ts.net', manager.access.code('desk.example.ts.net', []).code)).toBeNull();
    expect(senderStore.link.peer(S_ID, M_ID)).toMatchObject({ address: DESK, projects: [] });
    expect(one.paired()).toEqual([{ environment: M_ID, address: DESK, projects: [], pairedAt: manager.h.now }]);
    expect(manager.access.grants()).toEqual([expect.objectContaining({ sender: S_ID, machine: 'laptop.example.ts.net', projects: [] })]);
    expect(one.forgetEnvironment(M_ID)).toBeNull();
    expect(one.forgetEnvironment(M_ID)).toMatch(/holds no pairing/);
  });

  it('asks for a pairing code only after the proof holds, and the code signs the device in with the environment and device it came through', async () => {
    const one = await pairedAt();

    // With Auto pairing off the environment refuses, with a code the page reads.
    expect(await one.pairCode(M_ID, 'abcd1234')).toEqual({ error: 'Auto pairing is off on desk. Add it with a code, or turn it on in Settings › Devices on desk.', refusal: 'auto-pair-off' });
    manager.autoPair = true;

    const answer = await one.pairCode(M_ID, 'abcd1234');

    expect(manager.calls.slice(-2)).toEqual(['/v1/link/challenge', '/v1/link/pair-code']);
    expect(answer).toEqual({ code: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/) });

    // The code is an ordinary device code, good once, for the page it is redeemed for only.
    const code = (answer as { code: string }).code;

    expect(manager.pageAccess.exchangeCode(code, undefined, AT, 'Android · Chrome')).toBeNull();

    const again = (await one.pairCode(M_ID, 'abcd1234')) as { code: string };
    const cookie = manager.pageAccess.exchangeCode(again.code, undefined, AT, 'Android · Chrome', LAPTOP_PAGE);

    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect(manager.pageAccess.devices()).toEqual([expect.objectContaining({ pageOrigin: LAPTOP_PAGE, via: { environment: S_ID, device: 'abcd1234' }, enabled: true })]);

    // A wrong secret stops the token before the pairing code route.
    const calls = manager.calls.length;

    senderStore.link.savePeer({ ...senderStore.link.peer(S_ID, M_ID)!, secret: 'ef'.repeat(32) });
    expect(await one.pairCode(M_ID, 'abcd1234')).toEqual({ error: expect.stringMatching(/did not prove it is environment 6f0d/) });
    expect(manager.calls.slice(calls)).toEqual(['/v1/link/challenge']);
    expect(await one.pairCode('11111111-2222-4333-8444-555555555555', 'abcd1234')).toEqual({ error: expect.stringMatching(/holds no pairing/) });
  });

  it('refuses a pairing code with no grant, from another machine, for another environment, or to a caller without auto-pair', async () => {
    await pairedAt();
    manager.autoPair = true;

    const token = senderStore.link.peer(S_ID, M_ID)!.token;
    const ask = (body: Record<string, unknown>, from?: string) => servePost(() => port, from === undefined ? {} : { 'X-Forwarded-For': from })(`${DESK}${LINK_PAIR_CODE.path}`, { token, manager: M_ID, device: 'abcd1234', protocol: PROTOCOL, ...body });

    expect(await ask({ token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(await ask({}, '100.64.0.3')).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(await ask({ manager: S_ID })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^This is environment 6f0d/) } });
    expect(await ask({ protocol: { ...PROTOCOL, capabilities: ['notice'] } })).toMatchObject({ status: 409, body: { code: 'incompatible', error: expect.stringMatching(/Update Volant Code on laptop\.example\.ts\.net/) } });
    expect(await ask({ device: 'not-an-id' })).toMatchObject({ status: 400 });
    expect(manager.pageAccess.devices()).toEqual([]);
  });

  it("answers the page's request with a code for the page key's own sign-in, never a device the page names", async () => {
    const one = await pairedAt();
    const signIns = new Map([['k', 'ab'.repeat(32)]]);
    const handlers = linkCommands({ access: manager.access, sender: one, remote: () => ({ hosts: [], logins: [] }), managed: () => [], signInOf: (key) => signIns.get(key) ?? null });
    const ask = (key: string) => handlers.find((handler) => handler.route.path === PAGE_PAIR_CODE.path)!.answer({ environment: M_ID, device: 'ffffffff' }, { key, remote: true });

    expect(await ask('k')).toEqual({ status: 409, body: { error: expect.stringMatching(/^Auto pairing is off on desk/), code: 'auto-pair-off' } });
    manager.autoPair = true;
    expect(await ask('k')).toEqual({ status: 200, body: { code: expect.any(String) } });
    expect(await ask('none')).toMatchObject({ status: 409 });

    const code = ((await ask('k')) as { body: { code: string } }).body.code;

    manager.pageAccess.exchangeCode(code, undefined, AT, 'Android · Chrome', LAPTOP_PAGE);
    expect(manager.pageAccess.devices()).toEqual([expect.objectContaining({ via: { environment: S_ID, device: deviceId('ab'.repeat(32)) } })]);

    // Pair and forget by address through the commands.
    const local = linkCommands({ access: manager.access, sender: sender(), remote: () => ({ hosts: ['desk.example.ts.net'], logins: ['alex@example.com'] }), managed: () => [], signInOf: () => null });
    const command = (route: { path: string }, input: unknown) => local.find((handler) => handler.route.path === route.path)!.answer(input, { key: 'k', remote: false });

    expect(await command(LINK_PAIR_AT, { address: DESK, code: manager.access.code('desk.example.ts.net', []).code })).toMatchObject({ status: 200, body: { paired: [expect.objectContaining({ environment: M_ID, address: DESK })] } });
    expect(await command(LINK_FORGET_ENVIRONMENT, { environment: M_ID })).toMatchObject({ status: 200, body: { paired: [] } });
    expect(await command(LINK_FORGET_ENVIRONMENT, { environment: M_ID })).toMatchObject({ status: 409 });
  });

  describe('the device check route', () => {
    // The desk holds a pairing with the laptop, which gave sign-ins through the desk's relay and asks about them.
    const SECRET = 'cd'.repeat(32);
    let on: string;
    let off: string;

    beforeEach(() => {
      manager.h.store.link.savePeer({ self: M_ID, manager: S_ID, address: 'https://laptop.example.ts.net', token: 'aa'.repeat(32), secret: SECRET, projects: [], pairedAt: 1 });

      const signIn = () => manager.pageAccess.exchangeCode(manager.pageAccess.pair('desk.example.ts.net').code, undefined, AT, 'Android · Chrome')!;

      signIn();
      on = manager.pageAccess.devices()[0]!.id;
      signIn();
      off = manager.pageAccess.devices().find((one) => one.id !== on)!.id;
      manager.pageAccess.enable(manager.pageAccess.find(off)!, false);
    });

    const ask = (devices: string[], body: Record<string, unknown> = {}, from?: string) =>
      servePost(() => port, from === undefined ? {} : { 'X-Forwarded-For': from })(`${DESK}${LINK_DEVICES.path}`, { environment: S_ID, devices, proof: devicesProof(SECRET, { issuer: S_ID, sender: M_ID, origin: DESK, devices }), protocol: PROTOCOL, ...body });

    it("answers each device on, off or gone from this environment's Devices", async () => {
      expect(await ask([on, off, '00000000'])).toEqual({ status: 200, body: { devices: [{ id: on, state: 'on' }, { id: off, state: 'off' }, { id: '00000000', state: 'gone' }] } });
    });

    it('answers gone for a sign-in past its 30 days unused that is not yet trimmed, and counts no use', async () => {
      const before = manager.pageAccess.devices();

      manager.h.now += 30 * 86_400_000;
      expect(await ask([on, off])).toMatchObject({ body: { devices: [{ id: on, state: 'on' }, { id: off, state: 'off' }] } });
      manager.h.now += 1;
      expect(await ask([on, off])).toMatchObject({ body: { devices: [{ id: on, state: 'gone' }, { id: off, state: 'gone' }] } });
      expect(manager.pageAccess.devices()).toEqual(before);
    });

    it("is refused with no pairing, from a machine other than the pairing's, with a wrong proof, and without auto-pair", async () => {
      expect(await ask([on], { environment: '11111111-2222-4333-8444-555555555555' })).toMatchObject({ status: 401 });
      expect(await ask([on], {}, '100.64.0.3')).toMatchObject({ status: 403, body: { error: expect.stringMatching(/not at phone\.example\.ts\.net/) } });
      expect(await ask([on], { proof: devicesProof(SECRET, { issuer: S_ID, sender: M_ID, origin: DESK, devices: [off] }) })).toMatchObject({ status: 403 });
      expect(await ask([on], { proof: devicesProof('ef'.repeat(32), { issuer: S_ID, sender: M_ID, origin: DESK, devices: [on] }) })).toMatchObject({ status: 403 });
      expect(await ask([on], { protocol: { ...PROTOCOL, capabilities: ['notice'] } })).toMatchObject({ status: 409, body: { code: 'incompatible' } });
    });
  });

  describe('the hourly check', () => {
    const A = 'aaaaaaaa-0000-4000-8000-000000000001';
    const B = 'bbbbbbbb-0000-4000-8000-000000000002';
    const SECRET = 'cd'.repeat(32);
    const grants: Record<string, { machine: string; secret: string }> = { [A]: { machine: 'desktop.example.ts.net', secret: SECRET }, [B]: { machine: 'tower.example.ts.net', secret: SECRET } };
    let access: PageAccess;
    let answers: Record<string, Record<string, 'on' | 'off' | 'gone'> | Error>;
    let asked: Array<{ url: string; body: { devices: string[]; proof: string } }>;
    let ended: string[];
    let logged: string[];

    /** Signs a device in for the desktop's page, relayed through `environment` for its device `device`, or by hand without; answers its stored key. */
    const signIn = (via: { environment: string; device: string } | null): string => {
      const cookie = access.exchangeCode(access.pair('laptop.example.ts.net', via).code, undefined, { host: 'laptop.example.ts.net', login: 'alex@example.com', origin: LAPTOP_PAGE }, 'Android · Chrome', 'https://desktop.example.ts.net')!;

      return createHash('sha256').update(cookie).digest('hex');
    };
    const check = (everyMs?: number) =>
      new LinkDevices({
        access,
        grantFor: (sender) => (grants[sender] === undefined ? null : ({ ...grants[sender], sender } as never)),
        environment: () => S_ID,
        post: async (url, body) => {
          const environment = Object.keys(grants).find((one) => url.startsWith(`https://${grants[one]!.machine}/`))!;
          const answer = answers[environment]!;

          asked.push({ url, body: body as { devices: string[]; proof: string } });

          if (answer instanceof Error) {
            throw answer;
          }

          return { status: 200, body: { devices: Object.entries(answer).map(([id, state]) => ({ id, state })) } };
        },
        endSignIn: (signIn) => ended.push(signIn),
        log: (line) => logged.push(line),
        ...(everyMs === undefined ? {} : { everyMs }),
      });

    beforeEach(() => {
      access = new PageAccess(senderStore.access, () => manager.h.now);
      answers = {};
      asked = [];
      ended = [];
      logged = [];
    });

    it('asks nothing while no sign-in was relayed', async () => {
      signIn(null);
      await check().check();
      expect(asked).toEqual([]);
    });

    it("follows each environment's answer for its own relayed sign-ins only, and keeps them while it cannot be reached", async () => {
      const first = signIn({ environment: A, device: 'd1d1d1d1' });
      const second = signIn({ environment: A, device: 'd1d1d1d1' });
      const gone = signIn({ environment: A, device: 'd2d2d2d2' });
      const other = signIn({ environment: B, device: 'd1d1d1d1' });
      const byHand = signIn(null);
      answers = { [A]: { d1d1d1d1: 'off', d2d2d2d2: 'gone', ffffffff: 'off' }, [B]: new Error('connect ECONNREFUSED') };

      const one = check();

      await one.check();

      // One request per environment, to its machine, with the pairing's proof.
      expect(asked.map((one) => [one.url, [...one.body.devices].sort()])).toEqual([
        ['https://desktop.example.ts.net/v1/link/devices', ['d1d1d1d1', 'd2d2d2d2']],
        ['https://tower.example.ts.net/v1/link/devices', ['d1d1d1d1']],
      ]);
      expect(devicesProofHolds(SECRET, { issuer: S_ID, sender: A, origin: 'https://desktop.example.ts.net', devices: asked[0]!.body.devices }, asked[0]!.body.proof)).toBe(true);

      const state = (hash: string) => senderStore.access.pageSession(hash)?.enabled ?? 'gone';

      expect([state(first), state(second), state(gone), state(other), state(byHand)]).toEqual([false, false, 'gone', true, true]);
      expect(ended.sort()).toEqual([first, second, gone].sort());
      expect(logged).toEqual([expect.stringMatching(/^link: could not check the devices relayed through environment bbbbbbbb.*ECONNREFUSED/)]);

      // The next check logs the same failure no more, and turns the device on again.
      answers[A] = { d1d1d1d1: 'on' };
      await one.check();
      expect([state(first), state(second), state(other)]).toEqual([true, true, true]);
      expect(logged).toHaveLength(1);

      // A refusal, or a pairing this environment no longer holds, changes nothing either.
      answers[A] = new Error('refused');
      await one.check();
      delete grants[B];
      await one.check();
      expect([state(first), state(other)]).toEqual([true, true]);
      grants[B] = { machine: 'tower.example.ts.net', secret: SECRET };
    });

    it('checks at start and every hour until stopped', async () => {
      vi.useFakeTimers();

      try {
        signIn({ environment: A, device: 'd1d1d1d1' });
        answers = { [A]: { d1d1d1d1: 'on' } };

        const one = check();

        one.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(59 * 60_000);
        expect(asked).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(asked).toHaveLength(2);
        await one.stop();
        await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
        expect(asked).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('over real HTTP: the check reaches the relaying environment and follows its Devices list', async () => {
    // The desk relayed the laptop a code for its device; the laptop asks the desk about it.
    const one = await pairedAt();
    const deskDevice = (() => {
      manager.pageAccess.exchangeCode(manager.pageAccess.pair('desk.example.ts.net').code, undefined, AT, 'Android · Chrome');
      return manager.pageAccess.devices()[0]!;
    })();

    manager.h.store.link.savePeer({ self: M_ID, manager: S_ID, address: 'https://laptop.example.ts.net', token: 'aa'.repeat(32), secret: manager.access.grants()[0]!.secret, projects: [], pairedAt: 1 });
    expect(one.paired()).toHaveLength(1);

    const laptopAccess = new PageAccess(senderStore.access, () => manager.h.now);

    laptopAccess.exchangeCode(laptopAccess.pair('laptop.example.ts.net', { environment: M_ID, device: deskDevice.id }).code, undefined, { host: 'laptop.example.ts.net', login: 'alex@example.com', origin: LAPTOP_PAGE }, 'Android · Chrome', DESK);

    const relayed = senderStore.access.pageSessions()[0]!.hash;
    // The laptop gave the desk its grant: the laptop is the grant's issuer, the desk its sender, reached at the desk's machine name.
    const laptopGrant = { ...manager.access.grants()[0]!, sender: M_ID, machine: 'desk.example.ts.net' };
    const devices = new LinkDevices({ access: laptopAccess, grantFor: (sender) => (sender === M_ID ? laptopGrant : null), environment: () => S_ID, post: servePost(() => port), endSignIn: () => {}, log: () => {} });

    manager.pageAccess.enable(manager.pageAccess.find(deskDevice.id)!, false);
    await devices.check();
    expect(senderStore.access.pageSession(relayed)?.enabled).toBe(false);
    manager.pageAccess.enable(manager.pageAccess.find(deskDevice.id)!, true);
    await devices.check();
    expect(senderStore.access.pageSession(relayed)?.enabled).toBe(true);
    manager.pageAccess.revoke(deskDevice.id);
    await devices.check();
    expect(senderStore.access.pageSession(relayed)).toBeNull();
  });
});
