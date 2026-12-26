import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAKE_MS } from '../lifecycle/minuteTimer.js';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { legacyPrompt, sendLegacyPrompt } from './legacyPrompt.js';
import { home, useServicesHome, T0, config, fakeRunner, heldStatuses, setup } from './servicesFixtures.js';

useServicesHome();

/** Services whose Claude runs `codeMode`, a runner that records each start, with each harness's status the test sets in `statuses`. */
function withStatuses(statuses: Record<string, HarnessStatus>) {
  const codeMode = fakeRunner();
  const h = setup(config({ concurrency: 2 }), () => T0, { codeMode });

  heldStatuses(h.services, statuses);
  return { ...h, codeMode, waits: (id: number) => h.services.snapshot().workItems.find((one) => one.id === id)?.waits };
}

describe("a start's harness status", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses a New session in a harness that is not installed, and none of its starts reaches the harness', async () => {
    const h = withStatuses({ claude: 'not-found' });

    expect(h.services.flow.send({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'claude', prompt: 'Hello' }).refused).toBe('Claude is not installed.');
    await h.activity.settled();

    expect(h.store.work.workItem(1)).toBeNull();
    expect(h.codeMode.starts).toEqual([]);
  });

  it('refuses a New session in this work item in a harness that is not installed', async () => {
    const statuses: Record<string, HarnessStatus> = {};
    const h = withStatuses(statuses);

    h.services.flow.send({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'claude', prompt: 'Hello' });
    await h.activity.settled();
    h.services.flow.send({ type: 'stop', workItemId: 1 });
    await h.activity.settled();

    statuses['claude'] = 'not-found';
    expect(h.services.flow.send({ type: 'item-session', workItemId: 1, prompt: 'Again', harness: 'claude' }).refused).toBe('Claude is not installed.');
    await h.activity.settled();
    expect(h.codeMode.starts).toEqual(['s1']);
  });

  it('fails a New session admitted while its harness was Checking when it is still Checking at the start, without starting it', async () => {
    const h = withStatuses({ claude: 'checking' });

    expect(h.services.flow.send({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'claude', prompt: 'Hello' }).refused).toBeNull();
    await h.activity.settled();

    expect(h.store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Checking Claude.' });
    expect(h.codeMode.starts).toEqual([]);
  });

  it('keeps a queued start in a signed-out harness waiting with the reason, and starts it once when the harness is Ready', async () => {
    const statuses: Record<string, HarnessStatus> = { claude: 'signed-out' };
    const h = withStatuses(statuses);

    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'Do it', repoRoot: 'D:/repo', start: true }, T0);
    await h.activity.settled();

    expect(h.store.work.workItem(1)).toMatchObject({ status: 'queued' });
    expect(h.waits(1)).toEqual([{ kind: 'harness', harness: 'claude', reason: 'Claude is signed out.' }]);
    expect(h.codeMode.starts).toEqual([]);

    // The change's tick re-runs the queue.
    statuses['claude'] = 'ready';
    h.services.flow.send({ type: 'tick' });
    await h.activity.settled();
    h.services.flow.send({ type: 'tick' });
    await h.activity.settled();

    expect(h.codeMode.starts).toEqual(['s1']);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'running' });
  });

  it('looks again each minute at the harness a queued start waits for, the one Start chose, and at none with nothing queued', async () => {
    const statuses: Record<string, HarnessStatus> = { codex: 'signed-out' };
    const h = withStatuses(statuses);
    const recheck = vi.spyOn(h.services.detection, 'recheck').mockResolvedValue(undefined);

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    h.services.minute.start();
    vi.advanceTimersByTime(WAKE_MS);
    expect(recheck).not.toHaveBeenCalled();

    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'Do it', repoRoot: 'D:/repo', start: true }, T0);
    h.store.work.updateWorkItem(1, { status: 'queued', startChoice: { harness: 'codex' } });
    // A settings change wakes the timer's work, but looks at no harness.
    h.services.minute.wake();
    expect(recheck).not.toHaveBeenCalled();
    vi.advanceTimersByTime(WAKE_MS);
    expect(recheck.mock.calls.map(([id]) => id)).toEqual(['codex']);
    h.services.minute.stop();
    await h.activity.settled();
  });

  // On Windows Claude's known folder holds an .exe, which this test's file is not.
  it.skipIf(process.platform === 'win32')('starts a queued start within a minute of its harness being signed in, with nothing else asked', async () => {
    const codeMode = fakeRunner();
    const answer = (stdout: string) => ({ code: 0, stdout, stderr: '', missing: false, timedOut: false });
    let signedIn = false;
    const h = setup(config({ concurrency: 2 }), () => T0, { codeMode }, undefined, {}, {
      exec: async (_file, args) => answer(args[0] === '--version' ? '9.9.9 (Claude Code)' : JSON.stringify({ loggedIn: signedIn })),
    });
    const file = join(home, '.local', 'bin', 'claude');

    vi.restoreAllMocks();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '');
    chmodSync(file, 0o755);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    h.services.start();
    await h.services.detection.refresh('claude');
    expect(h.services.detection.status('claude')).toBe('signed-out');
    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'Do it', repoRoot: 'D:/repo', start: true }, T0);
    await h.activity.settled();
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'queued' });

    signedIn = true;
    vi.advanceTimersByTime(WAKE_MS);
    await h.activity.settled();
    expect(codeMode.starts).toEqual(['s1']);
    h.services.stop();
  });

  it('fails a queued start whose harness signs out between scheduling and the start, with the reason, and Retry queues it again', async () => {
    const statuses: Record<string, HarnessStatus> = {};
    const h = withStatuses(statuses);

    // Scheduled while Ready; the harness signs out before the start runs. A playbook's work item, which Retry queues; a session work item's starts at once.
    h.store.work.updateWorkItem(legacyPrompt(h.store.work, { prompt: 'Do it', repoRoot: 'D:/repo', start: true }, T0), { playbook: 'dev:develop' });
    h.services.flow.send({ type: 'tick' });
    statuses['claude'] = 'signed-out';
    await h.activity.settled();

    expect(h.codeMode.starts).toEqual([]);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Claude is signed out.' });

    const failures = h.store.ticketHistory(1)!.events.flatMap((event) => (event.fact?.type === 'session-start-failed' ? [event.fact] : []));

    expect(failures).toEqual([{ type: 'session-start-failed', message: 'Claude is signed out.' }]);

    // Retry queues it again, where it waits until the harness is Ready.
    h.services.flow.send({ type: 'retry', workItemId: 1 });
    await h.activity.settled();
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'queued' });
    expect(h.codeMode.starts).toEqual([]);

    statuses['claude'] = 'ready';
    h.services.flow.send({ type: 'tick' });
    await h.activity.settled();

    expect(h.codeMode.starts).toHaveLength(1);
  });

  it('fails a queued start whose harness is still Checking at the start', async () => {
    const statuses: Record<string, HarnessStatus> = {};
    const h = withStatuses(statuses);

    sendLegacyPrompt(h.store, h.services.flow, { prompt: 'Do it', repoRoot: 'D:/repo', start: true }, T0);
    statuses['claude'] = 'checking';
    await h.activity.settled();

    expect(h.codeMode.starts).toEqual([]);
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Checking Claude.' });
  });

  it('fails a manual start whose harness became unavailable after it was admitted', async () => {
    const statuses: Record<string, HarnessStatus> = {};
    const h = withStatuses(statuses);

    h.services.flow.send({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'claude', prompt: 'Hello' });
    statuses['claude'] = 'not-found';
    await h.activity.settled();

    expect(h.store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Claude is not installed.' });
    expect(h.codeMode.starts).toEqual([]);
  });
});
