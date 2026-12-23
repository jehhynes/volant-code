import { expect, it, vi } from 'vitest';
import type { Environment } from '../../../../packages/web/src/connection/environment.js';
import { placeOf } from '../places.js';
import type { Answer, Step } from '../protocol.js';

const STEP: Step = { run: 'r1', seq: 0, audio: '', end: false };
const HEARD: Answer = { closed: [], open: 'hello', done: false };
const UNSET: Answer = { error: 'No address.', why: 'unset' };
const DOWN: Answer = { error: 'No speech server answered.', why: 'down' };

/** A page whose own computer and others answer as given; undefined is the page's own. */
const start = (answers: Record<string, () => Promise<Answer>>, states: Record<string, 'on' | 'off'> = {}) => {
  const call = vi.fn((_route: string, _input: unknown, address?: string): Promise<unknown> => answers[address ?? 'own']!());
  const environments = () => Object.keys(answers).map((address) => ({ address, own: address === 'own' }) as Environment);

  return { place: placeOf({ call, environments, state: (address) => states[address] ?? 'on' }), called: () => call.mock.calls.map(([route, , address]) => [route, address]) };
};

it('uses the computer the speech server runs on where all share its address as their own', async () => {
  const { place, called } = start({ own: async () => DOWN, laptop: async () => DOWN, gpu: async () => HEARD });

  expect(await place.step(STEP)).toEqual(HEARD);
  await place.step({ ...STEP, seq: 1 });
  expect(called().at(-1)).toEqual(['step', 'gpu']);
});

it('says a server does not answer rather than that an address is missing', async () => {
  expect(await start({ own: async () => UNSET, gpu: async () => DOWN }).place.step(STEP)).toEqual(DOWN);
});

it("uses the page's own computer where it has an address, and asks no other", async () => {
  const { place, called } = start({ own: async () => HEARD, gpu: async () => HEARD });

  expect(await place.step(STEP)).toEqual(HEARD);
  expect(called()).toEqual([['step', undefined]]);
});

it('uses another connected computer that has an address where the own one has none, for the whole dictation', async () => {
  const { place, called } = start({ own: async () => UNSET, laptop: async () => UNSET, off: async () => HEARD, gpu: async () => HEARD }, { off: 'off' });

  expect(await place.step(STEP)).toEqual(HEARD);
  await place.step({ ...STEP, seq: 1 });
  place.cancel('r1', 'why');
  expect(called()).toEqual([['step', undefined], ['step', 'laptop'], ['step', 'gpu'], ['step', 'gpu'], ['cancel', 'gpu']]);
});

it('says no address is set only once every computer said so, and otherwise fails for the step to be sent again', async () => {
  expect(await start({ own: async () => UNSET, laptop: async () => UNSET }).place.step(STEP)).toEqual(UNSET);
  await expect(start({ own: async () => UNSET, laptop: async () => UNSET, gpu: () => Promise.reject(new Error('no answer')) }).place.step(STEP)).rejects.toThrow('no answer');
});
