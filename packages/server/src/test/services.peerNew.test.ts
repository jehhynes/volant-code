import { describe, expect, it } from 'vitest';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { config, heldStatuses, setup, useServicesHome } from './servicesFixtures.js';

useServicesHome();

// A paired environment's `session new`, as `/v1/link/session-new` hands it to this environment: made through the flow, its folder checked by
// `remoteNewFolder` (folders.test.ts) and its pairing by the link (link.test.ts).
const NEW = { project: 'p', from: { session: 's-9', harness: 'Claude', title: 'Port the importer' }, harness: 'claude', text: 'Run the Linux build.\nThen report.' };

describe("a paired environment's session making a work item here", () => {
  it('makes a session work item in the project and folder, starts its session with the line naming the maker, and records the maker', async () => {
    const { store, services, activity } = setup(config());

    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', { ...NEW, folder: 'D:/git/widgets' })).toEqual({ outcome: 'made', session: 's1', harness: 'Claude', title: 'Run the Linux build' });
    await activity.settled();

    const session = store.sessions.session('s1')!;
    const item = store.work.workItem(session.workItemId)!;

    expect(session).toMatchObject({ kind: 'task', harness: 'claude', cwd: 'D:/git/widgets' });
    expect(store.work.ticket(item.ticketId)).toMatchObject({ project: 'p', title: 'Run the Linux build' });
    expect(item.taskPrompt).toBe('[from Claude session s-9 on laptop · Port the importer]\nRun the Linux build.\nThen report.');
    // The two sessions may message each other without the operator's Allow; this side records the made session's right.
    expect(store.conversations.mayReply('s1', 'env-laptop', 's-9')).toBe(true);
    expect(store.conversations.mayReply('s1', 'env-laptop', 's-8')).toBe(false);

    const events = store.ticketHistory(item.ticketId)!.events;

    expect(events.find((one) => one.type === 'new-session')).toMatchObject({ actor: 'session', refused: null, fact: { type: 'session-opened', by: 'Claude session s-9 on laptop (Port the importer)' } });
    expect(events.find((one) => one.type === 'session-messaged')).toMatchObject({ fact: { other: 'Claude session s-9 on laptop', title: 'Port the importer' } });
    services.stop();
  });

  it('keeps a title given, and goes to the first repository when no folder is named', async () => {
    const { store, services, activity } = setup(config());

    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', { ...NEW, title: 'Linux build' })).toMatchObject({ outcome: 'made', title: 'Linux build' });
    await activity.settled();
    expect(store.sessions.session('s1')).toMatchObject({ cwd: 'D:/git/app' });
    services.stop();
  });

  it('refuses a harness this environment does not offer, or one not Ready, and a folder the project does not allow, making nothing', async () => {
    const statuses: Record<string, HarnessStatus> = {};
    const { store, services } = setup(config(), undefined, undefined, undefined, {}, { remoteFolder: (project) => ({ refused: `D:/elsewhere is not a repository of project ${project} on this environment, or a worktree of one of its open work items.` }) });

    heldStatuses(services, statuses);
    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', { ...NEW, harness: 'cursor' })).toEqual({ refused: expect.stringMatching(/^This environment has no harness cursor; it offers .*claude/) });
    statuses['claude'] = 'not-found';
    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', NEW)).toEqual({ refused: expect.stringMatching(/^Claude is not installed\. This environment offers .*claude/) });
    statuses['claude'] = 'ready';
    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', { ...NEW, folder: 'D:/elsewhere' })).toEqual({ refused: 'D:/elsewhere is not a repository of project p on this environment, or a worktree of one of its open work items.' });
    expect(store.work.workItems(10)).toEqual([]);
    services.stop();
  });

  it('answers blocked when the work item is made but its session cannot start, recording the maker and allowing no replies', async () => {
    // A Ready harness with no model chosen: the flow makes the work item, then fails its start.
    const { store, services, activity } = setup(config({ harnesses: { claude: { model: '' } } }));

    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', NEW)).toEqual({ outcome: 'blocked', title: 'Run the Linux build', reason: expect.stringMatching(/^No model is chosen/) });
    await activity.settled();

    const [item] = store.work.workItems(10);

    expect(item).toMatchObject({ status: 'failed' });
    expect(store.sessions.session('s1')).toBeNull();
    expect(store.conversations.mayReply('s1', 'env-laptop', 's-9')).toBe(false);

    const events = store.ticketHistory(item!.ticketId)!.events;

    expect(events.find((one) => one.type === 'new-session')).toMatchObject({ actor: 'session', refused: null, fact: { type: 'session-opened', by: 'Claude session s-9 on laptop (Port the importer)' } });
    expect(events.some((one) => one.type === 'session-messaged')).toBe(false);
    services.stop();
  });

  it('starts at once with every concurrency slot taken, as `session new` does here', async () => {
    const { store, services, activity } = setup(config({ concurrency: 1 }));

    services.flow.send({ type: 'new-session', prompt: 'Fix the build', repoRoot: 'D:/git/widgets' });
    await activity.settled();
    expect(store.sessions.session('s1')).not.toBeNull();

    expect(services.sessionCommands.peerNew('env-laptop', 'laptop', NEW)).toMatchObject({ outcome: 'made', session: 's2' });
    await activity.settled();
    expect(store.work.workItem(store.sessions.session('s2')!.workItemId)!.status).toBe('running');
    services.stop();
  });
});
