// The answering side of the link between environments (docs/multi-environment.md § The link between servers): another environment pairs with
// this one, asks it to prove the pairing's secret, sends it notices, each a claim from that environment, asks it for a device's pairing code,
// asks which devices it relayed are still on, asks it to install a plugin release it pins, sends its plugins' messages, lists and messages its sessions for its own sessions,
// and tells it the pairing ended.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@volant/shared/routes/route';
import { PROTOCOL, protocolFit } from '@volant/shared/routes/pageRoutes';
import type { Protocol } from '@volant/shared/routes/pageRoutes';
import { LINK_CHALLENGE, LINK_DEVICES, LINK_FORGET, LINK_NOTICE, LINK_PAIR, LINK_PAIR_CODE, LINK_PLUGIN_INSTALL, LINK_PLUGIN_MESSAGE, LINK_SESSION_LIST, LINK_SESSION_MESSAGE, LINK_SESSION_NEW } from '@volant/shared/routes/linkRoutes';
import type { LinkDevicesInput, LinkForgetInput, LinkPairCodeInput, LinkPairInput, LinkPluginInstallInput, LinkPluginMessageInput, LinkReleasePin, LinkSessionLine, LinkSessionListInput, LinkSessionMessageAnswer, LinkSessionMessageInput, LinkSessionNewAnswer, LinkSessionNewInput, NoticeAnswer, NoticeInput, RelayedDeviceState } from '@volant/shared/routes/linkRoutes';
import type { AssignmentLookup } from '@volant/domain/contract/source';
import type { Schema } from '@volant/shared/routes/schema';
import { linkProof, otherMachine } from '../access/linkAccess.js';
import type { LinkAccess, LinkCallerIdentity } from '../access/linkAccess.js';
import { linkCaller } from '../access/linkCaller.js';
import type { WhoIsReader } from '../access/linkCaller.js';
import type { PageAccess, RemoteAccess } from '../access/pageAccess.js';
import type { LinkPair } from '../db/link.js';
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
  /** The pairings changed, so the page's notices are built again. */
  changed(): void;
  /** Another environment paired by this one's link code, so the page showing that code closes it. */
  paired(environment: string): void;
  /** Installs pin `release` of plugin `id` where this environment's settings.json pins it from that repository (`PluginReleases.installPin`). */
  installPlugin(id: string, release: LinkReleasePin): Promise<{ done: boolean; message: string }>;
  /** Gives plugin `id` here a message from the same plugin on `machine` (`PluginHost.receive`); whether it runs here and takes messages. */
  pluginMessage(id: string, machine: string, data: unknown): boolean;
  /** The live sessions here that a session of project `project` on another environment may message (`SessionCommands.peerList`), or why none. */
  sessionList(project: string): { sessions: LinkSessionLine[] } | { refused: string };
  /** Delivers a message from session `input.from` of the paired environment `peer` on `machine` (`SessionCommands.peerMessage`), or why not. */
  sessionMessage(peer: string, machine: string, input: Omit<LinkSessionMessageInput, 'token' | 'protocol'>): LinkSessionMessageAnswer | { refused: string };
  /** Makes a session work item for session `input.from` of the paired environment `peer` on `machine` (`SessionCommands.peerNew`), or why not. */
  sessionNew(peer: string, machine: string, input: Omit<LinkSessionNewInput, 'token' | 'protocol'>): LinkSessionNewAnswer | { refused: string };
  /** How sessions here name the paired environment `peer`'s machine, so a reply to `<machine>:<session>` finds it (`LinkSender.machineName`). */
  machineName(peer: string): string;
  log(line: string): void;
}

/** Why two sides' protocols do not work together, naming the computer to update; null when they fit. */
export function incompatible(mine: Protocol, theirs: Protocol, theirMachine: string): string | null {
  const fit = protocolFit(mine, theirs);

  return fit === 'fits' ? null : fit === 'environment' ? older(theirMachine) : `${theirMachine} runs a newer Volant Code than this computer. Update Volant Code on this computer.`;
}

const refusal = (status: number, error: string, code?: string): LinkReply => ({ status, body: code === undefined ? { error } : { error, code } });

/** Why a token is refused: the pairing it held is gone here, so the caller drops its own row. */
const REVOKED = refusal(401, 'This environment no longer holds that pairing. Pair again.', REFUSAL.linkRevoked);

/** Why an older build's pairing request is refused. */
export const older = (machine: string): string => `${machine} runs an older Volant Code. Update Volant Code on ${machine}.`;

/** A machine's short name, the first label of its host, such as `laptop`. */
export const shortName = (host: string): string => host.split('.')[0] ?? host;

/**
 * The link routes. Each call is admitted by `linkCaller` before its body counts: through `tailscale serve`, from another machine of the
 * tailnet that Tailscale names. Pairing uses up a link code; the challenge answers only the machine a pairing was made with; the notice, the
 * pairing code, the device check, a plugin's message, the session list, message and new work item and the forget take the pairing's token from that machine, and their sender is the pairing's, never the
 * message's.
 */
export function linkRoutes(deps: LinkRoutesDeps): { answer(request: IncomingMessage, response: ServerResponse, path: string): void } {
  // A notice being applied, by its operation, so a repeat sent meanwhile shares its answer.
  const running = new Map<string, { input: string; reply: Promise<LinkReply> }>();

  /** The pairing a token holds from the caller's machine, or the refusal to answer. */
  const held = (token: string, caller: LinkCallerIdentity): LinkPair | LinkReply => {
    const pair = deps.access.holding(token, caller);

    return pair === null ? REVOKED : 'refused' in pair ? refusal(403, pair.refused) : pair;
  };

  const pair = (caller: LinkCallerIdentity, input: LinkPairInput): LinkReply => {
    const own = deps.environment();

    // The expected peer is checked before the code is used, so a wrong one leaves the code usable.
    if (input.manager !== undefined && input.manager !== own) {
      return refusal(409, `This is environment ${own}, not ${input.manager}.`);
    }

    if (input.environment === own) {
      return refusal(409, 'An environment does not pair with itself.');
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine) ?? (input.token === undefined || !input.protocol.capabilities.includes('pair-both') ? older(caller.machine) : null);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    if (!deps.access.use(input.code, caller.host)) {
      return refusal(403, 'That code is wrong or has expired. Take a new one from Pair an environment… in Settings › Devices on the other environment.', REFUSAL.wrongCode);
    }

    const { token, secret } = deps.access.pair(input.environment, caller, input.token!);

    deps.changed();
    deps.paired(input.environment);
    return { status: 200, body: { environment: own, protocol: PROTOCOL, token, secret } };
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

    const found = deps.access.pairing(input.environment);

    if (found === null) {
      return refusal(401, 'This environment holds no pairing with that environment. Pair again.', REFUSAL.linkRevoked);
    }

    if (found.machine !== caller.machine) {
      return refusal(403, otherMachine(found, caller));
    }

    return { status: 200, body: { protocol: PROTOCOL, proof: linkProof(found.secret, { manager: own, sender: found.peer, origin: `https://${caller.host}`, nonce: input.nonce, protocol: PROTOCOL }) } };
  };

  const notice = (caller: LinkCallerIdentity, input: NoticeInput): Promise<LinkReply> => {
    const pairing = held(input.token, caller);

    if (!('peer' in pairing)) {
      return Promise.resolve(pairing);
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (unfit !== null) {
      return Promise.resolve(refusal(409, unfit, REFUSAL.incompatible));
    }

    // A repeat answers as the first did, whatever changed since; one with other details is refused.
    const { token: _token, protocol: _protocol, ...payload } = input;
    const key = operationKey(`environment:${pairing.peer}`, NOTICE_COMMAND, input.requestId, payload);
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

        return deps.claim({ type: 'environment-claim', environment: pairing.peer, machine: pairing.machine, source: name, ...ticket, key: input.key, current: lookup.ticket.open ? lookup.assignmentKey : null }, recorded);
      })
      .then((result): LinkReply => ('error' in result ? refusal(503, `The ticket's assignment could not be read: ${result.error}`) : { status: 200, body: result.value }))
      .finally(() => running.delete(id));

    running.set(id, { input: key.input, reply: work });
    return work;
  };

  // A device pairing code for a device of the paired environment, which keeps it with the sign-in as `via`.
  const pairCode = (caller: LinkCallerIdentity, input: LinkPairCodeInput): LinkReply => {
    const own = deps.environment();
    const pairing = held(input.token, caller);
    const here = shortName(caller.host);

    if (!('peer' in pairing)) {
      return pairing;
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

    const { code, expiresAt } = deps.pageAccess().pair(caller.host, { environment: pairing.peer, device: input.device });

    return { status: 200, body: { code, expiresAt } };
  };

  // Whether each device the paired environment gave sign-ins through this one's relay for is on, off or gone in this environment's Devices.
  const devices = (caller: LinkCallerIdentity, input: LinkDevicesInput): LinkReply => {
    const pairing = held(input.token, caller);

    if (!('peer' in pairing)) {
      return pairing;
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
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

  // The paired environment installed a plugin release and asks this one to install the same pin; what this one installs is its own settings' decision.
  const pluginInstall = async (caller: LinkCallerIdentity, input: LinkPluginInstallInput): Promise<LinkReply> => {
    const pairing = held(input.token, caller);

    if (!('peer' in pairing)) {
      return pairing;
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    const installed = await deps.installPlugin(input.id, input.release);

    deps.log(`link: ${caller.machine} asked to install ${input.id} ${input.release.tag} here: ${installed.message}`);
    return { status: 200, body: installed };
  };

  // Both sides' operators turned the plugin on, which is what lets it hear the other.
  const pluginMessage = (caller: LinkCallerIdentity, input: LinkPluginMessageInput): LinkReply => {
    const pairing = held(input.token, caller);

    if (!('peer' in pairing)) {
      return pairing;
    }

    const unfit = incompatible(PROTOCOL, input.protocol, caller.machine);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    return deps.pluginMessage(input.id, deps.machineName(pairing.peer), input.data) ? { status: 200, body: { taken: true } } : refusal(409, `The plugin ${input.id} is not on, or takes no messages, on ${shortName(caller.host)}.`);
  };

  /**
   * The pairing a session list or message (`messages`) or a new work item (`work`) comes through, once its caller names the capability and this
   * environment's operator let that pairing's sessions do it here; or the refusal to answer.
   */
  const sessionsMay = (caller: LinkCallerIdentity, token: string, protocol: Protocol, what: 'messages' | 'work'): LinkPair | LinkReply => {
    const pairing = held(token, caller);

    if (!('peer' in pairing)) {
      return pairing;
    }

    const there = shortName(caller.machine);
    const [capability, doing] = what === 'messages' ? ['session-message', 'message sessions'] : ['session-new', 'start work items'];
    const unfit = incompatible(PROTOCOL, protocol, caller.machine) ?? (protocol.capabilities.includes(capability) ? null : `${there} does not ${doing} on other environments. Update Volant Code on ${there}.`);

    if (unfit !== null) {
      return refusal(409, unfit, REFUSAL.incompatible);
    }

    if (!(what === 'messages' ? pairing.takesMessages : pairing.takesWork)) {
      const here = shortName(caller.host);

      return refusal(403, `Sessions on ${shortName(pairing.machine)} may not ${doing} on ${here}. Turn it on for ${shortName(pairing.machine)} in Settings › Devices on ${here}.`);
    }

    return pairing;
  };

  const sessionList = (caller: LinkCallerIdentity, input: LinkSessionListInput): LinkReply => {
    const pairing = sessionsMay(caller, input.token, input.protocol, 'messages');

    if (!('peer' in pairing)) {
      return pairing;
    }

    const listed = deps.sessionList(input.project);

    return 'refused' in listed ? refusal(409, listed.refused) : { status: 200, body: listed };
  };

  const sessionMessage = (caller: LinkCallerIdentity, input: LinkSessionMessageInput): LinkReply => {
    const pairing = sessionsMay(caller, input.token, input.protocol, 'messages');

    if (!('peer' in pairing)) {
      return pairing;
    }

    const { token: _token, protocol: _protocol, ...message } = input;
    const answer = deps.sessionMessage(pairing.peer, deps.machineName(pairing.peer), message);

    return 'refused' in answer ? refusal(409, answer.refused) : { status: 200, body: answer };
  };

  const sessionNew = (caller: LinkCallerIdentity, input: LinkSessionNewInput): LinkReply => {
    const pairing = sessionsMay(caller, input.token, input.protocol, 'work');

    if (!('peer' in pairing)) {
      return pairing;
    }

    const { token: _token, protocol: _protocol, ...request } = input;
    const answer = deps.sessionNew(pairing.peer, deps.machineName(pairing.peer), request);

    deps.log(`link: ${caller.machine}'s session ${input.from.session} asked for a work item here: ${'refused' in answer ? `refused, ${answer.refused}` : answer.outcome}`);
    return 'refused' in answer ? refusal(409, answer.refused) : { status: 200, body: answer };
  };

  // The other side ended the pairing: this side drops its own row, by the token and the calling machine together, and changes nothing else.
  const forget = (caller: LinkCallerIdentity, input: LinkForgetInput): LinkReply => {
    const pairing = held(input.token, caller);

    if (!('peer' in pairing)) {
      return pairing;
    }

    deps.access.forgetHeld(input.token, caller);

    deps.changed();
    return { status: 200, body: { forgotten: true } };
  };

  return {
    answer(request, response, path) {
      const route = [LINK_PAIR, LINK_CHALLENGE, LINK_NOTICE, LINK_PAIR_CODE, LINK_DEVICES, LINK_FORGET, LINK_PLUGIN_INSTALL, LINK_PLUGIN_MESSAGE, LINK_SESSION_LIST, LINK_SESSION_MESSAGE, LINK_SESSION_NEW].find((one) => one.path === path) ?? null;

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

          if (route === LINK_FORGET) {
            const input = LINK_FORGET.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : forget(caller, input.value);
          }

          if (route === LINK_PLUGIN_INSTALL) {
            const input = LINK_PLUGIN_INSTALL.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : pluginInstall(caller, input.value);
          }

          if (route === LINK_PLUGIN_MESSAGE) {
            const input = LINK_PLUGIN_MESSAGE.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : pluginMessage(caller, input.value);
          }

          if (route === LINK_SESSION_LIST) {
            const input = LINK_SESSION_LIST.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : sessionList(caller, input.value);
          }

          if (route === LINK_SESSION_MESSAGE) {
            const input = LINK_SESSION_MESSAGE.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : sessionMessage(caller, input.value);
          }

          if (route === LINK_SESSION_NEW) {
            const input = LINK_SESSION_NEW.input.parse(body);

            return 'error' in input ? refusal(400, input.error, REFUSAL.invalidInput) : sessionNew(caller, input.value);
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
