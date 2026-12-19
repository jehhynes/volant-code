import { describe, expect, it } from 'vitest';
import { config, setup, useServicesHome } from './servicesFixtures.js';

useServicesHome();

const CLOSED = '\n- `done`, only after your `review` report, when';

describe('a session work item', () => {
  it("resumes with a contract that offers review and done, closed until a review and today's done line after it", async () => {
    const { store, services, activity } = setup(config());

    expect(services.flow.send({ type: 'new-session', prompt: 'Fix the build', repoRoot: 'D:/git/widgets' }).refused).toBeNull();
    await activity.settled();

    const session = store.sessions.session('s1')!;
    const contract = services.reports.sessionContract(session);

    expect(contract).toContain(CLOSED);
    expect(contract).toContain('\n- `review --summary <text> [--prompt <prompt>]');
    store.work.setApproval({ workItemId: session.workItemId, prompt: null, summary: 'Fixed', draft: null, state: 'none', approved: false });
    expect(services.reports.sessionContract(session)).toContain('\n- `done`, when');
  });
});
