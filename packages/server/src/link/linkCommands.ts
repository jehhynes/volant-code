// The page's local-only commands for the link between environments: a link code for another environment, the links this environment holds and
// gave, ending another environment's grant, and pairing with or forgetting the environment that manages a project.
import { LINK_CODE, LINK_FORGET, LINK_PAIR_WITH, LINK_REVOKE, LINKS } from '@volant/shared/routes/linkRoutes';
import type { LinksView } from '@volant/shared/routes/linkRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { LinkAccess } from '../access/linkAccess.js';
import type { RemoteAccess } from '../access/pageAccess.js';
import { REMOTE_OFF } from '../access/deviceRoutes.js';
import type { LinkSender } from './linkSender.js';

export interface LinkCommandsDeps {
  access: LinkAccess;
  sender: Pick<LinkSender, 'pair' | 'forget' | 'view'>;
  remote(): RemoteAccess;
  /** The projects this environment manages now. */
  managed(): string[];
}

export function linkCommands({ access, sender, remote, managed }: LinkCommandsDeps): RouteHandler[] {
  const links = (): RouteReply<LinksView> => ({
    status: 200,
    body: {
      grants: access.grants().map(({ sender: environment, machine, login, projects, createdAt, usedAt }) => ({ environment, machine, login, projects, createdAt, usedAt })),
      peers: sender.view(),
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

      return projects.length === 0 ? { status: 409, body: { error: 'This environment manages no project, so no other environment sends it notices.' } } : { status: 200, body: access.code(host, projects) };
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
  ];
}
