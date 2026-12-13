// The hourly device check of auto pairing (docs/multi-environment.md § Auto pairing): this environment asks each environment whose relay gave
// it sign-ins whether each of those devices is still on in that environment's Devices list, and follows the answer. M is the one place a
// relayed device is turned on or off.
import type { LogLevel } from '@volant/domain/contract/log';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { LINK_DEVICES } from '@volant/shared/routes/linkRoutes';
import { devicesProof } from '../access/linkAccess.js';
import type { PageAccess } from '../access/pageAccess.js';
import type { LinkGrant } from '../db/link.js';
import { errorOf, fetchPost } from './linkSender.js';
import type { LinkPost, LinkResponse } from './linkSender.js';

/** How often the relayed devices are checked. */
export const DEVICE_CHECK_MS = 60 * 60_000;

export interface LinkDevicesDeps {
  access: Pick<PageAccess, 'vias' | 'applyVia'>;
  /** The grant this environment gave the environment `sender`, which holds its machine and the pairing's secret; null for none. */
  grantFor(sender: string): LinkGrant | null;
  /** This environment's ID. */
  environment(): string;
  post?: LinkPost;
  /** Ends the open pages of a sign-in, by its stored key. */
  endSignIn(signIn: string): void;
  log(line: string, level?: LogLevel): void;
  /** Runs a check as an operation the server's stop waits for; without it, the check just runs. */
  track?(work: () => Promise<void>): Promise<void>;
  everyMs?: number;
}

/**
 * Checks the relayed sign-ins at start and every `DEVICE_CHECK_MS`. Only environments a stored `via` names are asked; one that cannot be
 * reached, or refuses, changes nothing until the next check, and its failure is logged once until a check of it succeeds.
 */
export class LinkDevices {
  readonly #post: LinkPost;
  readonly #failing = new Set<string>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #checking: Promise<void> | null = null;
  #stopped = false;

  constructor(private readonly deps: LinkDevicesDeps) {
    this.#post = deps.post ?? fetchPost;
  }

  start(): void {
    this.#timer = setInterval(() => void this.check(), this.deps.everyMs ?? DEVICE_CHECK_MS);
    this.#timer.unref?.();
    void this.check();
  }

  /** Checks nothing more; answers once a check in progress has ended, which changes nothing after this. */
  stop(): Promise<void> {
    this.#stopped = true;

    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }

    return this.#checking ?? Promise.resolve();
  }

  /** Checks every relayed device now; a call while a check runs shares it. */
  check(): Promise<void> {
    if (this.#stopped) {
      return Promise.resolve();
    }

    if (this.#checking === null) {
      const track = this.deps.track ?? ((work: () => Promise<void>) => work());

      this.#checking = track(() => this.#round())
        .catch((error: unknown) => this.deps.log(`link: checking relayed devices failed: ${String(error)}`, 'warn'))
        .finally(() => (this.#checking = null));
    }

    return this.#checking;
  }

  async #round(): Promise<void> {
    const devices = new Map<string, string[]>();

    for (const { environment, device } of this.deps.access.vias()) {
      devices.set(environment, [...(devices.get(environment) ?? []), device]);
    }

    for (const [environment, ids] of devices) {
      const failed = await this.#ask(environment, ids);

      if (this.#stopped) {
        return;
      }

      if (failed === null) {
        this.#failing.delete(environment);
      } else if (!this.#failing.has(environment)) {
        this.#failing.add(environment);
        this.deps.log(`link: could not check the devices relayed through environment ${environment}; their sign-ins stay as they are: ${failed}`, 'warn');
      }
    }
  }

  /** Asks `environment` about its devices `ids` and follows its answer; answers why not, or null. */
  async #ask(environment: string, ids: string[]): Promise<string | null> {
    const self = this.deps.environment();
    const grant = this.deps.grantFor(environment);

    if (grant === null) {
      return 'this environment no longer holds its pairing.';
    }

    const origin = `https://${grant.machine}`;
    const proof = devicesProof(grant.secret, { issuer: self, sender: environment, origin, devices: ids });
    let response: LinkResponse;

    try {
      response = await this.#post(`${origin}${LINK_DEVICES.path}`, { environment: self, devices: ids, proof, protocol: PROTOCOL });
    } catch (error) {
      return `${grant.machine} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
    }

    if (this.#stopped) {
      return null;
    }

    if (response.status !== 200) {
      return errorOf(response);
    }

    const answer = LINK_DEVICES.response.parse(response.body);

    if ('error' in answer) {
      return `${grant.machine} answered in another form.`;
    }

    for (const { id, state } of answer.value.devices) {
      if (ids.includes(id)) {
        this.deps.access.applyVia({ environment, device: id }, state).forEach((signIn) => this.deps.endSignIn(signIn));
      }
    }

    return null;
  }
}
