import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKING_MS } from '../readDelay.js';
import { showWorking } from '../working.js';

describe('showWorking', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('dims only the button pressed until its action ends, spins it from a second, and takes no second press meanwhile', async () => {
    const [button, other] = [document.createElement('button'), document.createElement('button')];
    let end = (): void => undefined;
    const act = vi.fn(() => new Promise<void>((done) => (end = done)));

    showWorking(button, act);
    showWorking(button, act);
    expect(act).toHaveBeenCalledTimes(1);
    expect([button, other].map((one) => one.hasAttribute('data-working'))).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(WORKING_MS - 1);
    expect(button.ariaBusy).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect([button.ariaBusy, other.ariaBusy]).toEqual(['true', null]);
    end();
    await vi.advanceTimersByTimeAsync(0);
    expect([button.ariaBusy, button.hasAttribute('data-working')]).toEqual([null, false]);
    showWorking(button, act);
    expect(act).toHaveBeenCalledTimes(2);
  });

  it('gives the button back once its action fails, the failure still reported', async () => {
    const button = document.createElement('button');
    const reported = vi.fn((_event: unknown) => undefined);
    let fail = (_why: Error): void => undefined;

    process.once('unhandledRejection', reported);
    showWorking(button, () => new Promise<void>((_done, reject) => (fail = reject)));
    await vi.advanceTimersByTimeAsync(WORKING_MS);
    expect(button.ariaBusy).toBe('true');
    vi.useRealTimers();
    fail(new Error('No.'));
    await vi.waitFor(() => expect(reported).toHaveBeenCalledTimes(1));
    expect([button.ariaBusy, button.hasAttribute('data-working')]).toEqual([null, false]);
  });

  it('shows nothing for an action that ends within a second, or that gives no promise', async () => {
    const button = document.createElement('button');
    const act = vi.fn();

    showWorking(button, () => Promise.resolve());
    await vi.advanceTimersByTimeAsync(WORKING_MS);
    expect(button.ariaBusy).toBeNull();
    showWorking(button, act);
    showWorking(button, act);
    await vi.advanceTimersByTimeAsync(WORKING_MS);
    expect([act.mock.calls.length, button.ariaBusy]).toEqual([2, null]);
  });
});
