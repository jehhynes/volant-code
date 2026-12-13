// The page's local-only commands for the link between environments: a link code for another environment, the links this environment holds and
// gave, ending another environment's grant, pairing with or forgetting the environment that manages a project, and pairing with or forgetting
// an environment by its address; and the page's request for a device pairing code from an environment this one holds a pairing with.
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import type { RefusalCode } from '@volant/shared/routes/route';
import { LINK_CODE, LINK_FORGET, LINK_FORGET_ENVIRONMENT, LINK_PAIR_AT, LINK_PAIR_WITH, LINK_REVOKE, LINKS } from '@volant/shared/routes/linkRoutes';
import type { LinksView } from '@volant/shared/routes/linkRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { LinkAccess } from '../access/linkAccess.js';
import type { RemoteAccess } from '../access/pageAccess.js';
import { REMOTE_OFF } from '../access/deviceRoutes.js';
import { deviceId } from '../access/pageAccess.js';
import type { LinkSender } from './linkSender.js';

export interface LinkCommandsDeps {
  access: LinkAccess;
  sender: Pick<LinkSender, 'pair' | 'forget' | 'view' | 'pairAt' | 'forgetEnvironment' | 'paired' | 'pairCode'>;
  remote(): RemoteAccess;
  /** The projects this environment manages now. */
  managed(): string[];
  /** The sign-in a page key's stream opened with, by its stored key; null for none. */
  signInOf(key: string): string | null;
}

export function linkCommands({ access, sender, remote, managed, signInOf }: LinkCommandsDeps): RouteHandler[] {
  const links = (): RouteReply<LinksView> => ({
    status: 200,
    body: {
      grants: access.grants().map(({ sender: environment, machine, login, projects, createdAt, usedAt }) => ({ environment, machine, login, projects, createdAt, usedAt })),
      peers: sender.view(),
      paired: sender.paired(),
    },
  });

  return [
    handleRoute(LINK_CODE, async () => {
      const allowed = remote();
      const host = allowed.hosts[0];
      const projects = managed();

      if (host === undefined || allowed.logins.length === 0) {
        return { status: 409, body: { error: REMOTE_OFF.replace('Pairing a device', 'Pairing an environment') } };
      }

      return { status: 200, body: access.code(host, projects) };
    }),
    handleRoute(LINKS, async () => links()),
    handleRoute(LINK_REVOKE, async ({ environment }) => (access.revoke(environment) ? { status: 200, body: { revoked: 1 } } : { status: 404, body: { error: `No environment ${environment} is paired with this one.` } })),
    handleRoute(LINK_PAIR_WITH, async ({ project, code }) => {
      const refused = await sender.pair(project, code);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
    handleRoute(LINK_FORGET, async ({ project }) => {
      const refused = sender.forget(project);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
    // The device is the page key's sign-in, by its ID in Devices, never one the page names.
    handleRoute(PAGE_PAIR_CODE, async ({ environment }, { key }) => {
      const signIn = signInOf(key);

      if (signIn === null) {
        return { status: 409, body: { error: 'This page has no sign-in to pair through.' } };
      }

      const answer = await sender.pairCode(environment, deviceId(signIn));

      return 'error' in answer ? { status: 409, body: { error: answer.error, ...(answer.refusal === undefined ? {} : { code: answer.refusal as RefusalCode }) } } : { status: 200, body: { code: answer.code } };
    }),
    handleRoute(LINK_PAIR_AT, async ({ address, code }) => {
      const refused = await sender.pairAt(address, code);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
    handleRoute(LINK_FORGET_ENVIRONMENT, async ({ environment }) => {
      const refused = sender.forgetEnvironment(environment);

      return refused === null ? links() : { status: 409, body: { error: refused } };
    }),
  ];
}
