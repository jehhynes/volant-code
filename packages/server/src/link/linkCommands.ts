// The page's local-only commands for the link between environments: a link code for another environment, the pairings this environment holds,
// pairing with an environment by its address and ending a pairing; and the page's request for a device pairing code from an environment this
// one is paired with.
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import type { RefusalCode } from '@volant/shared/routes/route';
import { LINK_CODE, LINK_FORGET_ENVIRONMENT, LINK_PAIR_AT, LINK_TAKE_MESSAGES, LINK_TAKE_WORK, LINKS } from '@volant/shared/routes/linkRoutes';
import type { LinksView } from '@volant/shared/routes/linkRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { LinkAccess } from '../access/linkAccess.js';
import type { RemoteAccess } from '../access/pageAccess.js';
import { pairingHost, REMOTE_OFF } from '../access/deviceRoutes.js';
import { deviceId } from '../access/pageAccess.js';
import type { LinkSender } from './linkSender.js';

export interface LinkCommandsDeps {
  access: LinkAccess;
  sender: Pick<LinkSender, 'pairAt' | 'forget' | 'paired' | 'pairCode' | 'takeMessages' | 'takeWork'>;
  remote(): RemoteAccess;
  /** Why this computer's page does not open at its tailnet name now; null when it does. */
  unserved?(): Promise<string | null>;
  /** The sign-in a page key's stream opened with, by its stored key; null for none. */
  signInOf(key: string): string | null;
  /** The machine name of the environment a sign-in here was relayed through, else its ID; null for a sign-in paired by hand. */
  relayedThrough(signIn: string): string | null;
}

export function linkCommands({ access, sender, remote, unserved = async () => null, signInOf, relayedThrough }: LinkCommandsDeps): RouteHandler[] {
  const links = (): RouteReply<LinksView> => ({ status: 200, body: { paired: sender.paired() } });

  return [
    handleRoute(LINK_CODE, async () => {
      const found = await pairingHost(remote(), unserved, REMOTE_OFF.replace('Pairing a device', 'Pairing an environment'));

      return 'error' in found ? { status: 409, body: found } : { status: 200, body: access.code(found.host) };
    }),
    handleRoute(LINKS, async () => links()),
    // The device is the page key's sign-in, by its ID in Devices, never one the page names. A relay goes one hop: a sign-in that was itself
    // relayed here collects no sign-ins elsewhere.
    handleRoute(PAGE_PAIR_CODE, async ({ environment }, { key }) => {
      const signIn = signInOf(key);

      if (signIn === null) {
        return { status: 409, body: { error: 'This page has no sign-in to pair through.' } };
      }

      const via = relayedThrough(signIn);

      if (via !== null) {
        return { status: 409, body: { error: `This page signed in here through ${via}. Open Volant Code on ${via}'s page, or pair this device here with a code.` } };
      }

      const answer = await sender.pairCode(environment, deviceId(signIn));

      return 'error' in answer ? { status: 409, body: { error: answer.error, ...(answer.refusal === undefined ? {} : { code: answer.refusal as RefusalCode }) } } : { status: 200, body: { code: answer.code } };
    }),
    handleRoute(LINK_PAIR_AT, async ({ address, code, manager }) => {
      const refused = await sender.pairAt(address, code, manager);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
    handleRoute(LINK_TAKE_MESSAGES, async ({ environment, on }) => {
      const refused = sender.takeMessages(environment, on);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
    handleRoute(LINK_TAKE_WORK, async ({ environment, on }) => {
      const refused = sender.takeWork(environment, on);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
    handleRoute(LINK_FORGET_ENVIRONMENT, async ({ environment }) => {
      const refused = await sender.forget(environment);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
  ];
}
