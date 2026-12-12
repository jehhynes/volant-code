import { describe, expect, it } from 'vitest';
import type { StartTicket } from '@volant/shared/routes/startTicketRoutes';
import type { Called } from '../../connection/call.js';
import type { Answer } from '../../connection/request.js';
import { Store } from '../../shell/store.js';
import { deviceStorage } from '../../shell/deviceStorage.js';
import { PENDING_STARTS_KEY, pendingStarts } from '../pendingStarts.js';

const LAPTOP = 'https://laptop.example.ts.net';
const input = (opId: string): StartTicket => ({ opId, project: 'acme', source: 'board', kind: 'github', sourceKey: '7', url: 'https://github.com/acme/app/issues/7', shown: 'dev:build', playbook: null, guidance: 'Mind the cache' });
const start = (opId = 'r-1') => ({ destination: 'env-b', address: LAPTOP, machine: 'laptop', ref: '#7', title: 'Fix the cache', input: input(opId) });
/** The other tabs of the device, each told when one writes the kept starts, as a browser's `storage` event does. */
const tabs = new Set<() => void>();
const answered = (status: number, body: Record<string, unknown> = {}): Called<{ workItemId: number }, Answer> => (status === 200 ? { value: { workItemId: body['workItemId'] as number } } : { failed: { status, body, failure: null } });

/** A page with its own environment and the laptop, whose `start-ticket` answers wait for the test. */
function page(stored: Storage = new MemoryStorage()) {
  const sent: Array<{ id: string; input: StartTicket; answer(status: number, body?: Record<string, unknown>): Promise<void> }> = [];
  const listeners = new Set<() => void>();
  const laptop = { connected: true, present: true };
  const opened: Array<[number, string | null]> = [];
  const toasts: string[] = [];
  const abort = new AbortController();
  let others: (() => void) | null = null;
  const starts = pendingStarts(new Store(), {
    environments: {
      all: () => [
        { environment: { address: 'http://127.0.0.1', own: true }, link: { connected: () => true, id: () => 'env-a', state: () => 'live' } },
        ...(laptop.present ? [{ environment: { address: LAPTOP, own: false }, link: { connected: () => laptop.connected, id: () => 'env-b', state: () => 'live' } }] : []),
      ],
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
      send: (id, body) => {
        if (id !== 'env-b' || !laptop.present) return null;

        return new Promise((resolve) => sent.push({ id, input: body, answer: async (status, answer = {}) => (resolve(answered(status, answer)), await Promise.resolve()) }));
      },
    },
    storage: { ...deviceStorage(() => stored), writeJson: (key, value) => { const written = deviceStorage(() => stored).writeJson(key, value); [...tabs].filter((tab) => tab !== others).forEach((tab) => tab()); return written; } },
    storageChanged: (listener) => (tabs.add(listener), others = listener, () => tabs.delete(listener)),
    toast: { show: (text) => void toasts.push(text) },
    open: (workItemId, address) => void opened.push([workItemId, address]),
    signal: abort.signal,
  });
  const changed = () => listeners.forEach((listener) => listener());

  return { starts, sent, laptop, opened, toasts, changed, stored, abort };
}

class MemoryStorage implements Storage {
  #items = new Map<string, string>();
  get length() {
    return this.#items.size;
  }
  clear() {
    this.#items.clear();
  }
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.#items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
}

describe('pending starts', () => {
  it('sends the start to its environment and opens the work item its answer names there', async () => {
    const { starts, sent, opened } = page();

    starts.start(start());
    expect(sent.map((one) => [one.id, one.input])).toEqual([['env-b', input('r-1')]]);
    expect(starts.get().map((one) => one.state)).toEqual(['sending']);

    await sent[0]!.answer(200, { workItemId: 42 });
    expect([starts.get(), opened]).toEqual([[], [[42, LAPTOP]]]);
  });

  it('drops a refused start and says why, since the environment started nothing', async () => {
    const { starts, sent, toasts, stored } = page();

    starts.start(start());
    await sent[0]!.answer(409, { error: '#7 is not assigned to you, so it cannot start.' });
    expect([starts.get(), toasts, stored.getItem(PENDING_STARTS_KEY)]).toEqual([[], ['laptop did not start #7: #7 is not assigned to you, so it cannot start.'], '[]']);
  });

  it('keeps a start whose answer was lost, sends nothing by itself, and asks for its recorded outcome only on Check', async () => {
    const { starts, sent, laptop, changed, opened, toasts } = page();

    starts.start(start());
    await sent[0]!.answer(503, { error: 'The server is restarting. Try again in a moment.' });
    expect(starts.unknown().map((one) => one.input.opId)).toEqual(['r-1']);

    // The laptop's connection going and coming back sends nothing.
    laptop.connected = false;
    changed();
    starts.check('r-1');
    expect([sent, toasts]).toEqual([[expect.anything()], ['laptop is not connected; check again once it is.']]);
    laptop.connected = true;
    changed();
    expect(sent).toHaveLength(1);

    // Each of these counts as a lost answer, which keeps the start.
    for (const status of [0, 401, 403, 408, 429, 502]) {
      starts.check('r-1');
      expect(starts.get().map((one) => one.state)).toEqual(['sending']);
      await sent.at(-1)!.answer(status);
      expect(starts.unknown()).toHaveLength(1);
    }

    // No record there keeps it unknown and says so.
    starts.check('r-1');
    await sent.at(-1)!.answer(404, { error: 'This environment has no record of that start.' });
    expect([starts.unknown().length, toasts.at(-1)]).toEqual([1, 'laptop: This environment has no record of that start.']);

    starts.check('r-1');
    expect(sent.map((one) => one.input)).toEqual([input('r-1'), ...Array(8).fill({ ...input('r-1'), check: true })]);
    await sent.at(-1)!.answer(200, { workItemId: 42 });
    expect(starts.get()).toEqual([]);
    expect(opened).toEqual([[42, LAPTOP]]);
  });

  it('keeps its starts on the device, so a reloaded page shows them unknown and asks nothing until Check; Dismiss drops one', async () => {
    const first = page();

    first.starts.start(start());
    first.abort.abort();

    const reloaded = page(first.stored);

    expect(reloaded.starts.unknown().map((one) => [one.destination, one.input])).toEqual([['env-b', input('r-1')]]);
    reloaded.changed();
    expect(reloaded.sent).toEqual([]);
    reloaded.starts.check('r-1');
    expect(reloaded.sent.map((one) => one.input)).toEqual([{ ...input('r-1'), check: true }]);
    await reloaded.sent[0]!.answer(200, { workItemId: 42 });
    expect([reloaded.starts.get(), reloaded.opened, reloaded.stored.getItem(PENDING_STARTS_KEY)]).toEqual([[], [[42, LAPTOP]], '[]']);

    const again = page();

    again.starts.start(start('r-2'));
    await again.sent[0]!.answer(502);
    again.starts.dismiss('r-2');
    expect([again.starts.get(), again.stored.getItem(PENDING_STARTS_KEY)]).toEqual([[], '[]']);
  });

  it('forgets the starts of an environment removed from the device', () => {
    const { starts, laptop, changed } = page();

    laptop.connected = false;
    starts.start(start());
    laptop.present = false;
    changed();
    expect(starts.get()).toEqual([]);
  });

  it('keeps the starts of two tabs of the device, and a tab withholds a start of a ticket another tab sent', async () => {
    const first = page();
    const second = page(first.stored);
    const other = (opId: string) => ({ ...start(opId), ref: '#8', input: { ...input(opId), sourceKey: '8', url: 'https://github.com/acme/app/issues/8' } });

    first.starts.start(start('r-1'));
    second.starts.start(other('r-2'));
    expect(JSON.parse(first.stored.getItem(PENDING_STARTS_KEY)!).map((one: { input: StartTicket }) => one.input.opId)).toEqual(['r-1', 'r-2']);
    expect(first.starts.get().map((one) => one.input.opId)).toEqual(['r-1', 'r-2']);
    // Another tab's start on its way shows as sending, with no Check or Dismiss.
    expect([first.starts.unknown(), second.starts.unknown()]).toEqual([[], []]);

    second.starts.start(start('r-3'));
    expect([second.sent.map((one) => one.input.opId), second.toasts]).toEqual([['r-2'], ['A start of #7 in laptop is already waiting for its answer.']]);

    // The first tab's answer settles its start for both; the second tab's answer opens only there.
    await first.sent[0]!.answer(200, { workItemId: 42 });
    await second.sent[0]!.answer(200, { workItemId: 43 });
    expect([first.starts.get(), second.starts.get(), first.opened, second.opened]).toEqual([[], [], [[42, LAPTOP]], [[43, LAPTOP]]]);
  });

  it('opens nothing and says nothing for a start whose environment was removed before it answered', async () => {
    for (const status of [200, 409]) {
      const { starts, sent, laptop, changed, opened, toasts } = page();

      starts.start(start());
      laptop.present = false;
      changed();
      await sent[0]!.answer(status, { workItemId: 42, error: 'No.' });
      expect([starts.get(), opened, toasts]).toEqual([[], [], []]);
    }
  });

  it('keeps the outcome unknown for an answer that is not a refusal, such as an empty success', async () => {
    const { starts, sent, toasts } = page();

    starts.start(start());
    await sent[0]!.answer(204);
    expect([starts.unknown().map((one) => one.input.opId), toasts]).toEqual([['r-1'], []]);
  });
});
