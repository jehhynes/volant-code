// The sending side of the link between environments (docs/multi-environment.md § The link between servers): this environment pairs with the
// managing environment of a project it runs, and sends it a notice for each ticket of that project the operator starts here, from a durable
// queue, again with the same request ID until an answer settles it. It also pairs with an environment by its address, outside any project,
// and asks an environment it holds a pairing with for a device's pairing code (auto pairing).
import { randomBytes, randomUUID } from 'node:crypto';
import type { LogLevel } from '@volant/domain/contract/log';
import { manages } from '@volant/domain/settings/settings';
import type { ManagedBy, ProjectSettings } from '@volant/domain/settings/settings';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import type { Protocol } from '@volant/shared/routes/pageRoutes';
import { environmentAddress, LINK_CHALLENGE, LINK_NOTICE, LINK_PAIR, LINK_PAIR_CODE, LINK_TIMEOUT_MS } from '@volant/shared/routes/linkRoutes';
import type { LinkPairingView, LinkPeerView, NoticeAnswer } from '@volant/shared/routes/linkRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import { proofHolds } from '../access/linkAccess.js';
import type { LinkPeer, LinkQueries, NoticeFields } from '../db/link.js';
import { incompatible } from './linkRoutes.js';

/** How often waiting notices are sent again. */
export const NOTICE_RETRY_MS = 60_000;

/** A link call's answer: its status and its JSON body, null when it was not JSON. */
export interface LinkResponse {
  status: number;
  body: unknown;
}

/** Posts JSON to another environment and reads its JSON answer; throws when it cannot reach it. Redirects are refused. */
export type LinkPost = (url: string, body: unknown) => Promise<LinkResponse>;

/** `LinkPost` through `fetch`, with redirects refused and a deadline of `LINK_TIMEOUT_MS`. */
export const fetchPost: LinkPost = async (url, body) => {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(LINK_TIMEOUT_MS) });
  const text = await response.text();
  let parsed: unknown = null;

  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: the status alone says what happened.
  }

  return { status: response.status, body: parsed };
};

/** A pairing whose environment proved it holds the secret at `address`, with the protocol it proved with. */
interface Proven {
  peer: LinkPeer;
  address: string;
  protocol: Protocol;
}

/** A notice settled without being sent: this environment manages the project now, or no longer runs it. */
const MOOT = JSON.stringify({ answer: 'moot' });

export interface LinkSenderDeps {
  store: Pick<LinkQueries, 'peer' | 'peers' | 'savePeer' | 'dropPeer' | 'enqueue' | 'waiting' | 'settle' | 'attempt'>;
  /** This environment's ID. */
  environment(): string;
  /** The projects in settings. */
  projects(): Record<string, ProjectSettings>;
  post?: LinkPost;
  now(): number;
  log(line: string, level?: LogLevel): void;
  /** The pairings or the queue changed, so the page's notices are built again. */
  changed(): void;
  /** Runs a round of sends as an operation the server's stop waits for; without it, the round just runs. */
  track?(work: () => Promise<void>): Promise<void>;
  retryMs?: number;
}

/** Why a call's answer is refused, from its body's `error`, or its status. */
export function errorOf(response: LinkResponse): string {
  const body = response.body;

  return typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : `HTTP ${String(response.status)}`;
}

/** The refusal code of a call's answer, or null. */
function codeOf(response: LinkResponse): string | null {
  const body = response.body;

  return typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string' ? (body as { code: string }).code : null;
}

/** Why another environment's protocol does not serve notices, naming the computer to update; null when it does. */
function noNotices(theirs: Protocol, machine: string): string | null {
  return incompatible(PROTOCOL, theirs, machine) ?? (theirs.capabilities.includes('notice') ? null : `${machine} does not take notices. Update Volant Code on ${machine}.`);
}

/** The host of an address, for messages. */
const hostOf = (address: string): string => address.replace(/^https:\/\//, '');

/**
 * Queues and sends this environment's notices. A notice waits while the project's managing environment is not paired or cannot be reached; each
 * send first asks that environment for a proof of the pairing's secret at the address it reaches, and sends the token only after it holds.
 */
export class LinkSender {
  readonly #post: LinkPost;
  #timer: ReturnType<typeof setInterval> | null = null;
  #sending: Promise<void> | null = null;
  #again = false;
  #stopped = false;

  constructor(private readonly deps: LinkSenderDeps) {
    this.#post = deps.post ?? fetchPost;
  }

  /** Sends the waiting notices now and every `retryMs`. */
  start(): void {
    this.#timer = setInterval(() => void this.send(), this.deps.retryMs ?? NOTICE_RETRY_MS);
    this.#timer.unref?.();
    void this.send();
  }

  /** Sends nothing more; answers once a round in progress has ended, which writes nothing after this. */
  stop(): Promise<void> {
    this.#stopped = true;

    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }

    return this.#sending ?? Promise.resolve();
  }

  /**
   * Queues a notice under a new request ID, in the caller's transaction, such as the one that makes the work item it is for; the caller then
   * calls `send`.
   */
  enqueue(fields: NoticeFields): string {
    const requestId = randomUUID();

    this.deps.store.enqueue({ ...fields, requestId, self: this.deps.environment(), createdAt: this.deps.now() });
    return requestId;
  }

  /** Sends the waiting notices; a call while they are being sent sends again once that round ends. */
  send(): Promise<void> {
    if (this.#stopped) {
      return Promise.resolve();
    }

    if (this.#sending !== null) {
      this.#again = true;
      return this.#sending;
    }

    const track = this.deps.track ?? ((work: () => Promise<void>) => work());

    this.#sending = track(() => this.#round())
      .catch((error: unknown) => this.deps.log(`link: sending notices failed: ${String(error)}`, 'warn'))
      .finally(() => {
        this.#sending = null;

        if (this.#again) {
          this.#again = false;
          void this.send();
        }
      });
    return this.#sending;
  }

  /** The managing environment of `project` when another environment manages it, or null when this one does or settings no longer name it. */
  #manager(project: string): ManagedBy | null {
    const projects = this.deps.projects();

    return manages(projects, project, this.deps.environment()) ? null : projects[project]!.managedBy;
  }

  async #round(): Promise<void> {
    const self = this.deps.environment();
    const waiting = this.deps.store.waiting(self);
    // Each pairing is asked for its proof once a round at each address, and a token goes only where its own proof held.
    const proven = new Map<string, Promise<Proven | { error: string }>>();
    let changed = false;

    for (const notice of waiting) {
      const manager = this.#manager(notice.project);

      if (manager === null) {
        this.deps.store.settle(notice.requestId, MOOT, this.deps.now());
        changed = true;
        continue;
      }

      const found = this.deps.store.peer(self, manager.id);

      // A pairing made before the managing environment took on this project waits for a pairing that covers it.
      if (found === null || !found.projects.includes(notice.project)) {
        continue;
      }

      const at = manager.address ?? found.address;
      const proofKey = `${at}\n${found.token}`;
      let proof = proven.get(proofKey);

      if (proof === undefined) {
        proof = this.#prove(found, at);
        proven.set(proofKey, proof);
      }

      const ready = await proof;

      if (this.#stopped) {
        return;
      }

      changed = true;

      if ('error' in ready) {
        this.deps.store.attempt(notice.requestId, ready.error);
        continue;
      }

      const { peer, address } = ready;
      const unfit = noNotices(ready.protocol, hostOf(address));

      if (unfit !== null) {
        this.deps.store.attempt(notice.requestId, unfit);
        continue;
      }

      const { requestId, project, source, sourceKey, url, key } = notice;
      let response: LinkResponse;

      try {
        response = await this.#post(`${address}${LINK_NOTICE.path}`, { token: peer.token, requestId, project, source, sourceKey, url, key, protocol: PROTOCOL });
      } catch (error) {
        if (this.#stopped) {
          return;
        }

        this.deps.store.attempt(requestId, `${hostOf(address)} could not be reached: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }

      if (this.#stopped) {
        return;
      }

      const answer = response.status === 200 ? LINK_NOTICE.response.parse(response.body) : null;

      if (answer !== null && 'value' in answer) {
        this.#settled(requestId, answer.value);
      } else {
        if (response.status === 401 && codeOf(response) === REFUSAL.linkRevoked) {
          this.#revoked(peer, true);
        }

        this.deps.store.attempt(requestId, response.status === 200 ? `${hostOf(address)} answered the notice with no answer.` : errorOf(response));
      }
    }

    if (changed) {
      this.deps.changed();
    }
  }

  #settled(requestId: string, answer: NoticeAnswer): void {
    this.deps.store.settle(requestId, JSON.stringify(answer), this.deps.now());

    if (answer.answer !== 'applied') {
      this.deps.log(`link: notice ${requestId} ${answer.answer === 'stale' ? 'was for an assignment that is no longer current' : `was refused: ${answer.reason}`}`, 'info');
    }
  }

  /**
   * Forgets a pairing its managing environment no longer holds: only when the answer came from an address that proved the pairing or the one it
   * was made at (`trusted`), and only while the pairing still holds the token sent, so a late answer about an older token does not end a newer one.
   */
  #revoked(peer: LinkPeer, trusted: boolean): void {
    if (trusted && this.deps.store.dropPeer(peer.self, peer.manager, peer.token)) {
      this.deps.log(`link: environment ${peer.manager} no longer holds this environment's pairing; pair again in Settings › Projects`, 'warn');
    }
  }

  /**
   * Asks the environment at `address` to prove it holds `peer`'s secret: the pairing and the protocol it proved with, whose capabilities the
   * caller checks, or why not.
   */
  async #prove(peer: LinkPeer, address: string): Promise<Proven | { error: string }> {
    const nonce = randomBytes(32).toString('hex');
    let response: LinkResponse;

    try {
      response = await this.#post(`${address}${LINK_CHALLENGE.path}`, { environment: peer.self, manager: peer.manager, nonce, protocol: PROTOCOL });
    } catch (error) {
      return { error: `${hostOf(address)} could not be reached: ${error instanceof Error ? error.message : String(error)}` };
    }

    if (response.status !== 200) {
      if (response.status === 401 && codeOf(response) === REFUSAL.linkRevoked && !this.#stopped) {
        this.#revoked(peer, address === peer.address);
      }

      return { error: errorOf(response) };
    }

    const parsed = LINK_CHALLENGE.response.parse(response.body);

    if ('error' in parsed) {
      return { error: `${hostOf(address)} answered the challenge with no proof.` };
    }

    const unfit = incompatible(PROTOCOL, parsed.value.protocol, hostOf(address));

    if (unfit !== null) {
      return { error: unfit };
    }

    if (!proofHolds(peer.secret, { manager: peer.manager, sender: peer.self, origin: address, nonce, protocol: parsed.value.protocol }, parsed.value.proof)) {
      return { error: `${hostOf(address)} did not prove it is environment ${peer.manager}, so the token was not sent.` };
    }

    return { peer, address, protocol: parsed.value.protocol };
  }

  /**
   * Asks the environment `environment`, which this one holds a pairing with, for a pairing code for this environment's device `device`, after
   * it proves the pairing: the code, or why not, with the refusal's code when it gave one.
   */
  async pairCode(environment: string, device: string): Promise<{ code: string } | { error: string; refusal?: string }> {
    const peer = this.deps.store.peer(this.deps.environment(), environment);

    if (peer === null) {
      return { error: `This environment holds no pairing with environment ${environment}.` };
    }

    const ready = await this.#prove(peer, peer.address);
    const machine = hostOf(peer.address).split('.')[0]!;

    if ('error' in ready) {
      return ready;
    }

    if (!ready.protocol.capabilities.includes('auto-pair')) {
      return { error: `${machine} does not give pairing codes to other environments. Update Volant Code on ${machine}.` };
    }

    let response: LinkResponse;

    try {
      response = await this.#post(`${peer.address}${LINK_PAIR_CODE.path}`, { token: peer.token, manager: environment, device, protocol: PROTOCOL });
    } catch (error) {
      return { error: `${hostOf(peer.address)} could not be reached: ${error instanceof Error ? error.message : String(error)}` };
    }

    if (response.status !== 200) {
      const refusal = codeOf(response);

      return refusal === null ? { error: errorOf(response) } : { error: errorOf(response), refusal };
    }

    const answer = LINK_PAIR_CODE.response.parse(response.body);

    return 'error' in answer ? { error: `${hostOf(peer.address)} answered with no pairing code.` } : { code: answer.value.code };
  }

  /**
   * Pairs this environment with the environment at `address`, outside any project, by a link code from that environment's Devices, keeping the
   * ID it answers. Answers why not, or null.
   */
  async pairAt(typed: string, code: string): Promise<string | null> {
    const self = this.deps.environment();
    const address = environmentAddress(typed);

    if (address === null) {
      return `Type the environment's page address, such as https://laptop.example.ts.net.`;
    }

    let response: LinkResponse;

    try {
      response = await this.#post(`${address}${LINK_PAIR.path}`, { code, environment: self, protocol: PROTOCOL });
    } catch (error) {
      return `${hostOf(address)} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
    }

    if (response.status !== 200) {
      return errorOf(response);
    }

    const paired = LINK_PAIR.response.parse(response.body);

    if ('error' in paired) {
      return `${hostOf(address)} did not answer as Volant Code.`;
    }

    const unfit = incompatible(PROTOCOL, paired.value.protocol, hostOf(address));

    if (unfit !== null) {
      return unfit;
    }

    this.deps.store.savePeer({ self, manager: paired.value.environment, address, token: paired.value.token, secret: paired.value.secret, projects: paired.value.projects, pairedAt: this.deps.now() });
    this.deps.log(`link: paired with environment ${paired.value.environment} at ${address}`);
    this.deps.changed();
    void this.send();
    return null;
  }

  /** Forgets this environment's pairing with the environment `environment`, whatever it was made for; answers why not, or null. */
  forgetEnvironment(environment: string): string | null {
    if (!this.deps.store.dropPeer(this.deps.environment(), environment)) {
      return `This environment holds no pairing with environment ${environment}.`;
    }

    this.deps.changed();
    return null;
  }

  /** The environments this environment holds a pairing with, oldest first. */
  paired(): LinkPairingView[] {
    return this.deps.store.peers(this.deps.environment()).map(({ manager, address, projects, pairedAt }) => ({ environment: manager, address, projects, pairedAt }));
  }

  /**
   * Pairs this environment with the environment that manages `project`, by a link code from that environment's Devices: posts the code to the
   * address `managedBy` gives and keeps the token and secret only when the environment that answers is the one `managedBy` names. Answers why
   * not, or null.
   */
  async pair(project: string, code: string): Promise<string | null> {
    const self = this.deps.environment();
    const manager = this.#manager(project);

    if (manager === null) {
      return this.deps.projects()[project] === undefined ? `Settings has no project ${project}.` : `This environment manages ${project}; it pairs with no other environment for it.`;
    }

    if (manager.address === null) {
      return `Settings names no address for environment ${manager.id}. Set managedBy.address of ${project}.`;
    }

    let response: LinkResponse;

    try {
      response = await this.#post(`${manager.address}${LINK_PAIR.path}`, { code, environment: self, manager: manager.id, project, protocol: PROTOCOL });
    } catch (error) {
      return `${hostOf(manager.address)} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
    }

    if (response.status !== 200) {
      return errorOf(response);
    }

    const paired = LINK_PAIR.response.parse(response.body);

    if ('error' in paired) {
      return `${hostOf(manager.address)} did not answer as Volant Code.`;
    }

    if (paired.value.environment !== manager.id) {
      return `${hostOf(manager.address)} is environment ${paired.value.environment}, not ${manager.id}, which settings name for ${project}.`;
    }

    const unfit = noNotices(paired.value.protocol, hostOf(manager.address));

    if (unfit !== null) {
      return unfit;
    }

    this.deps.store.savePeer({ self, manager: manager.id, address: manager.address, token: paired.value.token, secret: paired.value.secret, projects: paired.value.projects, pairedAt: this.deps.now() });
    this.deps.log(`link: paired with environment ${manager.id} at ${manager.address} for ${paired.value.projects.join(', ')}`);
    this.deps.changed();
    void this.send();
    return null;
  }

  /** Forgets this environment's pairing with the environment that manages `project`; answers why not, or null. */
  forget(project: string): string | null {
    const manager = this.#manager(project);

    if (manager === null || !this.deps.store.dropPeer(this.deps.environment(), manager.id)) {
      return `This environment holds no pairing for ${project}.`;
    }

    this.deps.changed();
    return null;
  }

  /** Each project this environment runs and another environment manages, with its pairing and its waiting notices. */
  view(): LinkPeerView[] {
    const self = this.deps.environment();
    const waiting = this.deps.store.waiting(self);

    return Object.keys(this.deps.projects()).flatMap((project) => {
      const manager = this.#manager(project);

      if (manager === null) {
        return [];
      }

      const peer = this.deps.store.peer(self, manager.id);
      const own = waiting.filter((one) => one.project === project);

      return [{ project, manager: manager.id, address: manager.address ?? peer?.address ?? null, paired: peer !== null && peer.projects.includes(project), waiting: own.length, waitingSince: own[0]?.createdAt ?? null, lastError: [...own].reverse().find((one) => one.lastError !== null)?.lastError ?? null }];
    });
  }
}
