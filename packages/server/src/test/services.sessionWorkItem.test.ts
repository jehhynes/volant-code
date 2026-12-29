import { describe, expect, it } from 'vitest';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { config, heldStatuses, setup, useServicesHome } from './servicesFixtures.js';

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
    // The resume, and Codex's reinjection, which read this contract, ask its task session to name itself again.
    expect(contract).toContain('\n- `title <title>`, at the start of your first turn');
    store.work.setApproval({ workItemId: session.workItemId, prompt: null, caption: null, summary: 'Fixed', draft: null, state: 'none', approved: false, sessionId: null, sending: null });
    expect(services.reports.sessionContract(session)).toContain('\n- `done`, when');
  });

  it("stores an approved review's prompt and has the conversation type it, refusing Approve when the session's harness or input cannot take it", async () => {
    const { services, activity, store } = setup(config());
    const statuses: Record<string, HarnessStatus> = {};
    const dispatched: string[] = [];
    let typing: string | null = null;

    heldStatuses(services, statuses);
    services.flow.setConversationReader({ read: () => {}, catchUp: () => null, dispatch: (id) => void dispatched.push(id), refusesTyped: () => typing });
    services.flow.send({ type: 'new-session', prompt: 'Fix the build', repoRoot: 'D:/git/widgets' });
    await activity.settled();
    services.flow.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
    expect(services.flow.send({ type: 'report', sessionId: 's1', report: { kind: 'review', prompt: '/publish', caption: null, summary: 'Ready', report: null } }).refused).toBeNull();
    services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });

    // The conversation's input cannot type now.
    typing = 'Claude Code is not ready for input.';
    expect(services.flow.send({ type: 'approve', workItemId: 1 }).refused).toBe('The session that reported this review cannot receive a message now: Claude Code is not ready for input. Send the prompt in a reply, or select "Mark done".');
    typing = null;

    // An ended session resumes for the prompt, which its harness's status refuses while it is not installed.
    services.flow.send({ type: 'stop-succeeded', sessionId: 's1', reason: 'release' });
    expect(store.sessions.session('s1')?.state).toBe('ended');
    statuses['claude'] = 'not-found';
    expect(services.flow.send({ type: 'approve', workItemId: 1 }).refused).toBe('The session that reported this review cannot receive a message now: Claude is not installed. Send the prompt in a reply, or select "Mark done".');
    expect(store.work.approval(1)).toMatchObject({ sending: null });
    await activity.settled();
    expect(dispatched).toEqual([]);

    statuses['claude'] = 'ready';
    expect(services.flow.send({ type: 'approve', workItemId: 1 }).refused).toBeNull();
    await activity.settled();
    expect(dispatched).toEqual([store.work.approval(1)!.sending]);
    expect(store.conversations.message(dispatched[0]!)).toMatchObject({ sessionId: 's1', text: '/publish', delivery: 'open' });
    expect(store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'approve', refused: null, fact: { type: 'approved' } });

    // A send its conversation reports undelivered shows on the work item.
    services.flow.send({ type: 'prompt-unsent', workItemId: 1, sessionId: 's1', messageId: dispatched[0]!, delivery: 'not-sent', error: 'Session ended.' });
    expect(store.work.workItem(1)).toMatchObject({ status: 'in-review', error: expect.stringContaining('The approved prompt did not reach the session: Session ended.') });
    services.stop();
  });
});
