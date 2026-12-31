import { expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { DictationProvider } from '../../plugins/dictationProvider.js';
import { pageVoice } from '../pageVoice.js';

it('finishes the mic listening when another provider is chosen, and lets the last provider go of what it holds', () => {
  const provider = (): DictationProvider & { release: Mock } => ({ available: () => true, start: vi.fn(), release: vi.fn() });
  const [first, second] = [provider(), provider()];
  let chosen: DictationProvider | null = first;
  let changed!: () => void;
  const voice = pageVoice({ provider: () => chosen, subscribe: (listener) => ((changed = listener), () => {}) }, new AbortController().signal);
  const seen: Array<DictationProvider | null> = [];
  const finish = vi.fn(() => expect(voice.provider()).toBe(first));

  voice.subscribe(() => void seen.push(voice.provider()));
  voice.mics.join(finish, () => false);
  // The same provider again changes nothing.
  changed();
  expect([finish.mock.calls.length, first.release.mock.calls.length, seen.length]).toEqual([0, 0, 0]);

  chosen = second;
  changed();
  expect([finish.mock.calls.length, first.release.mock.calls.length]).toEqual([1, 1]);
  finish.mockImplementation(() => undefined as never);
  chosen = null;
  changed();
  expect(second.release).toHaveBeenCalledOnce();
  expect(seen).toEqual([second, null]);
});
