import { UPDATE_CHECK, UPDATE_INSTALL } from '@volant/shared/routes/updateRoutes';
import type { Activity } from '../activity.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { Updates } from './updates.js';

const SOURCE_BUILD = { status: 409 as const, body: { error: 'This server was built from source. Update it from its repository.' } };

/** Check now, and Update; `updates` is null for a server built from source. An update counts as a running operation, so the restart onto it waits for its end. */
export function updateRoutes(updates: Updates | null, activity: Pick<Activity, 'run'>): RouteHandler[] {
  return [
    handleRoute(UPDATE_CHECK, async () => (updates === null ? SOURCE_BUILD : { status: 200, body: await updates.check() })),
    handleRoute(UPDATE_INSTALL, async ({ version }) => {
      if (updates === null) return SOURCE_BUILD;

      const failed = await activity.run('an update is being installed', () => updates.install(version));

      return failed === null ? { status: 200, body: { installed: version } } : { status: 409, body: { error: failed } };
    }),
  ];
}
