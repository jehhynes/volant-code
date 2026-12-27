// The calling side of the link between environments (docs/multi-environment.md § The link between servers): this environment pairs with
// another by its address and a code, once, for both directions; sends the managing environment of each project it runs a notice for each
// ticket of that project the operator starts here, from a durable queue, again with the same request ID until an answer settles it; asks a
// paired environment for a device's pairing code (auto pairing) and which relayed devices are still on; and ends a pairing on both sides.
import { randomBytes, randomUUID } from 'node:crypto';
import type { LogLevel } from '@volant/domain/contract/log';
import { manages } from '@volant/domain/settings/settings';
import type { ManagedBy, ProjectSettings } from '@volant/domain/settings/settings';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import type { Protocol } from '@volant/shared/routes/pageRoutes';
import { environmentAddress, LINK_CHALLENGE, LINK_DEVICES, LINK_FORGET, LINK_INSTALL_MS, LINK_NOTICE, LINK_PAIR, LINK_PAIR_CODE, LINK_PLUGIN_INSTALL, LINK_PLUGIN_MESSAGE, LINK_SESSION_LIST, LINK_SESSION_MESSAGE, LINK_SESSION_NEW, LINK_TIMEOUT_MS } from '@volant/shared/routes/linkRoutes';
import type { LinkDevicesAnswer, LinkPairingView, LinkReleasePin, LinkSessionLine, LinkSessionMessageAnswer, LinkSessionMessageInput, LinkSessionNewAnswer, LinkSessionNewInput, NoticeAnswer } from '@volant/shared/routes/linkRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import { proofHolds, tokenHash } from '../access/linkAccess.js';
import type { LinkPair, LinkQueries, NoticeFields } from '../db/link.js';
import { incompatible, older, shortName } from './linkRoutes.js';

/** How often waiting notices are sent again. */
export const NOTICE_RETRY_MS = 60_000;

/** A link call's answer: its status and its JSON body, null when it was not JSON. */
export interface LinkResponse {
  status: number;
  body: unknown;
}

/** Posts JSON to another environment and reads its JSON answer, within `timeoutMs`; throws when it cannot reach it. Redirects are refused. */
export type LinkPost = (url: string, body: unknown, timeoutMs?: number) => Promise<LinkResponse>;

/** `LinkPost` through `fetch`, with redirects refused and a deadline of `LINK_TIMEOUT_MS` unless the call names another. */
export const fetchPost: LinkPost = async (url, body, timeoutMs = LINK_TIMEOUT_MS) => {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let parsed: unknown = null;

  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: the status alone says what happened.
  }

  return { status: response.status, body: parsed };
};

/** A pairing whose environment proved it holds the secret at its machine, with the protocol it proved with. */
interface Proven {
  pair: LinkPair;
  protocol: Protocol;
}

/** A notice settled without being sent: this environment manages the project now, or no longer runs it. */
const MOOT = JSON.stringify({ answer: 'moot' });

/**
 * The bell's view of a managing environment this one reports to: its ID, its machine name when known, the first project here it manages,
 * whether this environment is paired with it, and the notices waiting for it.
 */
export interface LinkReport {
  manager: string;
  machine: string | null;
  project: string;
  paired: boolean;
  waiting: number;
  /** When the oldest waiting notice was queued; null with none. */
  waitingSince: number | null;
  lastError: string | null;
}

export interface LinkSenderDeps {
  store: Pick<LinkQueries, 'pair' | 'pairs' | 'savePair' | 'usePair' | 'dropPair' | 'setTakesMessages' | 'setTakesWork' | 'enqueue' | 'waiting' | 'settle' | 'attempt'>;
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

  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;

  return typeof error === 'string' && error.trim() !== '' ? error : `HTTP ${String(response.status)}`;
}

/** The refusal code of a call's answer, or null. */
function codeOf(response: LinkResponse): string | null {
  const body = response.body;

  return typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string' ? (body as { code: string }).code : null;
}

/** Why another environment's protocol does not serve notices, naming the computer to update; null when it does. */
function noNotices(theirs: Protocol, machine: string): string | null {
  return theirs.capabilities.includes('notice') ? null : `${machine} does not take notices. Update Volant Code on ${machine}.`;
}

const unreachable = (machine: string, error: unknown): string => `${machine} could not be reached: ${error instanceof Error ? error.message : String(error)}`;

/** A paired machine's short name, or its full tailnet name while another pairing shares that short name. */
const shownMachine = (pair: LinkPair, pairs: readonly LinkPair[]): string =>
  pairs.some((one) => one.peer !== pair.peer && shortName(one.machine) === shortName(pair.machine)) ? pair.machine : shortName(pair.machine);

/** How sessions name the paired environment `environment`'s machine among `pairs`, so that `LinkSender.named` takes the name back; its ID while it is not paired. */
export function machineNameIn(pairs: readonly LinkPair[], environment: string): string {
  const found = pairs.find((one) => one.peer === environment);

  return found === undefined ? environment : shownMachine(found, pairs);
}

/** Whether an answer is a refusal the other side gave on purpose: a 4xx with its reason, not blank, as `error`. */
const refusedOnPurpose = (response: LinkResponse): boolean => {
  const error = typeof response.body === 'object' && response.body !== null ? (response.body as { error?: unknown }).error : undefined;

  return response.status >= 400 && response.status < 500 && typeof error === 'string' && error.trim() !== '';
};

/** Whether an answer says the other side no longer holds the pairing. */
const revokedBy = (response: LinkResponse): boolean => response.status === 401 && codeOf(response) === REFUSAL.linkRevoked;

/**
 * Pairs this environment with others and calls them. A side always dials its peer at `https://<machine>`, with redirects refused, asks it for a
 * proof of the pairing's secret there, and sends the token only after that proof holds. A notice waits while the project's managing environment
 * is not paired or cannot be reached.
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
    // Each pairing is asked for its proof once a round, and a token goes only where its own proof held.
    const proven = new Map<string, Promise<Proven | { error: string }>>();
    let changed = false;

    for (const notice of waiting) {
      const manager = this.#manager(notice.project);

      if (manager === null) {
        this.deps.store.settle(notice.requestId, MOOT, this.deps.now());
        changed = true;
        continue;
      }

      const found = this.deps.store.pair(self, manager.id);

      if (found === null) {
        continue;
      }

      const proofKey = `${found.peer}\n${found.token}`;
      let proof = proven.get(proofKey);

      if (proof === undefined) {
        proof = this.#prove(found);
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

      const unfit = noNotices(ready.protocol, found.machine);

      if (unfit !== null) {
        this.deps.store.attempt(notice.requestId, unfit);
        continue;
      }

      const { requestId, project, source, sourceKey, url, key } = notice;
      const sent = await this.#token(ready.pair, LINK_NOTICE.path, { requestId, project, source, sourceKey, url, key });

      if (this.#stopped) {
        return;
      }

      if ('error' in sent) {
        this.deps.store.attempt(requestId, sent.error);
        continue;
      }

      const answer = LINK_NOTICE.response.parse(sent.response.body);

      if ('value' in answer) {
        this.#settled(requestId, answer.value);
      } else {
        this.deps.store.attempt(requestId, `${found.machine} answered the notice with no answer.`);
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
   * Drops a pairing the peer no longer holds. Callers come here only for a 401 from `https://<machine>` that answered the challenge itself or a
   * token sent after the challenge's proof held; the row goes only while it still holds the token sent, so a late answer about an older
   * pairing does not end a newer one.
   */
  #revoked(pair: LinkPair): void {
    if (!this.#stopped && this.deps.store.dropPair(pair.self, pair.peer, pair.token)) {
      this.deps.log(`link: ${pair.machine} no longer holds this environment's pairing with it; pair again in Settings › Devices`, 'warn');
      this.deps.changed();
    }
  }

  /** Asks the peer, at its machine, to prove it holds the pairing's secret: the pairing and the protocol it proved with, or why not. */
  async #prove(pair: LinkPair, timeoutMs?: number): Promise<Proven | { error: string }> {
    const nonce = randomBytes(32).toString('hex');
    const origin = `https://${pair.machine}`;
    let response: LinkResponse;

    try {
      response = await this.#post(`${origin}${LINK_CHALLENGE.path}`, { environment: pair.self, manager: pair.peer, nonce, protocol: PROTOCOL }, timeoutMs);
    } catch (error) {
      return { error: unreachable(pair.machine, error) };
    }

    if (response.status !== 200) {
      if (revokedBy(response)) {
        this.#revoked(pair);
      }

      return { error: errorOf(response) };
    }

    const parsed = LINK_CHALLENGE.response.parse(response.body);

    if ('error' in parsed) {
      return { error: `${pair.machine} answered the challenge with no proof.` };
    }

    const unfit = incompatible(PROTOCOL, parsed.value.protocol, pair.machine);

    if (unfit !== null) {
      return { error: unfit };
    }

    if (!proofHolds(pair.secret, { manager: pair.peer, sender: pair.self, origin, nonce, protocol: parsed.value.protocol }, parsed.value.proof)) {
      return { error: `${pair.machine} did not prove it is environment ${pair.peer}, so the token was not sent. Forget and pair again.` };
    }

    return { pair, protocol: parsed.value.protocol };
  }

  /** Posts `body` with the pairing's token to a proven peer: its 200 answer, or why not, with the refusal's code when it gave one. */
  async #token(pair: LinkPair, path: string, body: object, timeoutMs?: number): Promise<{ response: LinkResponse } | { error: string; refusal?: string }> {
    let response: LinkResponse;

    try {
      response = await this.#post(`https://${pair.machine}${path}`, { ...body, token: pair.token, protocol: PROTOCOL }, timeoutMs);
    } catch (error) {
      return { error: unreachable(pair.machine, error) };
    }

    if (response.status !== 200) {
      if (revokedBy(response)) {
        this.#revoked(pair);
      }

      const refusal = codeOf(response);

      return refusal === null ? { error: errorOf(response) } : { error: errorOf(response), refusal };
    }

    if (!this.#stopped) {
      this.deps.store.usePair(pair.self, pair.peer, this.deps.now());
    }

    return { response };
  }

  /** Proves the pairing with `environment`, checks its protocol with `fit`, then posts `body` with the token; answers as `#token` does. */
  async #call(environment: string, path: string, body: object, fit: (protocol: Protocol, machine: string) => string | null = () => null, timeoutMs?: number): Promise<{ response: LinkResponse } | { error: string; refusal?: string }> {
    const pair = this.deps.store.pair(this.deps.environment(), environment);

    if (pair === null) {
      return { error: `This environment holds no pairing with environment ${environment}.` };
    }

    const ready = await this.#prove(pair);

    if ('error' in ready) {
      return ready;
    }

    const unfit = fit(ready.protocol, shortName(pair.machine));

    return unfit === null ? this.#token(pair, path, body, timeoutMs) : { error: unfit };
  }

  /** Asks the environment `environment` to install pin `release` of plugin `id`, which it does only where its own settings pin it: its answer, or why not. */
  async installPlugin(environment: string, id: string, release: LinkReleasePin): Promise<{ done: boolean; message: string }> {
    const sent = await this.#call(
      environment,
      LINK_PLUGIN_INSTALL.path,
      { id, release },
      (protocol, machine) => (protocol.capabilities.includes('plugin-install') ? null : `${machine} does not install plugins for other environments. Update Volant Code on ${machine}.`),
      LINK_INSTALL_MS,
    );

    if ('error' in sent) {
      return { done: false, message: sent.error };
    }

    const answer = LINK_PLUGIN_INSTALL.response.parse(sent.response.body);

    return 'error' in answer ? { done: false, message: 'The other environment answered in another form.' } : answer.value;
  }

  /** Sends plugin `id` on the environment `environment` `data` from the same plugin here, once: why it was not taken, or null. */
  async pluginMessage(environment: string, id: string, data: unknown): Promise<string | null> {
    const sent = await this.#call(environment, LINK_PLUGIN_MESSAGE.path, { id, data }, (protocol, machine) =>
      protocol.capabilities.includes('plugin-message') ? null : `${machine} does not take plugins' messages. Update Volant Code on ${machine}.`,
    );

    return 'error' in sent ? sent.error : null;
  }

  /**
   * Asks the environment `environment`, which this one is paired with, for a pairing code for this environment's device `device`: the code, or
   * why not, with the refusal's code when it gave one.
   */
  async pairCode(environment: string, device: string): Promise<{ code: string } | { error: string; refusal?: string }> {
    const sent = await this.#call(environment, LINK_PAIR_CODE.path, { manager: environment, device }, (protocol, machine) =>
      protocol.capabilities.includes('auto-pair') ? null : `${machine} does not give pairing codes to other environments. Update Volant Code on ${machine}.`,
    );

    if ('error' in sent) {
      return sent;
    }

    const answer = LINK_PAIR_CODE.response.parse(sent.response.body);

    return 'error' in answer ? { error: 'The other environment answered with no pairing code.' } : { code: answer.value.code };
  }

  /** Asks the environment `environment` whether each of its devices `ids` is on, off or gone in its Devices: its answer, or why not. */
  async devices(environment: string, ids: string[]): Promise<LinkDevicesAnswer | { error: string }> {
    const sent = await this.#call(environment, LINK_DEVICES.path, { devices: ids });

    if ('error' in sent) {
      return sent;
    }

    const answer = LINK_DEVICES.response.parse(sent.response.body);

    return 'error' in answer ? { error: 'The other environment answered in another form.' } : answer.value;
  }

  /**
   * The paired environment `name` names, by its ID, its machine's tailnet name or that name's first label, with that short name; or why none. A
   * short name two pairings share names neither.
   */
  named(name: string): { environment: string; machine: string } | { error: string } {
    const pairs = this.deps.store.pairs(this.deps.environment());
    const exact = pairs.find((one) => one.peer === name || one.machine === name);
    const short = exact === undefined ? pairs.filter((one) => shortName(one.machine) === name) : [exact];

    if (short.length > 1) {
      return { error: `${name} names more than one paired environment: ${short.map((one) => one.machine).sort().join(' and ')}. Name it by its full machine name.` };
    }

    const found = short[0];

    return found === undefined ? { error: `This environment is not paired with ${name}. Pair it in Settings › Devices.` } : { environment: found.peer, machine: shownMachine(found, pairs) };
  }

  /** How sessions here name the paired environment `environment`'s machine (`machineNameIn`). */
  machineName(environment: string): string {
    return machineNameIn(this.deps.store.pairs(this.deps.environment()), environment);
  }

  /**
   * Proves the pairing with `environment` and posts `body` with its token to session route `path`, both before `deadline`, once the peer names
   * `session-new` for a new work item or `session-message` otherwise: the 200 answer; `notSent` when it failed before the token-bearing request
   * went out or the peer refused it; `unknown` when that request went out and got no answer.
   */
  async #session(environment: string, path: string, body: object, deadline: number): Promise<{ response: LinkResponse } | { notSent: string } | { unknown: string }> {
    const pair = this.deps.store.pair(this.deps.environment(), environment);

    if (pair === null) {
      return { notSent: `This environment holds no pairing with environment ${environment}.` };
    }

    const machine = shortName(pair.machine);
    const spent = { notSent: `no time was left to reach ${machine}.` };

    if (deadline - this.deps.now() <= 0) {
      return spent;
    }

    const ready = await this.#prove(pair, deadline - this.deps.now());

    if ('error' in ready) {
      return { notSent: ready.error };
    }

    const making = path === LINK_SESSION_NEW.path;

    if (!ready.protocol.capabilities.includes(making ? 'session-new' : 'session-message')) {
      return { notSent: `${machine} does not take ${making ? 'work items' : 'messages'} from sessions on other environments. Update Volant Code on ${machine}.` };
    }

    const left = deadline - this.deps.now();

    if (left <= 0) {
      return spent;
    }

    let response: LinkResponse;

    try {
      response = await this.#post(`https://${pair.machine}${path}`, { ...body, token: pair.token, protocol: PROTOCOL }, left);
    } catch {
      return { unknown: `${machine} did not answer` };
    }

    if (response.status !== 200) {
      if (revokedBy(response)) {
        this.#revoked(pair);
      }

      // The receiving side refuses on purpose with a 4xx and its reason; a 5xx or an answer without a reason may come after it delivered the message.
      return refusedOnPurpose(response) ? { notSent: errorOf(response) } : { unknown: `${machine} answered with ${errorOf(response)}` };
    }

    if (!this.#stopped) {
      this.deps.store.usePair(pair.self, pair.peer, this.deps.now());
    }

    return { response };
  }

  /** The sessions of project `project` on the paired environment `environment` that this environment's sessions may message, asked before `deadline`; or why not. */
  async sessionList(environment: string, project: string, deadline: number): Promise<{ sessions: LinkSessionLine[] } | { error: string }> {
    const sent = await this.#session(environment, LINK_SESSION_LIST.path, { project }, deadline);

    if ('notSent' in sent) {
      return { error: sent.notSent };
    }

    if ('unknown' in sent) {
      return { error: `${sent.unknown}.` };
    }

    const answer = LINK_SESSION_LIST.response.parse(sent.response.body);

    return 'error' in answer ? { error: 'The other environment answered in another form.' } : answer.value;
  }

  /**
   * Sends a session's message to a session on the paired environment `environment`, once, before `deadline`: its answer; `notSent` with why, when it
   * surely did not arrive; `unknown` when it may have.
   */
  async sessionMessage(environment: string, message: Omit<LinkSessionMessageInput, 'token' | 'protocol'>, deadline: number): Promise<LinkSessionMessageAnswer | { notSent: string } | { unknown: string }> {
    const sent = await this.#session(environment, LINK_SESSION_MESSAGE.path, message, deadline);

    if (!('response' in sent)) {
      return sent;
    }

    const answer = LINK_SESSION_MESSAGE.response.parse(sent.response.body);

    return 'error' in answer ? { unknown: 'The other environment answered in another form' } : answer.value;
  }

  /**
   * Asks the paired environment `environment` for a work item for a session here, once, before `deadline`: its answer; `notSent` with why, when
   * surely nothing was made; `unknown` when something may have been.
   */
  async sessionNew(environment: string, request: Omit<LinkSessionNewInput, 'token' | 'protocol'>, deadline: number): Promise<LinkSessionNewAnswer | { notSent: string } | { unknown: string }> {
    const sent = await this.#session(environment, LINK_SESSION_NEW.path, request, deadline);

    if (!('response' in sent)) {
      return sent;
    }

    const answer = LINK_SESSION_NEW.response.parse(sent.response.body);

    return 'error' in answer ? { unknown: 'The other environment answered in another form' } : answer.value;
  }

  /**
   * Pairs this environment with the environment at `typed`, by a link code from that environment's Devices, for both directions; with
   * `manager`, only when the environment that answers is that one. Answers why not, or null.
   */
  async pairAt(typed: string, code: string, manager?: string): Promise<string | null> {
    const address = environmentAddress(typed);

    if (address === null) {
      return `Type the environment's page address, such as https://laptop.example.ts.net.`;
    }

    const self = this.deps.environment();
    const machine = new URL(address).hostname.replace(/\.$/, '');
    const mine = randomBytes(32).toString('hex');
    let response: LinkResponse;

    try {
      response = await this.#post(`https://${machine}${LINK_PAIR.path}`, { code, environment: self, ...(manager === undefined ? {} : { manager }), token: mine, protocol: PROTOCOL });
    } catch (error) {
      return unreachable(machine, error);
    }

    if (response.status !== 200) {
      return errorOf(response);
    }

    const paired = LINK_PAIR.response.parse(response.body);

    if ('error' in paired) {
      return `${machine} did not answer as Volant Code.`;
    }

    const { environment, token, secret, protocol } = paired.value;
    const refused =
      incompatible(PROTOCOL, protocol, machine) ??
      (protocol.capabilities.includes('pair-both') ? null : older(machine)) ??
      (manager !== undefined && environment !== manager ? `${machine} is environment ${environment}, not ${manager}.` : null) ??
      (environment === self ? 'An environment does not pair with itself.' : null);

    if (refused !== null) {
      return refused;
    }

    const now = this.deps.now();

    this.deps.store.savePair({ self, peer: environment, machine, token, tokenHash: tokenHash(mine), secret, pairedAt: now, usedAt: now });
    this.deps.log(`link: paired with environment ${environment} on ${machine}`);
    this.deps.changed();
    void this.send();
    return null;
  }

  /**
   * Ends this environment's pairing with `environment` on both sides: proves the pairing and tells the peer, which drops its own row, then drops
   * this side's. A peer that cannot be told drops its row when its next call or challenge here is refused. Answers why not, or null.
   */
  async forget(environment: string): Promise<string | null> {
    const pair = this.deps.store.pair(this.deps.environment(), environment);

    if (pair === null) {
      return `This environment holds no pairing with environment ${environment}.`;
    }

    const told = await this.#call(environment, LINK_FORGET.path, {});

    if ('error' in told) {
      this.deps.log(`link: ${pair.machine} was not told the pairing ended; it drops its own when it next calls: ${told.error}`, 'info');
    }

    this.deps.store.dropPair(pair.self, pair.peer);
    this.deps.changed();
    return null;
  }

  /** The environments this environment is paired with, oldest first. */
  paired(): LinkPairingView[] {
    return this.deps.store.pairs(this.deps.environment()).map(({ peer, machine, pairedAt, usedAt, takesMessages, takesWork }) => ({ environment: peer, machine, pairedAt, usedAt, takesMessages, takesWork }));
  }

  /** Lets the paired environment `environment`'s sessions list and message this environment's sessions, or stops them; answers why not, or null. */
  takeMessages(environment: string, on: boolean): string | null {
    if (!this.deps.store.setTakesMessages(this.deps.environment(), environment, on)) {
      return `This environment holds no pairing with environment ${environment}.`;
    }

    this.deps.log(`link: sessions on environment ${environment} ${on ? 'may' : 'may no longer'} message sessions here`);
    this.deps.changed();
    return null;
  }

  /** Lets the paired environment `environment`'s sessions start work items here, or stops them; answers why not, or null. */
  takeWork(environment: string, on: boolean): string | null {
    if (!this.deps.store.setTakesWork(this.deps.environment(), environment, on)) {
      return `This environment holds no pairing with environment ${environment}.`;
    }

    this.deps.log(`link: sessions on environment ${environment} ${on ? 'may' : 'may no longer'} start work items here`);
    this.deps.changed();
    return null;
  }

  /** Each environment that manages a project this one runs, with whether they are paired and the notices waiting for it. */
  reports(): LinkReport[] {
    const self = this.deps.environment();
    const waiting = this.deps.store.waiting(self);
    const reports = new Map<string, LinkReport>();

    for (const project of Object.keys(this.deps.projects())) {
      const manager = this.#manager(project);

      if (manager === null || reports.has(manager.id)) {
        continue;
      }

      const pair = this.deps.store.pair(self, manager.id);
      const own = waiting.filter((one) => this.#manager(one.project)?.id === manager.id);
      const at = pair?.machine ?? (manager.address === null ? null : new URL(manager.address).hostname);

      reports.set(manager.id, { manager: manager.id, machine: at === null ? null : shortName(at), project, paired: pair !== null, waiting: own.length, waitingSince: own[0]?.createdAt ?? null, lastError: [...own].reverse().find((one) => one.lastError !== null)?.lastError ?? null });
    }

    return [...reports.values()];
  }
}
