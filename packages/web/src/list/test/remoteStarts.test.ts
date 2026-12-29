import { describe, expect, it } from 'vitest';
import type { StartTicket } from '@volant/shared/routes/startTicketRoutes';
import type { Called } from '../../connection/call.js';
import type { Answer } from '../../connection/request.js';
import { Store } from '../../shell/store.js';
import { remoteStarts } from '../remoteStarts.js';

const input = (opId: string): StartTicket => ({ opId, project: 'acme', source: 'board', kind: 'github', sourceKey: '7', url: 'https://github.com/acme/app/issues/7', shown: 'dev:build', playbook: 'dev:build', triage: null, prompt: 'Build it.' });
const start = (opId = 'r-1', destination = 'env-b') => ({ destination, machine: 'laptop', ref: '#7', input: input(opId) });

/** A page whose `start-ticket` calls to env-b wait for the test; another environment is not reached. */
function page() {
  const sent: Array<{ input: StartTicket; answer(called: Called<{ workItemId: number }, Answer> | Error): Promise<void> }> = [];
  const opened: Array<[number, string]> = [];
  const toasts: string[] = [];
  const starts = remoteStarts(new Store(), {
    send: (id, body) =>
      id !== 'env-b'
        ? null
        : new Promise((resolve, reject) => sent.push({ input: body, answer: async (called) => (called instanceof Error ? reject(called) : resolve(called), await Promise.resolve(), await Promise.resolve()) })),
    toast: { show: (text) => void toasts.push(text) },
    open: (workItemId, id) => void opened.push([workItemId, id]),
  });

  return { starts, sent, opened, toasts };
}

const failed = (status: number, error?: string): Called<{ workItemId: number }, Answer> => ({ failed: { status, body: error === undefined ? {} : { error }, failure: null } });

describe('remoteStarts', () => {
  it('sends a start once while it is out, then opens the work item it made', async () => {
    const { starts, sent, opened } = page();

    const first = starts.start(start());
    const second = starts.start(start('r-2'));
    expect([sent.map((one) => one.input.opId), starts.of('acme', input('x').url)?.machine]).toEqual([['r-1'], 'laptop']);
    await sent[0]!.answer({ value: { workItemId: 5 } });
    expect([opened, starts.of('acme', input('x').url)]).toEqual([[[5, 'env-b']], null]);
    expect([await first, await second]).toEqual([{ done: true }, { refused: 'Work on #7 is already being started.' }]);
  });

  it('shows and answers a refusal with its reason, and no answer with where to look, and keeps nothing', async () => {
    const { starts, sent, toasts } = page();
    const outcomes: unknown[] = [];

    for (const [opId, answered] of [
      ['r-1', failed(409, '#7 is not assigned to you, so Volant Code cannot start work on the ticket.')],
      ['r-2', failed(503)],
      ['r-3', failed(0, 'No answer.')],
      ['r-4', failed(500, 'Internal error.')],
      ['r-5', new Error('offline')],
    ] as const) {
      const outcome = starts.start(start(opId));

      await sent.at(-1)!.answer(answered);
      outcomes.push(await outcome);
    }

    outcomes.push(await starts.start(start('r-6', 'env-c')));
    expect(outcomes.map((one) => Object.keys(one as object)[0])).toEqual(['refused', 'refused', 'unknown', 'unknown', 'unknown', 'refused']);
    expect([sent.length, starts.get(), toasts]).toEqual([
      5,
      [],
      [
        'laptop did not start work on #7: #7 is not assigned to you, so Volant Code cannot start work on the ticket.',
        'laptop did not start work on #7: status 503',
        'laptop did not answer. The list on laptop shows whether laptop started the work.',
        'laptop did not answer. The list on laptop shows whether laptop started the work.',
        'laptop did not answer. The list on laptop shows whether laptop started the work.',
        'laptop is not connected, so Volant Code did not start work on #7.',
      ],
    ]);
  });
});
