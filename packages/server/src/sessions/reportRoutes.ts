import type { HarnessKind } from '@volant/domain/contract/harness';
import type { ReportTool } from '@volant/domain/reports/reports';
import type { SessionQueries } from '../db/sessions.js';
import type { Registry } from '@volant/shared/registry';
import type { Activity } from '../activity.js';
import { reportRoute, SESSION_START } from '@volant/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { ReportService } from './reportService.js';
import { sessionOpsOf } from './sessionOps.js';

/** What a session report is, as a restart onto a new build names it while it waits. */
const REPORTING = 'a session report is being handled';

export interface ReportRoutesDeps {
  reports: Pick<ReportService, 'report' | 'refuse'>;
  tools: Registry<ReportTool>;
  activity: Pick<Activity, 'run'>;
  sessions: Pick<SessionQueries, 'sessionByNativeId'>;
  harnesses: Pick<Registry<Pick<HarnessKind, 'session'>>, 'get'>;
}

/**
 * Sessions' reports on the control port, refused while the server pauses for a restart, where a report the server cannot read is recorded
 * refused for the session it names; and Codex's session-start hook, which says a client resumed a thread.
 */
export function reportRoutes({ reports, tools, activity, sessions, harnesses }: ReportRoutesDeps): RouteHandler[] {
  return [
    handleRoute(
      reportRoute(tools),
      async ({ report, environment, credential }) => {
        const { refused } = await activity.run(REPORTING, () => reports.report(report, environment, credential));

        return refused === null ? { status: 200, body: { recorded: true as const } } : { status: 409, body: { error: refused } };
      },
      (body, error) => {
        const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};

        if (typeof fields['sessionId'] === 'string') reports.refuse(fields['sessionId'], fields, error);
      },
    ),
    handleRoute(SESSION_START, async ({ nativeSessionId }) => {
      const session = sessions.sessionByNativeId(nativeSessionId);

      if (session !== null) {
        sessionOpsOf(harnesses, session).resumedElsewhere?.();
      }

      return { status: 200, body: { followed: session !== null } };
    }),
  ];
}
