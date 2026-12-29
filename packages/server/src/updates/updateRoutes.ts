import { t } from '@volant/shared/language/serverTexts';
import { UPDATE_CHECK, UPDATE_INSTALL } from '@volant/shared/routes/updateRoutes';
import type { Activity } from '../activity.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { Updates } from './updates.js';

const sourceBuild = () => ({ status: 409 as const, body: { error: t('app.update.fromSource.error') } });

/** Check now, and Update; `updates` is null for a server built from source. An update counts as a running operation, so the restart onto it waits for its end. */
export function updateRoutes(updates: Updates | null, activity: Pick<Activity, 'run'>): RouteHandler[] {
  return [
    handleRoute(UPDATE_CHECK, async () => (updates === null ? sourceBuild() : { status: 200, body: await updates.check() })),
    handleRoute(UPDATE_INSTALL, async ({ version }) => {
      if (updates === null) return sourceBuild();

      const failed = await activity.run('an update is being installed', () => updates.install(version));

      return failed === null ? { status: 200, body: { installed: version } } : { status: 409, body: { error: failed } };
    }),
  ];
}
