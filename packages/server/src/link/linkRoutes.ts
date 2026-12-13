// The answering side of the link between environments (docs/multi-environment.md § The link between servers): another environment pairs with
// this one, asks it to prove the pairing's secret, sends it notices, each a claim from that environment, and asks it for a device's pairing
// code; and an environment that gave sign-ins through this one's relay asks it which of those devices are still on.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@volant/shared/routes/route';
import { PROTOCOL, protocolFit } from '@volant/shared/routes/pageRoutes';
import type { Protocol } from '@volant/shared/routes/pageRoutes';
import { LINK_CHALLENGE, LINK_DEVICES, LINK_NOTICE, LINK_PAIR, LINK_PAIR_CODE } from '@volant/shared/routes/linkRoutes';
import type { LinkDevicesInput, LinkPairCodeInput, NoticeAnswer, NoticeInput, RelayedDeviceState } from '@volant/shared/routes/linkRoutes';
import type { AssignmentLookup } from '@volant/domain/contract/source';
import type { Schema } from '@volant/shared/routes/schema';
import { devicesProofHolds, linkProof } from '../access/linkAccess.js';
import type { LinkAccess, LinkCallerIdentity } from '../access/linkAccess.js';
import { linkCaller } from '../access/linkCaller.js';
import type { WhoIsReader } from '../access/linkCaller.js';
import type { PageAccess, RemoteAccess } from '../access/pageAccess.js';
import type { LinkPeer } from '../db/link.js';
import type { EnvironmentClaimEvent } from '../transitions/claimStore.js';
import { OPERATION_REUSED, operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { failed, json, readJson } from '../routes/jsonReplies.js';

/** The operation a notice is recorded under, per sending environment and request ID. */
export const NOTICE_COMMAND = 'link-notice';

/** A link route's answer. */
export interface LinkReply {
  status: number;
  body: unknown;
}

export interface LinkRoutesDeps {
  access: LinkAccess;
  /** This environment's ID. */
  environment(): string;
  remote(): RemoteAccess;
  whois: WhoIsReader;
  /** The projects this environment manages now: those whose `managedBy` names it or is left out. */
  managed(): string[];
  /** The project of the source `name`, as settings name it; null for a source settings do not name. */
  sourceProject(name: string): string | null;
  operations: Operations;
  /** Reads the ticket's current assignment through the source that holds it and applies `apply` before the source's next read (`SourcesService.withAssignment`). */
  withAssignment<T>(url: string, apply: (name: string, lookup: Exclude<AssignmentLookup, { error: string }>) => T): Promise<{ value: T } | { error: string }>;
  /** Applies another environment's claim in one store transaction; `done` runs with its answer inside it. */
  claim(event: EnvironmentClaimEvent, done: (answer: NoticeAnswer) => void): NoticeAnswer;
  /** Records a notice's answer that no claim applied, in a transaction of its own. */
  transaction(fn: () => void): void;
  now(): number;
  /** The page's sign-ins, which a relayed pairing code and the device check read. */
  pageAccess(): Pick<PageAccess, 'pair' | 'liveDevices'>;
  /** `web.autoPair`: whether a paired environment gets a device pairing code. */
  autoPair(): boolean;
  /** This environment's pairing with the environment `environment`, or null. */
  peer(environment: string): LinkPeer | null;
}

/** Why two sides' protocols do not work together, naming the computer to update; null when they fit. */
export function incompatible(mine: Protocol, theirs: Protocol, theirMachine: string): string | null {
  const fit = protocolFit(mine, theirs);

  return fit === 'fits' ? null : fit === 'environment' ? `${theirMachine} runs an older Volant Code. Update Volant Code on ${theirMachine}.` : `${theirMachine} runs a newer Volant Code than this computer. Update Volant Code on this computer.`;
}

const refusal = (status: number, error: string, code?: string): LinkReply => ({ status, body: code === undefined ? { error } : { error, code } });

/** A machine's short name, the first label of its host, such as `laptop`. */
export const shortName = (host: string): string => host.split('.')[0] ?? host;

/**
 * The link routes. Each call is admitted by `linkCaller` before its body counts: through `tailscale serve`, from another machine of the
 * tailnet that Tailscale names. Pairing uses up a link code; the challenge answers only the machine a grant was given to; the notice and the
 * pairing code take the grant's token, and their sender is the grant's, never the message's; the device check takes the proof of a pairing
 * this environment holds, from that pairing's machine.
 */
export function linkRoutes(deps: LinkRoutesDeps): { answer(request: IncomingMessage, response: ServerResponse, path: string): void } {
  // A notice being applied, by its operation, so a repeat sent meanwhile shares its answer.
  const running = new Map<string, { input: string; reply: Promise<LinkReply> }>();

  const pair = (caller: LinkCallerIdentity, input: typeof LINK_PAIR.input extends Schema<infer T> ? T : never): LinkReply => {
    const own = deps.environment();
    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (input.manager !== undefined && input.manager !== own) {
      return refusal(409, `This is environment ${own}, not ${input.manager}. Check the project's managing environment on its General page in Settings.`);
    }

    if (input.environment === own) {
      return refusal(409, 'An environment does not pair with itself.');
    }

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    const projects = deps.access.use(input.code, caller.host);

    if (projects === null) {
      return refusal(403, 'That code is wrong or has expired. Take a new one from Pair an environment in Settings › Devices on the managing environment.', REFUSAL.wrongCode);
    }

    if (input.project !== undefined && !projects.includes(input.project)) {
      return refusal(403, `That code pairs this machine for ${projects.join(', ') || 'no project'}, not ${input.project}. Take a code that covers ${input.project}.`);
    }

    const { token, grant } = deps.access.grant(input.environment, caller, projects);

    return { status: 200, body: { environment: own, protocol: PROTOCOL, token, secret: grant.secret, projects } };
  };

  const challenge = (caller: LinkCallerIdentity, input: typeof LINK_CHALLENGE.input extends Schema<infer T> ? T : never): LinkReply => {
    const own = deps.environment();
    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (input.manager !== own) {
      return refusal(409, `This is environment ${own}, not ${input.manager}.`);
    }

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    const grant = deps.access.grantOf(input.environment, caller);

    if (grant === null) {
      return refusal(401, 'This environment holds no pairing with that environment from this machine. Pair again.', REFUSAL.linkRevoked);
    }

    return { status: 200, body: { protocol: PROTOCOL, proof: linkProof(grant.secret, { manager: own, sender: grant.sender, origin: `https://${caller.host}`, nonce: input.nonce, protocol: PROTOCOL }) } };
  };

  const notice = (caller: LinkCallerIdentity, input: NoticeInput): Promise<LinkReply> => {
    const grant = deps.access.holder(input.token, caller);

    if (grant === null) {
      return Promise.resolve(refusal(401, 'This environment no longer holds that pairing. Pair again.', REFUSAL.linkRevoked));
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (unfit !== null) {
      return Promise.resolve(refusal(409, unfit, REFUSAL.incompatible));
    }

    if (!grant.projects.includes(input.project)) {
      return Promise.resolve(refusal(403, `This machine's pairing with yours does not cover ${input.project}, so its notice was not taken. Pair again for ${input.project}.`));
    }

    // A repeat answers as the first did, whatever changed since; one with other details is refused.
    const { token: _token, protocol: _protocol, ...payload } = input;
    const key = operationKey(`environment:${grant.sender}`, NOTICE_COMMAND, input.requestId, payload);
    const id = `${key.actor}\n${key.opId}`;
    const earlier = running.get(id);

    if (earlier !== undefined) {
      return earlier.input === key.input ? earlier.reply : Promise.resolve(refusal(409, OPERATION_REUSED));
    }

    const answered = repeated<NoticeAnswer>(deps.operations, key);

    if (answered !== null) {
      return Promise.resolve(answered);
    }

    if (!deps.managed().includes(input.project)) {
      return Promise.resolve(refusal(409, `This machine does not manage ${input.project}, so it takes no notice of work started on ${input.project}'s tickets.`));
    }

    const sourceProject = deps.sourceProject(input.source);

    if (sourceProject !== null && sourceProject !== input.project) {
      return Promise.resolve(refusal(409, `This machine's source ${input.source} is in ${sourceProject}, not ${input.project}, so it takes no notice for it.`));
    }

    if (sourceProject === null) {
      return Promise.resolve(refusal(409, `This environment has no source named ${input.source}.`));
    }

    const recorded = (answer: NoticeAnswer): void => record(deps.operations, key, answer, deps.now());
    const work = deps
      .withAssignment(input.url, (name, lookup): NoticeAnswer => {
        if (name !== input.source || lookup.ticket.sourceKey !== input.sourceKey) {
          const answer: NoticeAnswer = { answer: 'refused', reason: `This environment holds ${input.url} under another source or key.` };

          deps.transaction(() => recorded(answer));
          return answer;
        }

        const { open: _open, ...ticket } = lookup.ticket;

        return deps.claim({ type: 'environment-claim', environment: grant.sender, machine: grant.machine, source: name, ...ticket, key: input.key, current: lookup.ticket.open ? lookup.assignmentKey : null }, recorded);
      })
      .then((result): LinkReply => ('error' in result ? refusal(503, `The ticket's assignment could not be read: ${result.error}`) : { status: 200, body: result.value }))
      .finally(() => running.delete(id));

    running.set(id, { input: key.input, reply: work });
    return work;
  };

  // A device pairing code for a device of the environment the grant was given to, which keeps it with the sign-in as `via`.
  const pairCode = (caller: LinkCallerIdentity, input: LinkPairCodeInput): LinkReply => {
    const own = deps.environment();
    const grant = deps.access.holder(input.token, caller);
    const here = shortName(caller.host);

    if (grant === null) {
      return refusal(401, 'This environment no longer holds that pairing. Pair again.', REFUSAL.linkRevoked);
    }

    if (input.manager !== own) {
      return refusal(409, `This is environment ${own}, not ${input.manager}.`);
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine) ?? (input.protocol.capabilities.includes('auto-pair') ? null : `${caller.machine} does not relay pairing codes. Update Volant Code on ${caller.machine}.`);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    if (!deps.autoPair()) {
      return refusal(403, `Auto pairing is off on ${here}. Add it with a code, or turn it on in Settings › Devices on ${here}.`, REFUSAL.autoPairOff);
    }

    const { code, expiresAt } = deps.pageAccess().pair(caller.host, { environment: grant.sender, device: input.device });

    return { status: 200, body: { code, expiresAt } };
  };

  // Whether each device an environment gave sign-ins through this one's relay for is on, off or gone in this environment's Devices.
  const devices = (caller: LinkCallerIdentity, input: LinkDevicesInput): LinkReply => {
    const own = deps.environment();
    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine) ?? (input.protocol.capabilities.includes('auto-pair') ? null : `${caller.machine} does not ask for relayed devices. Update Volant Code on ${caller.machine}.`);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    const peer = deps.peer(input.environment);

    if (peer === null) {
      return refusal(401, 'This environment holds no pairing with that environment.', REFUSAL.linkRevoked);
    }

    if (caller.machine !== new URL(peer.address).hostname) {
      return refusal(403, `This environment is paired with ${input.environment} at ${peer.address}, not at ${caller.machine}.`);
    }

    if (!devicesProofHolds(peer.secret, { issuer: input.environment, sender: own, origin: `https://${caller.host}`, devices: input.devices }, input.proof)) {
      return refusal(403, 'That proof does not hold for this pairing.');
    }

    // An expired sign-in no cookie can use is gone, though not yet trimmed.
    const listed = deps.pageAccess().liveDevices();

    return {
      status: 200,
      body: {
        devices: input.devices.map((id) => {
          const found = listed.filter((one) => one.id === id);
          const state: RelayedDeviceState = found.length === 0 ? 'gone' : found.some((one) => one.enabled) ? 'on' : 'off';

          return { id, state };
        }),
      },
    };
  };

  return {
    answer(request, response, path) {
      const route = [LINK_PAIR, LINK_CHALLENGE, LINK_NOTICE, LINK_PAIR_CODE, LINK_DEVICES].find((one) => one.path === path) ?? null;

      if (request.method !== 'POST' || route === null) {
        request.resume();
        json(response, 404, { error: 'not found' });
        return;
      }

      linkCaller(request.headers, request.socket.remoteAddress, deps.remote(), deps.whois)
        .then(async (caller): Promise<LinkReply> => {
          if ('refused' in caller) {
            request.resume();
            return refusal(403, caller.refused, REFUSAL.address);
          }

          if (!/^application\/json\b/.test(request.headers['content-type'] ?? '')) {
            request.resume();
            return refusal(415, 'Send JSON.');
          }

          const body = await readJson(request);

          if (route === LINK_PAIR) {
            const input = LINK_PAIR.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : pair(caller, input.value);
          }

          if (route === LINK_CHALLENGE) {
            const input = LINK_CHALLENGE.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : challenge(caller, input.value);
          }

          if (route === LINK_PAIR_CODE) {
            const input = LINK_PAIR_CODE.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : pairCode(caller, input.value);
          }

          if (route === LINK_DEVICES) {
            const input = LINK_DEVICES.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : devices(caller, input.value);
          }

          const input = LINK_NOTICE.input.parse(body);

          return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : notice(caller, input.value);
        })
        .then(
          (reply) => json(response, reply.status, reply.body),
          (error: unknown) => failed(response, error),
        );
    },
  };
}
