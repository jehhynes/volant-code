import { SETUP_SKIP, SETUP_START } from '@volant/shared/routes/setupRoutes';
import type { SetupMode } from '@volant/shared/routes/setupRoutes';
import { startSkillSession } from '../new-session/skillSession.js';
import type { SkillSessionDeps } from '../new-session/skillSession.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { SetupOffer } from './setupOffer.js';

/** The modes as the dialog and the skill name them. */
const MODES: Record<SetupMode, string> = { suggest: 'Suggest a setup for me', steps: 'Walk me through each step' };

/** Connect your process: starts setup, also after it was skipped or done, and skips the offer. */
export function setupRoutes(deps: SkillSessionDeps, offer: Pick<SetupOffer, 'end'>): RouteHandler[] {
  return [
    handleRoute(SETUP_START, async ({ opId, mode, ...choice }, { key }) => {
      const answer = startSkillSession(deps, key, { opId, skill: 'setup', title: 'Connect your process', message: `Mode: ${MODES[mode]}.`, choice });

      if (answer.status === 200) offer.end();
      return answer;
    }),
    handleRoute(SETUP_SKIP, async () => {
      offer.end();
      return { status: 200, body: { done: true } };
    }),
  ];
}
