import { expect, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { WORKING_MS } from '../shell/readDelay.js';
import { rendered } from './rendered.js';

/**
 * Presses the button at `selector` while its answer is held back, under fake timers: it is no more than dimmed just before WORKING_MS, then
 * alone shows that it works, its words the same.
 */
export async function expectWorking(root: ParentNode, selector: string): Promise<void> {
  const button = root.querySelector<HTMLButtonElement>(selector)!;
  const words = button.textContent;
  const working = () => [...root.querySelectorAll('[aria-busy="true"]')].filter((one) => one.localName === 'button');

  await act(async () => button.click());

  // A frame, faked or not.
  const drawn = rendered();

  await vi.advanceTimersByTimeAsync(20);
  await drawn;
  // By `showWorking`, or disabled by its feature's own state.
  expect([selector, [...root.querySelectorAll('[data-working]')].filter((one) => one !== button), button.hasAttribute('data-working') || button.disabled]).toEqual([selector, [], true]);
  await act(async () => void (await vi.advanceTimersByTimeAsync(WORKING_MS - 21)));
  expect([selector, working()]).toEqual([selector, []]);
  // The timer of a button drawn from its feature's own state starts a frame later.
  await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
  expect([selector, working().length, root.querySelector(selector)!.ariaBusy, root.querySelector(selector)!.textContent]).toEqual([selector, 1, 'true', words]);
}
