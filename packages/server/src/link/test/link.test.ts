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
import { LinkAccess, linkProof, tokenHash } from '../../access/linkAccess.js';
import { deviceId } from '../../access/pageAccess.js';
import type { PageOrigin } from '../../access/pageAccess.js';
import { LinkDevices } from '../linkDevices.js';
import type { WhoIs } from '../../access/linkCaller.js';
import { Rig, issue } from '../../flow/test/flowRig.js';
import { until } from '../../test/helpers.js';
import { linkRoutes } from '../linkRoutes.js';
import { fetchPost, LinkSender, machineNameIn } from '../linkSender.js';
import { listenHttp } from '../../routes/http.js';
import { handleRoute } from '../../routes/routeHandler.js';
import { PageAccess } from '../../access/pageAccess.js';
import { LINK_CHALLENGE, LINK_CODE, LINK_DEVICES, LINK_FORGET, LINK_FORGET_ENVIRONMENT, LINK_INSTALL_MS, LINK_PAIR, LINK_PAIR_AT, LINK_PAIR_CODE, LINK_PLUGIN_INSTALL, LINK_PLUGIN_MESSAGE, LINK_SESSION_LIST, LINK_SESSION_MESSAGE, LINK_SESSION_NEW, LINK_TAKE_MESSAGES, LINK_TAKE_WORK, LINKS } from '@volant/shared/routes/linkRoutes';
import type { LinkReleasePin, LinkSessionMessageInput, LinkSessionNewInput } from '@volant/shared/routes/linkRoutes';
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

/** The desk, which manages the project: a flow harness's store, its link routes over real HTTP, and the source's current assignment of issue #7. */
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
  /** The environments its pages were told paired by its code, in order. */
  readonly pairedTold: string[] = [];
  managed = ['acme'];
  autoPair = false;
  readonly pageAccess = new PageAccess(this.h.store.access, () => this.h.now);
  /** The plugin installs asked of it, and what it logged. */
  readonly installs: [string, LinkReleasePin][] = [];
  readonly logged: string[] = [];
  /** The messages its plugins were given; only week-log takes them. */
  readonly pluginMessages: unknown[][] = [];
  /** The session lists and messages its sessions were asked for, with the pairing's environment and machine for a message. */
  readonly lists: string[] = [];
  readonly messages: [string, string, Omit<LinkSessionMessageInput, 'token' | 'protocol'>][] = [];
  readonly news: [string, string, Omit<LinkSessionNewInput, 'token' | 'protocol'>][] = [];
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
      changed: () => {},
      paired: (environment) => this.pairedTold.push(environment),
      installPlugin: async (id, release) => {
        this.installs.push([id, release]);
        return { done: true, message: `${release.tag} is on.` };
      },
      pluginMessage: (id, machine, data) => {
        if (id !== 'week-log') return false;
        this.pluginMessages.push([id, machine, data]);
        return true;
      },
      sessionList: (project) => {
        this.lists.push(project);
        return project === 'acme' ? { sessions: [{ id: 's-50', harness: 'Codex', state: 'idle', title: 'Fix' }] } : { refused: `This environment does not run project ${project}.` };
      },
      sessionMessage: (peer, machine, input) => {
        this.messages.push([peer, machine, input]);
        return input.target === 's-50' ? { outcome: 'queued', session: 's-50', harness: 'Codex', title: 'Fix' } : { refused: `This environment has no session ${input.target}.` };
      },
      sessionNew: (peer, machine, input) => {
        this.news.push([peer, machine, input]);
        return input.project === 'acme' ? { outcome: 'made', session: 's-60', harness: 'Codex', title: 'Run the Linux build' } : { refused: `This environment does not run project ${input.project}.` };
      },
      machineName: (peer) => machineNameIn(this.h.store.link.pairs(this.id), peer),
      log: (line) => this.logged.push(line),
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

/** The laptop, which runs the project the desk manages, with `post` in place of the HTTP one. */
function sender(post: LinkPost = servePost(() => port)): LinkSender {
  return new LinkSender({ store: senderStore.link, environment: () => S_ID, projects: () => projects, post, now: () => manager.h.now, log: () => {}, changed: () => {} });
}

/** The laptop, paired with the desk by its address and a code from it. */
async function paired(post?: LinkPost): Promise<LinkSender> {
  const one = sender(post);

  expect(await one.pairAt('desk.example.ts.net', manager.access.code('desk.example.ts.net').code)).toBeNull();
  return one;
}

const laptopRow = () => senderStore.link.pair(S_ID, M_ID);
const deskRow = () => manager.h.store.link.pair(M_ID, S_ID);
const OTHER_MACHINE = `Paired with ${S_ID} on laptop.example.ts.net, not phone.example.ts.net. Forget and pair again.`;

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
  it('exchanges one code for one pairing both sides keep, each holding the token it presents and the hash of the one it takes', async () => {
    const code = manager.access.code('desk.example.ts.net').code;
    const one = sender();

    expect(await one.pairAt('Desk.Example.TS.net.', code)).toBeNull();

    const laptop = laptopRow()!;
    const desk = deskRow()!;

    // Each side is bound to the other's machine: the laptop to the host it dialed, normalized; the desk to the caller whois named.
    expect([laptop.machine, desk.machine, laptop.secret]).toEqual(['desk.example.ts.net', 'laptop.example.ts.net', desk.secret]);
    expect([tokenHash(laptop.token), tokenHash(desk.token)]).toEqual([desk.tokenHash, laptop.tokenHash]);
    expect(one.paired()).toEqual([{ environment: M_ID, machine: 'desk.example.ts.net', pairedAt: manager.h.now, usedAt: manager.h.now, takesMessages: false, takesWork: false }]);
    // The desk's pages are told once, so the page showing the code closes it; a used code tells them nothing more.
    expect(await one.pairAt('desk.example.ts.net', code)).toMatch(/wrong or has expired/);
    expect(manager.pairedTold).toEqual([S_ID]);
  });

  it('checks the expected environment before it uses the code, so a wrong one leaves the code usable', async () => {
    const code = manager.access.code('desk.example.ts.net').code;

    expect(await sender().pairAt('desk.example.ts.net', code, 'c3e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b')).toBe(`This is environment ${M_ID}, not c3e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b.`);
    expect([laptopRow(), deskRow(), manager.pairedTold]).toEqual([null, null, []]);
    expect(await sender().pairAt('desk.example.ts.net', code, M_ID)).toBeNull();
  });

  it('refuses an older build either way, naming the machine to update, and keeps nothing', async () => {
    const code = manager.access.code('desk.example.ts.net').code;
    // An older laptop sends no token of its own.
    const old = await servePost(() => port)(`${DESK}${LINK_PAIR.path}`, { code, environment: S_ID, protocol: { ...PROTOCOL, capabilities: PROTOCOL.capabilities.filter((one) => one !== 'pair-both') } });

    expect(old).toMatchObject({ status: 409, body: { code: 'incompatible', error: 'laptop.example.ts.net runs an older version of Volant Code. Update Volant Code on laptop.example.ts.net.' } });

    // An older desk answers without the capability.
    const olderDesk: LinkPost = async (url, body) => {
      const answer = await servePost(() => port)(url, body);

      return { ...answer, body: { ...(answer.body as object), protocol: { ...PROTOCOL, capabilities: ['notice', 'auto-pair'] } } };
    };

    expect(await sender(olderDesk).pairAt('desk.example.ts.net', code)).toBe('desk.example.ts.net runs an older version of Volant Code. Update Volant Code on desk.example.ts.net.');
    expect(laptopRow()).toBeNull();
  });

  it('is refused through anything but serve, and is not kept when another environment answers than the one expected', async () => {
    expect(await sender(servePost(() => port, { 'X-Forwarded-For': '100.64.0.9' })).pairAt('desk.example.ts.net', manager.access.code('desk.example.ts.net').code)).toMatch(/did not name the computer that called/);

    const forged: LinkPost = async (url, body) => {
      const answer = await servePost(() => port)(url, body);

      return { ...answer, body: { ...(answer.body as object), environment: '11111111-2222-4333-8444-555555555555' } };
    };

    expect(await sender(forged).pairAt('desk.example.ts.net', manager.access.code('desk.example.ts.net').code, M_ID)).toBe(`desk.example.ts.net is environment 11111111-2222-4333-8444-555555555555, not ${M_ID}.`);
    expect(laptopRow()).toBeNull();
  });
});

describe('notices', () => {
  it('waits while not paired, then is applied once paired: the never-started work item goes and the ticket names the sender', async () => {
    const one = sender();
    const requestId = one.enqueue(NOTICE);

    await one.send();
    expect([senderStore.link.notice(requestId)?.answer, manager.calls]).toEqual([null, []]);
    expect(one.reports()).toEqual([{ manager: M_ID, machine: 'desk', project: 'acme', paired: false, waiting: 1, waitingSince: manager.h.now, lastError: null }]);

    expect(await one.pairAt('desk.example.ts.net', manager.access.code('desk.example.ts.net').code)).toBeNull();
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
    expect(one.reports()).toEqual([expect.objectContaining({ paired: true, waiting: 1, waitingSince: manager.h.now, lastError: expect.stringContaining('GitHub did not answer') })]);

    manager.readFails = null;
    await one.send();
    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'applied' });
  });

  it('dials the pairing machine whatever address settings give, and sends no token when the proof fails', async () => {
    const sent: string[] = [];
    const post = servePost(() => port);
    const one = await paired(async (url, body) => {
      sent.push(url);
      return post(url, body);
    });

    projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: 'https://relay.example.ts.net' } } };

    const requestId = one.enqueue(NOTICE);

    senderStore.link.savePair({ ...laptopRow()!, secret: 'ef'.repeat(32) });
    await one.send();
    expect(manager.calls.at(-1)).toBe('/v1/link/challenge');
    expect(senderStore.link.notice(requestId)?.lastError).toBe(`desk.example.ts.net did not prove that it is environment ${M_ID}, so the token was not sent. Forget the pairing and pair again.`);
    expect(sent.every((url) => url.startsWith(DESK))).toBe(true);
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

  /** Pairs and answers the token the desk takes from the laptop. */
  const token = async (): Promise<string> => {
    await paired();
    return laptopRow()!.token;
  };

  it('refuses a project the desk does not manage, a source it does not have and an unknown token, and takes a project it manages', async () => {
    const given = await token();

    manager.managed = [];
    expect((await post({ token: given })).status).toBe(409);
    manager.managed = ['acme'];
    expect((await post({ token: given, source: 'zoho' })).status).toBe(409);
    expect(await post({ token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(manager.reads).toBe(0);
    expect(await post({ token: given })).toMatchObject({ status: 200, body: { answer: 'applied' } });
  });

  it("refuses the token from another machine with 403, not as revoked, and another request's details under a used request ID", async () => {
    const given = await token();
    const phone = await servePost(() => port, { 'X-Forwarded-For': '100.64.0.3' })(`${DESK}/v1/link/notice`, { token: given, requestId: 'r1', ...NOTICE, protocol: PROTOCOL });

    expect(phone).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
    expect(await post({ token: given })).toMatchObject({ status: 200, body: { answer: 'applied' } });
    expect((await post({ token: given, key: 'issue:assignment-9' })).status).toBe(409);
  });

  it('applies two copies of one request sent at once a single time', async () => {
    const given = await token();
    const answers = await Promise.all([post({ token: given }), post({ token: given })]);

    expect(answers.map((one) => one.body)).toEqual([{ answer: 'applied' }, { answer: 'applied' }]);
    expect(manager.reads).toBe(1);
  });

  it('answers no challenge for an environment it holds no pairing with, and 403 from another machine', async () => {
    await token();

    const challenge = (headers: Record<string, string>, environment: string) => servePost(() => port, headers)(`${DESK}/v1/link/challenge`, { environment, manager: M_ID, nonce: 'ab'.repeat(32), protocol: PROTOCOL });

    expect((await challenge({}, S_ID)).status).toBe(200);
    expect(await challenge({}, '99999999-2222-4333-8444-555555555555')).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(await challenge({ 'X-Forwarded-For': '100.64.0.3' }, S_ID)).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
    // The answer holds a proof, never the token or the secret.
    expect(JSON.stringify((await challenge({}, S_ID)).body)).not.toContain(laptopRow()!.secret);
  });
});

describe('dropping a pairing the other side no longer holds', () => {
  it('drops it when the challenge at its machine answers revoked, and the bell shows it not paired', async () => {
    const one = await paired();
    const requestId = one.enqueue(NOTICE);

    // Forget on the desk while the laptop was offline: the desk's row went, the laptop's stayed.
    manager.h.store.link.dropPair(M_ID, S_ID);
    await one.send();
    expect([laptopRow(), senderStore.link.notice(requestId)?.answer]).toEqual([null, null]);
    expect(one.reports()).toEqual([expect.objectContaining({ paired: false, waiting: 1 })]);
  });

  it('drops it on a revoked token sent after the proof held, and never on a refusal from another machine', async () => {
    const post = servePost(() => port);
    let answer: LinkResponse | null = null;
    const one = await paired(async (url, body) => (answer !== null && url.endsWith('/v1/link/notice') ? answer : post(url, body)));

    one.enqueue(NOTICE);
    answer = { status: 403, body: { error: OTHER_MACHINE } };
    await one.send();
    expect(laptopRow()).not.toBeNull();
    answer = { status: 401, body: { error: 'no', code: 'link-revoked' } };
    await one.send();
    expect(laptopRow()).toBeNull();
  });

  it('keeps a newer pairing when a late answer revokes the token before it', async () => {
    await paired();

    const old = laptopRow()!;

    senderStore.link.savePair({ ...old, token: 'cd'.repeat(32) });
    expect(senderStore.link.dropPair(S_ID, M_ID, old.token)).toBe(false);
    expect(laptopRow()?.token).toBe('cd'.repeat(32));
  });
});

describe('forget', () => {
  it('ends the pairing on both sides', async () => {
    const one = await paired();

    expect(await one.forget(M_ID)).toBeNull();
    expect([laptopRow(), deskRow()]).toEqual([null, null]);
    expect(manager.calls.slice(-2)).toEqual(['/v1/link/challenge', '/v1/link/forget']);
    expect(await one.forget(M_ID)).toMatch(/has no pairing/);
  });

  it("ends this side's pairing when the other side cannot be reached", async () => {
    let offline = false;
    const post = servePost(() => port);
    const one = await paired(async (url, body) => {
      if (offline) throw new Error('connect ECONNREFUSED');
      return post(url, body);
    });

    offline = true;
    expect(await one.forget(M_ID)).toBeNull();
    expect([laptopRow(), deskRow()?.peer]).toEqual([null, S_ID]);
  });

  it('drops a row only by its token from its own machine', async () => {
    await paired();

    const token = laptopRow()!.token;

    expect(await servePost(() => port, { 'X-Forwarded-For': '100.64.0.3' })(`${DESK}${LINK_FORGET.path}`, { token, protocol: PROTOCOL })).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
    expect(await servePost(() => port)(`${DESK}${LINK_FORGET.path}`, { token: 'ab'.repeat(32), protocol: PROTOCOL })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(deskRow()).not.toBeNull();
    expect(await servePost(() => port)(`${DESK}${LINK_FORGET.path}`, { token, protocol: PROTOCOL })).toEqual({ status: 200, body: { forgotten: true } });
    expect(deskRow()).toBeNull();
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
      routes: [handleRoute(LINKS, async () => ({ status: 200, body: { paired: [] } }))],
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
      expect(await call('/v1/link/forget', { Host: `127.0.0.1:${http.port}` })).toBe(204);
      expect(asked).toEqual(['POST /v1/link/notice', 'POST /v1/link/forget']);
      expect(await call(`${LINKS.path}?pageKey=k`, { Host: `127.0.0.1:${http.port}`, Cookie: 'vc_link=1', Origin: `http://127.0.0.1:${http.port}` })).toBe(401);
    } finally {
      await http.close();
    }
  });
});

describe('the link commands', () => {
  const answer = async (handlers: RouteHandler[], route: { path: string }, input: unknown) => handlers.find((one) => one.route.path === route.path)!.answer(input, { key: 'k', remote: false });
  const commands = (remote: () => RemoteAccess, unserved = async (): Promise<string | null> => null) => linkCommands({ access: manager.access, sender: sender(), remote, unserved, signInOf: () => null, relayedThrough: () => null });

  it('give a link code for the first remote host, or say why not', async () => {
    let remote: RemoteAccess = { hosts: [], logins: [] };
    let unserved: string | null = null;
    const handlers = commands(() => remote, async () => unserved);

    expect(await answer(handlers, LINK_CODE, {})).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^Pairing an environment needs remote access/) } });
    remote = { hosts: ['desk.example.ts.net'], logins: ['alex@example.com'] };
    // A host configured by hand is not checked; this computer's tailnet name is.
    unserved = 'Run tailscale serve --bg 47616';
    expect(await answer(handlers, LINK_CODE, {})).toMatchObject({ status: 200 });
    remote = { ...remote, machine: { host: 'desk.example.ts.net', addresses: [] } };
    expect(await answer(handlers, LINK_CODE, {})).toEqual({ status: 409, body: { error: unserved } });
    unserved = null;
    expect(await answer(handlers, LINK_CODE, {})).toEqual({ status: 200, body: { code: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/), host: 'desk.example.ts.net', expiresAt: expect.any(Number) } });
  });

  it('pair by address with the expected environment, list and forget', async () => {
    const handlers = commands(() => ({ hosts: ['desk.example.ts.net'], logins: ['alex@example.com'] }));
    const code = ((await answer(handlers, LINK_CODE, {})) as { body: { code: string } }).body.code;

    expect(await answer(handlers, LINK_PAIR_AT, { address: DESK, code, manager: 'aaaaaaaa-0000-4000-8000-000000000001' })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^This is environment 6f0d/) } });
    expect(await answer(handlers, LINK_PAIR_AT, { address: DESK, code, manager: M_ID })).toEqual({ status: 200, body: { paired: [{ environment: M_ID, machine: 'desk.example.ts.net', pairedAt: manager.h.now, usedAt: manager.h.now, takesMessages: false, takesWork: false }] } });
    expect(await answer(handlers, LINK_TAKE_MESSAGES, { environment: M_ID, on: true })).toEqual({ status: 200, body: { paired: [expect.objectContaining({ environment: M_ID, takesMessages: true })] } });
    expect(await answer(handlers, LINK_TAKE_WORK, { environment: M_ID, on: true })).toEqual({ status: 200, body: { paired: [expect.objectContaining({ environment: M_ID, takesMessages: true, takesWork: true })] } });
    expect(await answer(handlers, LINK_TAKE_MESSAGES, { environment: 'aaaaaaaa-0000-4000-8000-000000000001', on: true })).toEqual({ status: 409, body: { error: 'This environment has no pairing with environment aaaaaaaa-0000-4000-8000-000000000001.' } });
    expect(await answer(handlers, LINKS, {})).toMatchObject({ body: { paired: [expect.objectContaining({ environment: M_ID })] } });
    expect(await answer(handlers, LINK_FORGET_ENVIRONMENT, { environment: M_ID })).toEqual({ status: 200, body: { paired: [] } });
    expect(await answer(handlers, LINK_FORGET_ENVIRONMENT, { environment: M_ID })).toMatchObject({ status: 409 });
  });
});

describe('the bell', () => {
  it('names the machine of a managing environment this one is not paired with, and says notices waited ten minutes, with why', () => {
    const now = 1_000_000_000;
    const report = { manager: M_ID, machine: 'desk', project: 'acme', paired: true, waiting: 2, waitingSince: now - 10 * 60_000, lastError: 'desk.example.ts.net could not be reached' };

    expect(linkNotices({ link: [{ ...report, paired: false, waiting: 0, waitingSince: null, lastError: null }] }, now)).toEqual([
      { id: `link:unpaired:${M_ID}`, class: 'action', text: 'Not paired with desk: work started on this environment will not be reported to that environment.', title: `Environment ${M_ID}.`, dismiss: null, action: { kind: 'settings', label: 'Pair…', page: 'project:acme' } },
    ]);
    expect(linkNotices({ link: [{ ...report, machine: null, paired: false }] }, now)[0]?.text).toBe(`Not paired with environment ${M_ID}: work started on this environment will not be reported to that environment.`);
    expect(linkNotices({ link: [report] }, now)).toEqual([expect.objectContaining({ id: `link:waiting:${M_ID}`, class: 'transient', text: 'desk has not answered 2 notices for 10 minutes. The notices are about work started on this environment. desk.example.ts.net could not be reached' })]);
    expect(linkNotices({ link: [{ ...report, waitingSince: now - 10 * 60_000 + 1 }] }, now)).toEqual([]);
    expect(linkNotices({ link: [{ ...report, waiting: 0, waitingSince: null, lastError: null }] }, now)).toEqual([]);
  });

  it('reports each managing environment once, from the first of its projects', () => {
    projects = { acme: { name: 'ACME', managedBy: { id: M_ID, address: DESK } }, beta: { name: 'Beta', managedBy: { id: M_ID, address: DESK } }, own: { name: 'Own', managedBy: { id: S_ID, address: null } } };
    expect(sender().reports()).toEqual([expect.objectContaining({ manager: M_ID, machine: 'desk', project: 'acme', paired: false })]);
  });
});

describe('review fixes', () => {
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

    const token = laptopRow()!.token;
    const send = (body: object) => servePost(() => port)(`${DESK}/v1/link/notice`, { token, requestId: 'r2', ...NOTICE, protocol: PROTOCOL, ...body });
    const [first, other] = await Promise.all([send({}), send({ key: 'issue:assignment-9' })]);

    expect([first.status, other.status]).toEqual([200, 409]);
  });

  it('answers a notice for a closed ticket as stale', async () => {
    const one = await paired();
    const requestId = one.enqueue(NOTICE);

    manager.closed = true;
    await one.send();
    expect(JSON.parse(senderStore.link.notice(requestId)!.answer!)).toEqual({ answer: 'stale' });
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

  it('holds no pairing of the environment a store was copied from', async () => {
    await paired();

    const copy = new LinkAccess(manager.h.store.link, () => '99999999-2222-4333-8444-555555555555', () => manager.h.now);

    expect([copy.pairing(S_ID), copy.holding(laptopRow()!.token, { host: 'desk.example.ts.net', machine: LAPTOP.machine, login: 'alex@example.com' })]).toEqual([null, null]);
  });
});

describe('auto pairing', () => {
  // A device on the desk's tailnet name, which a relayed code signs in for the laptop's page.
  const AT: PageOrigin = { host: 'desk.example.ts.net', login: 'alex@example.com', origin: DESK };
  const LAPTOP_PAGE = 'https://laptop.example.ts.net';

  it('asks for a pairing code only after the proof holds, and the code signs the device in with the environment and device it came through', async () => {
    const one = await paired();

    // With Auto pairing off the environment refuses, with a code the page reads.
    expect(await one.pairCode(M_ID, 'abcd1234')).toEqual({ error: '"Auto pairing" is off on desk. Pair with a code, or turn on "Auto pairing" in Settings › Devices on desk.', refusal: 'auto-pair-off' });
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

    senderStore.link.savePair({ ...laptopRow()!, secret: 'ef'.repeat(32) });
    expect(await one.pairCode(M_ID, 'abcd1234')).toEqual({ error: expect.stringMatching(/did not prove that it is environment 6f0d/) });
    expect(manager.calls.slice(calls)).toEqual(['/v1/link/challenge']);
    expect(await one.pairCode('11111111-2222-4333-8444-555555555555', 'abcd1234')).toEqual({ error: expect.stringMatching(/has no pairing/) });
  });

  it('refuses a pairing code with no pairing, from another machine, for another environment, or to a caller without auto-pair', async () => {
    await paired();
    manager.autoPair = true;

    const token = laptopRow()!.token;
    const ask = (body: Record<string, unknown>, from?: string) => servePost(() => port, from === undefined ? {} : { 'X-Forwarded-For': from })(`${DESK}${LINK_PAIR_CODE.path}`, { token, manager: M_ID, device: 'abcd1234', protocol: PROTOCOL, ...body });

    expect(await ask({ token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(await ask({}, '100.64.0.3')).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
    expect(await ask({ manager: S_ID })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^This is environment 6f0d/) } });
    expect(await ask({ protocol: { ...PROTOCOL, capabilities: ['notice'] } })).toMatchObject({ status: 409, body: { code: 'incompatible', error: expect.stringMatching(/Update Volant Code on laptop\.example\.ts\.net/) } });
    expect(await ask({ device: 'not-an-id' })).toMatchObject({ status: 400 });
    expect(manager.pageAccess.devices()).toEqual([]);
  });

  it("answers the page's request with a code for the page key's own sign-in, never a device the page names, and relays one hop only", async () => {
    const one = await paired();
    const signIns = new Map([
      ['k', 'ab'.repeat(32)],
      ['relayed', 'cd'.repeat(32)],
    ]);
    const handlers = linkCommands({ access: manager.access, sender: one, remote: () => ({ hosts: [], logins: [] }), signInOf: (key) => signIns.get(key) ?? null, relayedThrough: (signIn) => (signIn === 'cd'.repeat(32) ? 'tower' : null) });
    const ask = (key: string) => handlers.find((handler) => handler.route.path === PAGE_PAIR_CODE.path)!.answer({ environment: M_ID, device: 'ffffffff' }, { key, remote: true });

    expect(await ask('k')).toEqual({ status: 409, body: { error: expect.stringMatching(/^"Auto pairing" is off on desk/), code: 'auto-pair-off' } });
    manager.autoPair = true;
    expect(await ask('k')).toEqual({ status: 200, body: { code: expect.any(String) } });
    expect(await ask('none')).toMatchObject({ status: 409 });

    // A page whose own sign-in here came through a relay asks nothing of the desk.
    const calls = manager.calls.length;

    expect(await ask('relayed')).toEqual({ status: 409, body: { error: "This page signed in to this environment through tower. Open Volant Code on tower's page, or pair this device with this environment with a code." } });
    expect(manager.calls.length).toBe(calls);

    const code = ((await ask('k')) as { body: { code: string } }).body.code;

    manager.pageAccess.exchangeCode(code, undefined, AT, 'Android · Chrome', LAPTOP_PAGE);
    expect(manager.pageAccess.devices()).toEqual([expect.objectContaining({ via: { environment: S_ID, device: deviceId('ab'.repeat(32)) } })]);
  });

  describe('the device check route', () => {
    let on: string;
    let off: string;
    let token: string;

    beforeEach(async () => {
      await paired();
      token = laptopRow()!.token;

      const signIn = () => manager.pageAccess.exchangeCode(manager.pageAccess.pair('desk.example.ts.net').code, undefined, AT, 'Android · Chrome')!;

      signIn();
      on = manager.pageAccess.devices()[0]!.id;
      signIn();
      off = manager.pageAccess.devices().find((one) => one.id !== on)!.id;
      manager.pageAccess.enable(manager.pageAccess.find(off)!, false);
    });

    const ask = (devices: string[], body: Record<string, unknown> = {}, from?: string) => servePost(() => port, from === undefined ? {} : { 'X-Forwarded-For': from })(`${DESK}${LINK_DEVICES.path}`, { token, devices, protocol: PROTOCOL, ...body });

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

    it("is refused with an unknown token, from a machine other than the pairing's, and from an incompatible build", async () => {
      expect(await ask([on], { token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
      expect(await ask([on], {}, '100.64.0.3')).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
      expect(await ask([on], { protocol: { version: 1, oldest: 1, capabilities: [] } })).toMatchObject({ status: 409, body: { code: 'incompatible' } });
    });
  });

  describe('the hourly check', () => {
    const A = 'aaaaaaaa-0000-4000-8000-000000000001';
    const B = 'bbbbbbbb-0000-4000-8000-000000000002';
    let access: PageAccess;
    let answers: Record<string, Record<string, 'on' | 'off' | 'gone'> | { error: string }>;
    let asked: Array<{ environment: string; ids: string[] }>;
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
        ask: async (environment, ids) => {
          asked.push({ environment, ids });

          const answer = answers[environment] ?? { error: 'This environment holds no pairing with it.' };

          return 'error' in answer ? (answer as { error: string }) : { devices: Object.entries(answer).map(([id, state]) => ({ id, state })) };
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

    it("follows each environment's answer for its own relayed sign-ins only, and keeps them while it cannot be reached or is no longer paired", async () => {
      const first = signIn({ environment: A, device: 'd1d1d1d1' });
      const second = signIn({ environment: A, device: 'd1d1d1d1' });
      const gone = signIn({ environment: A, device: 'd2d2d2d2' });
      const other = signIn({ environment: B, device: 'd1d1d1d1' });
      const byHand = signIn(null);
      answers = { [A]: { d1d1d1d1: 'off', d2d2d2d2: 'gone', ffffffff: 'off' }, [B]: { error: 'tower.example.ts.net could not be reached: connect ECONNREFUSED' } };

      const one = check();

      await one.check();
      expect(asked.map((one) => [one.environment, [...one.ids].sort()]).sort()).toEqual([
        [A, ['d1d1d1d1', 'd2d2d2d2']],
        [B, ['d1d1d1d1']],
      ]);

      const state = (hash: string) => senderStore.access.pageSession(hash)?.enabled ?? 'gone';

      expect([state(first), state(second), state(gone), state(other), state(byHand)]).toEqual([false, false, 'gone', true, true]);
      expect(ended.sort()).toEqual([first, second, gone].sort());
      expect(logged).toEqual([expect.stringMatching(/^link: could not check the devices relayed through environment bbbbbbbb.*ECONNREFUSED/)]);

      // The next check logs the same failure no more, and turns the device on again.
      answers[A] = { d1d1d1d1: 'on' };
      await one.check();
      expect([state(first), state(second), state(other)]).toEqual([true, true, true]);
      expect(logged).toHaveLength(1);

      // A pairing this environment no longer holds changes nothing either, and is logged once.
      delete answers[A];
      await one.check();
      await one.check();
      expect([state(first), state(other)]).toEqual([true, true]);
      expect(logged).toEqual([expect.anything(), expect.stringMatching(/^link: could not check the devices relayed through environment aaaaaaaa.*holds no pairing/)]);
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

  it("over real HTTP: the check proves the pairing, presents its token, and follows the relaying environment's Devices list", async () => {
    // The desk relayed the laptop a code for its device; the laptop asks the desk about it.
    const one = await paired();
    const deskDevice = (() => {
      manager.pageAccess.exchangeCode(manager.pageAccess.pair('desk.example.ts.net').code, undefined, AT, 'Android · Chrome');
      return manager.pageAccess.devices()[0]!;
    })();
    const laptopAccess = new PageAccess(senderStore.access, () => manager.h.now);

    laptopAccess.exchangeCode(laptopAccess.pair('laptop.example.ts.net', { environment: M_ID, device: deskDevice.id }).code, undefined, { host: 'laptop.example.ts.net', login: 'alex@example.com', origin: LAPTOP_PAGE }, 'Android · Chrome', DESK);

    const relayed = senderStore.access.pageSessions()[0]!.hash;
    const devices = new LinkDevices({ access: laptopAccess, ask: (environment, ids) => one.devices(environment, ids), endSignIn: () => {}, log: () => {} });

    manager.pageAccess.enable(manager.pageAccess.find(deskDevice.id)!, false);
    await devices.check();
    expect(senderStore.access.pageSession(relayed)?.enabled).toBe(false);
    expect(manager.calls.slice(-2)).toEqual(['/v1/link/challenge', '/v1/link/devices']);
    manager.pageAccess.enable(manager.pageAccess.find(deskDevice.id)!, true);
    await devices.check();
    expect(senderStore.access.pageSession(relayed)?.enabled).toBe(true);
    manager.pageAccess.revoke(deskDevice.id);
    await devices.check();
    expect(senderStore.access.pageSession(relayed)).toBeNull();
  });
});

describe('plugin installs', () => {
  const PIN: LinkReleasePin = { repository: 'https://github.com/octo/volant-week-log', repoId: 812345678, tag: 'v1.1.0', commit: 'a'.repeat(40), sha256: 'b'.repeat(64) };

  it("proves the pairing, presents its token with the release's deadline, and answers with what the other side's own install did", async () => {
    const deadlines: (number | undefined)[] = [];
    const post = servePost(() => port);
    const one = await paired(async (url, body, timeoutMs) => {
      deadlines.push(timeoutMs);
      return post(url, body);
    });

    expect(await one.installPlugin(M_ID, 'week-log', PIN)).toEqual({ done: true, message: 'v1.1.0 is on.' });
    expect(manager.calls.slice(-2)).toEqual(['/v1/link/challenge', LINK_PLUGIN_INSTALL.path]);
    expect(deadlines.at(-1)).toBe(LINK_INSTALL_MS);
    expect(manager.installs).toEqual([['week-log', PIN]]);
    expect(manager.logged).toEqual(['link: laptop.example.ts.net asked to install week-log v1.1.0 on this environment: v1.1.0 is on.']);
  });

  it('is refused without the pairing and from another machine, installing nothing', async () => {
    expect(await sender().installPlugin(M_ID, 'week-log', PIN)).toEqual({ done: false, message: `This environment has no pairing with environment ${M_ID}.` });

    await paired();
    const token = laptopRow()!.token;
    const phone = await servePost(() => port, { 'X-Forwarded-For': '100.64.0.3' })(`${DESK}${LINK_PLUGIN_INSTALL.path}`, { token, id: 'week-log', release: PIN, protocol: PROTOCOL });

    expect(phone).toMatchObject({ status: 403, body: { error: OTHER_MACHINE } });

    expect(manager.installs).toEqual([]);
  });
});

describe("plugins' messages", () => {
  it('reach the same plugin on the paired environment once the pairing is proven, and say when it is not on there', async () => {
    const one = await paired();

    expect(await one.pluginMessage(M_ID, 'week-log', { commit: 'c1' })).toBeNull();
    expect(manager.calls.slice(-2)).toEqual(['/v1/link/challenge', LINK_PLUGIN_MESSAGE.path]);
    expect(manager.pluginMessages).toEqual([['week-log', 'laptop', { commit: 'c1' }]]);
    expect(await one.pluginMessage(M_ID, 'notes', 1)).toBe('The plugin notes is off on desk, or cannot receive messages.');
  });

  it('name an older build and an unreachable machine, and are refused without the pairing and from another machine', async () => {
    expect(await sender().pluginMessage(M_ID, 'week-log', 1)).toBe(`This environment has no pairing with environment ${M_ID}.`);

    await paired();
    const token = laptopRow()!.token;
    const phone = await servePost(() => port, { 'X-Forwarded-For': '100.64.0.3' })(`${DESK}${LINK_PLUGIN_MESSAGE.path}`, { token, id: 'week-log', data: 1, protocol: PROTOCOL });

    expect(phone).toMatchObject({ status: 403, body: { error: OTHER_MACHINE } });
    expect(await sender(async () => Promise.reject(new Error('offline'))).pluginMessage(M_ID, 'week-log', 1)).toBe('Could not reach desk.example.ts.net: offline');

    // A desk of a build before plugin-message proves the pairing with that build's protocol.
    const old = { ...PROTOCOL, capabilities: PROTOCOL.capabilities.filter((one) => one !== 'plugin-message') };
    const { secret } = laptopRow()!;
    const older = sender(async (url, body) => {
      const { nonce } = body as { nonce: string };

      return { status: 200, body: { protocol: old, proof: linkProof(secret, { manager: M_ID, sender: S_ID, origin: new URL(url).origin, nonce, protocol: old }) } };
    });

    expect(await older.pluginMessage(M_ID, 'week-log', 1)).toBe("desk cannot receive messages from plugins. Update Volant Code on desk.");
    expect(manager.pluginMessages).toEqual([]);
  });
});

describe('session lists and messages from a paired environment', () => {
  let token: string;

  beforeEach(async () => {
    await paired();
    token = laptopRow()!.token;
  });

  const MESSAGE = { project: 'acme', from: { session: 's1', harness: 'Claude', title: 'Port the importer' }, target: 's-50', text: 'Run the Linux tests.' };
  const post = (path: string, body: Record<string, unknown>, from?: string) => servePost(() => port, from === undefined ? {} : { 'X-Forwarded-For': from })(`${DESK}${path}`, { token, protocol: PROTOCOL, ...body });
  const OFF = 'Sessions on laptop may not message sessions on desk. Turn it on for laptop in Settings › Devices on desk.';

  it("are refused until this environment's operator lets that pairing's sessions message sessions here, and asked of nothing meanwhile", async () => {
    expect(await post(LINK_SESSION_LIST.path, { project: 'acme' })).toEqual({ status: 403, body: { error: OFF } });
    expect(await post(LINK_SESSION_MESSAGE.path, MESSAGE)).toEqual({ status: 403, body: { error: OFF } });
    expect([manager.lists, manager.messages]).toEqual([[], []]);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);

    expect(await post(LINK_SESSION_LIST.path, { project: 'acme' })).toEqual({ status: 200, body: { sessions: [{ id: 's-50', harness: 'Codex', state: 'idle', title: 'Fix' }] } });
    expect(await post(LINK_SESSION_LIST.path, { project: 'globex' })).toEqual({ status: 409, body: { error: 'This environment does not run project globex.' } });
    // The sender is the pairing's environment and machine, never the message's.
    expect(await post(LINK_SESSION_MESSAGE.path, MESSAGE)).toEqual({ status: 200, body: { outcome: 'queued', session: 's-50', harness: 'Codex', title: 'Fix' } });
    expect(manager.messages).toEqual([[S_ID, 'laptop', MESSAGE]]);
    expect(await post(LINK_SESSION_MESSAGE.path, { ...MESSAGE, target: 's-99' })).toEqual({ status: 409, body: { error: 'This environment has no session s-99.' } });

    // Turned off again, the pairing's next list and message are refused.
    manager.h.store.link.setTakesMessages(M_ID, S_ID, false);
    expect(await post(LINK_SESSION_MESSAGE.path, MESSAGE)).toEqual({ status: 403, body: { error: OFF } });
  });

  it('are refused with an unknown token, from another machine, from a build without session-message, and with a message over the limit', async () => {
    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);

    for (const path of [LINK_SESSION_LIST.path, LINK_SESSION_MESSAGE.path]) {
      expect(await post(path, { ...MESSAGE, token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
      expect(await post(path, MESSAGE, '100.64.0.3')).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
      expect(await post(path, { ...MESSAGE, protocol: { ...PROTOCOL, capabilities: PROTOCOL.capabilities.filter((one) => one !== 'session-message') } })).toEqual({
        status: 409,
        body: { code: 'incompatible', error: 'laptop does not message sessions on other environments. Update Volant Code on laptop.' },
      });
    }

    expect(await post(LINK_SESSION_MESSAGE.path, { ...MESSAGE, text: 'x'.repeat(10_001) })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    expect([manager.lists, manager.messages]).toEqual([[], []]);
  });

  it('start off for a new pairing, which replaces the old one, and go with Forget', async () => {
    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    await paired();
    expect(deskRow()!.takesMessages).toBe(false);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    expect(await sender().forget(M_ID)).toBeNull();
    expect(deskRow()).toBeNull();
  });
});
describe('work items a paired environment\'s session makes here', () => {
  let token: string;

  beforeEach(async () => {
    await paired();
    token = laptopRow()!.token;
  });

  const NEW = { project: 'acme', from: { session: 's1', harness: 'Claude', title: 'Port the importer' }, harness: 'codex', text: 'Run the Linux build.' };
  const post = (body: Record<string, unknown>, from?: string) => servePost(() => port, from === undefined ? {} : { 'X-Forwarded-For': from })(`${DESK}${LINK_SESSION_NEW.path}`, { token, protocol: PROTOCOL, ...body });
  const OFF = 'Sessions on laptop may not start work items on desk. Turn it on for laptop in Settings › Devices on desk.';

  it("is refused until this environment's operator lets that pairing's sessions start work items here, which the message switch does not do", async () => {
    expect(await post(NEW)).toEqual({ status: 403, body: { error: OFF } });
    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    expect(await post(NEW)).toEqual({ status: 403, body: { error: OFF } });
    expect(manager.news).toEqual([]);

    manager.h.store.link.setTakesWork(M_ID, S_ID, true);
    manager.h.store.link.setTakesMessages(M_ID, S_ID, false);

    // The maker is the pairing's environment and machine, never the request's.
    expect(await post({ ...NEW, title: 'Linux build', folder: 'D:/git/app' })).toEqual({ status: 200, body: { outcome: 'made', session: 's-60', harness: 'Codex', title: 'Run the Linux build' } });
    expect(manager.news).toEqual([[S_ID, 'laptop', { ...NEW, title: 'Linux build', folder: 'D:/git/app' }]]);
    expect(await post({ ...NEW, project: 'globex' })).toEqual({ status: 409, body: { error: 'This environment does not run project globex.' } });
    expect(manager.logged.slice(-2)).toEqual(["link: laptop.example.ts.net's session s1 asked for a work item on this environment: made", "link: laptop.example.ts.net's session s1 asked for a work item on this environment: refused, This environment does not run project globex."]);
  });

  it('is refused with an unknown token, from another machine, from a build without session-new, and with a message over the limit', async () => {
    manager.h.store.link.setTakesWork(M_ID, S_ID, true);

    expect(await post({ ...NEW, token: 'ab'.repeat(32) })).toMatchObject({ status: 401, body: { code: 'link-revoked' } });
    expect(await post(NEW, '100.64.0.3')).toEqual({ status: 403, body: { error: OTHER_MACHINE } });
    expect(await post({ ...NEW, protocol: { ...PROTOCOL, capabilities: PROTOCOL.capabilities.filter((one) => one !== 'session-new') } })).toEqual({
      status: 409,
      body: { code: 'incompatible', error: 'laptop does not start work items on other environments. Update Volant Code on laptop.' },
    });
    expect(await post({ ...NEW, text: 'x'.repeat(10_001) })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    expect(await post({ ...NEW, harness: undefined })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    expect(manager.news).toEqual([]);
  });

  it('starts off for a new pairing, which replaces the old one', async () => {
    manager.h.store.link.setTakesWork(M_ID, S_ID, true);
    await paired();
    expect(deskRow()!.takesWork).toBe(false);
  });
});

describe('listing and messaging sessions on a paired environment, from the sending side', () => {
  const MESSAGE = { project: 'acme', from: { session: 's1', harness: 'Claude', title: 'Port the importer' }, target: 's-50', text: 'Run the Linux tests.' };
  const later = () => manager.h.now + 9_000;

  /** Posts through serve, recording each path and its deadline, with `on(path)` answering or failing a path in place of the desk. */
  function recording(on: (path: string, body: Record<string, unknown>) => Promise<LinkResponse> | null = () => null) {
    const sent: [string, number | undefined][] = [];
    const post: LinkPost = (url, body, timeoutMs) => {
      const path = new URL(url).pathname;

      sent.push([path, timeoutMs]);
      return on(path, body as Record<string, unknown>) ?? servePost(() => port)(url, body);
    };

    return { post, sent };
  }

  it('names a paired environment by its ID, its machine or its short name, and refuses a name no pairing has', async () => {
    const one = await paired();

    for (const name of [M_ID, 'desk.example.ts.net', 'desk']) expect(one.named(name)).toEqual({ environment: M_ID, machine: 'desk' });
    expect(one.named('den')).toEqual({ error: 'This environment is not paired with den. Pair the environments in Settings › Devices.' });
  });

  it('refuses a short name two pairings share, naming both machines', async () => {
    const one = await paired();
    const row = laptopRow()!;

    senderStore.link.savePair({ ...row, peer: 'c3e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', machine: 'desk.other.ts.net', tokenHash: 'cd'.repeat(32) });
    expect(one.named('desk')).toEqual({ error: 'desk names more than one paired environment: desk.example.ts.net and desk.other.ts.net. Use the full machine name.' });
    // While the short name is shared, each is shown by its full name, which `named` takes back.
    expect(one.named('desk.other.ts.net')).toEqual({ environment: 'c3e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', machine: 'desk.other.ts.net' });
    expect(one.named(M_ID)).toEqual({ environment: M_ID, machine: 'desk.example.ts.net' });
    expect(one.machineName(M_ID)).toBe('desk.example.ts.net');
    expect(one.named(one.machineName(M_ID))).toEqual({ environment: M_ID, machine: 'desk.example.ts.net' });
  });

  it("names the sender's machine on the receiving side as that side's sessions address it, by its full name while two pairings share the short one", async () => {
    const { post } = recording();
    const one = await paired(post);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toMatchObject({ outcome: 'queued' });
    manager.h.store.link.savePair({ ...manager.h.store.link.pair(M_ID, S_ID)!, peer: 'c3e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', machine: 'laptop.other.ts.net', tokenHash: 'cd'.repeat(32) });
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toMatchObject({ outcome: 'queued' });
    expect(manager.messages.map(([, machine]) => machine)).toEqual(['laptop', 'laptop.example.ts.net']);
  });

  it('lists and sends once through the real routes, proving the pairing first, as the pairing named by the receiving side', async () => {
    const { post, sent } = recording();
    const one = await paired(post);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    sent.length = 0;
    expect(await one.sessionList(M_ID, 'acme', later())).toEqual({ sessions: [{ id: 's-50', harness: 'Codex', state: 'idle', title: 'Fix' }] });
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ outcome: 'queued', session: 's-50', harness: 'Codex', title: 'Fix' });
    expect(sent.map(([path]) => path)).toEqual([LINK_CHALLENGE.path, LINK_SESSION_LIST.path, LINK_CHALLENGE.path, LINK_SESSION_MESSAGE.path]);
    // Every call is bounded by what is left of the deadline.
    expect(sent.every(([, timeoutMs]) => timeoutMs !== undefined && timeoutMs <= 9_000)).toBe(true);
    // The desk's History names the laptop from the pairing: its session line carries the sender, its machine comes from the pairing.
    expect(manager.messages).toEqual([[S_ID, 'laptop', MESSAGE]]);
  });

  it("answers the receiving side's refusals as not sent, and its switch turned off refuses list and message", async () => {
    const one = await paired();

    expect(await one.sessionList(M_ID, 'acme', later())).toEqual({ error: 'Sessions on laptop may not message sessions on desk. Turn it on for laptop in Settings › Devices on desk.' });
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ notSent: 'Sessions on laptop may not message sessions on desk. Turn it on for laptop in Settings › Devices on desk.' });

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    expect(await one.sessionMessage(M_ID, { ...MESSAGE, target: 's-99' }, later())).toEqual({ notSent: 'This environment has no session s-99.' });
    expect(manager.messages).toHaveLength(1);
  });

  it('refuses a peer without session-message before the token-bearing call, from the protocol it proved with', async () => {
    const old = { ...PROTOCOL, capabilities: PROTOCOL.capabilities.filter((one) => one !== 'session-message') };
    const { post, sent } = recording((path, body) =>
      path === LINK_CHALLENGE.path ? Promise.resolve({ status: 200, body: { protocol: old, proof: linkProof(laptopRow()!.secret, { manager: M_ID, sender: S_ID, origin: DESK, nonce: body['nonce'] as string, protocol: old }) } }) : null,
    );
    const one = await paired(post);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    sent.length = 0;
    expect(await one.sessionList(M_ID, 'acme', later())).toEqual({ error: 'desk does not take messages from sessions on other environments. Update Volant Code on desk.' });
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ notSent: 'desk does not take messages from sessions on other environments. Update Volant Code on desk.' });
    expect(sent.map(([path]) => path)).toEqual([LINK_CHALLENGE.path, LINK_CHALLENGE.path]);
  });

  it('asks for a work item once through the real route, after the proof, refused by the switch and by a peer without session-new', async () => {
    const NEW = { project: 'acme', from: { session: 's1', harness: 'Claude', title: 'Port the importer' }, harness: 'codex', text: 'Run the Linux build.' };
    const { post, sent } = recording();
    const one = await paired(post);

    expect(await one.sessionNew(M_ID, NEW, later())).toEqual({ notSent: 'Sessions on laptop may not start work items on desk. Turn it on for laptop in Settings › Devices on desk.' });
    manager.h.store.link.setTakesWork(M_ID, S_ID, true);
    sent.length = 0;
    expect(await one.sessionNew(M_ID, NEW, later())).toEqual({ outcome: 'made', session: 's-60', harness: 'Codex', title: 'Run the Linux build' });
    expect(sent.map(([path]) => path)).toEqual([LINK_CHALLENGE.path, LINK_SESSION_NEW.path]);
    expect(manager.news).toEqual([[S_ID, 'laptop', NEW]]);

    // A peer that messages sessions but makes no work items is refused before the token-bearing call.
    const old = { ...PROTOCOL, capabilities: PROTOCOL.capabilities.filter((cap) => cap !== 'session-new') };
    const messaging = recording((path, body) =>
      path === LINK_CHALLENGE.path ? Promise.resolve({ status: 200, body: { protocol: old, proof: linkProof(laptopRow()!.secret, { manager: M_ID, sender: S_ID, origin: DESK, nonce: body['nonce'] as string, protocol: old }) } }) : null,
    );
    const two = await paired(messaging.post);

    manager.h.store.link.setTakesWork(M_ID, S_ID, true);
    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    messaging.sent.length = 0;
    expect(await two.sessionNew(M_ID, NEW, later())).toEqual({ notSent: 'desk does not take work items from sessions on other environments. Update Volant Code on desk.' });
    expect(await two.sessionMessage(M_ID, { ...NEW, target: 's-50' }, later())).toMatchObject({ outcome: 'queued' });
    expect(messaging.sent.map(([path]) => path)).toEqual([LINK_CHALLENGE.path, LINK_CHALLENGE.path, LINK_SESSION_MESSAGE.path]);
  });

  it('says a message surely did not arrive when it failed before it went out, and may have when it went out and got no answer', async () => {
    let fail: { path: string; with: () => Promise<LinkResponse> } | null = null;
    const { post } = recording((path) => (fail !== null && fail.path === path ? fail.with() : null));
    const one = await paired(post);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);

    fail = { path: LINK_CHALLENGE.path, with: () => Promise.reject(new Error('connect ECONNREFUSED')) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ notSent: 'Could not reach desk.example.ts.net: connect ECONNREFUSED' });

    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.reject(new Error('The operation was aborted due to timeout')) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'desk did not answer' });

    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.reject(new Error('socket hang up')) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'desk did not answer' });

    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.resolve({ status: 200, body: { delivered: true } }) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'The other environment answered in another form' });

    // A server error after the request went out may come after the receiving side delivered it; only a refusal with its reason is not sent.
    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.resolve({ status: 500, body: { error: 'Error: disk full' } }) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'desk answered with Error: disk full' });

    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.resolve({ status: 502, body: null }) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'desk answered with HTTP 502' });

    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.resolve({ status: 409, body: null }) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'desk answered with HTTP 409' });

    // A blank reason is no reason.
    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.resolve({ status: 409, body: { error: ' ' } }) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ unknown: 'desk answered with HTTP 409' });

    fail = { path: LINK_SESSION_MESSAGE.path, with: () => Promise.resolve({ status: 409, body: { error: 'This environment has no session s-50.' } }) };
    expect(await one.sessionMessage(M_ID, MESSAGE, later())).toEqual({ notSent: 'This environment has no session s-50.' });

    // Nothing is sent again.
    expect(manager.messages).toEqual([]);
  });

  it('sends nothing once the deadline is spent', async () => {
    const { post, sent } = recording();
    const one = await paired(post);

    manager.h.store.link.setTakesMessages(M_ID, S_ID, true);
    sent.length = 0;
    expect(await one.sessionMessage(M_ID, MESSAGE, manager.h.now)).toEqual({ notSent: 'no time was left to reach desk.' });
    expect(sent).toEqual([]);
  });
});