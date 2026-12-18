import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { mount, unmount } from '../island.js';
import { DelayedRead, READ_DELAY_MS, useReadDelay } from '../readDelay.js';

function Probe({ reading, watch }: { reading: boolean; watch: string }) {
  const shown = useReadDelay(reading, watch);

  return <div data-shown={String(shown)}>{reading ? <DelayedRead class="note">{`Reading ${watch}…`}</DelayedRead> : null}</div>;
}

describe('readDelay', () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    unmount(host);
    host.remove();
    vi.useRealTimers();
  });

  it('stays quiet before READ_DELAY_MS, reveals at READ_DELAY_MS, and clears at once when the read ends or changes target', () => {
    act(() => mount(host, <Probe reading={true} watch="settings" />));
    expect([host.querySelector('[data-shown]')?.getAttribute('data-shown'), host.querySelector('.note')]).toEqual(['false', null]);

    act(() => void vi.advanceTimersByTime(READ_DELAY_MS - 1));
    expect([host.querySelector('[data-shown]')?.getAttribute('data-shown'), host.querySelector('.note')]).toEqual(['false', null]);

    act(() => void vi.advanceTimersByTime(1));
    expect([host.querySelector('[data-shown]')?.getAttribute('data-shown'), host.querySelector('.note')?.textContent]).toEqual(['true', 'Reading settings…']);

    // Switching targets hides the old placeholder at once without flashing the new one before READ_DELAY_MS.
    act(() => mount(host, <Probe reading={true} watch="files" />));
    expect([host.querySelector('[data-shown]')?.getAttribute('data-shown'), host.querySelector('.note')]).toEqual(['false', null]);

    act(() => void vi.advanceTimersByTime(READ_DELAY_MS));
    expect([host.querySelector('[data-shown]')?.getAttribute('data-shown'), host.querySelector('.note')?.textContent]).toEqual(['true', 'Reading files…']);

    act(() => mount(host, <Probe reading={false} watch="files" />));
    expect([host.querySelector('[data-shown]')?.getAttribute('data-shown'), host.querySelector('.note')]).toEqual(['false', null]);
  });

  it('never renders when a read finishes before READ_DELAY_MS', () => {
    act(() => mount(host, <Probe reading={true} watch="changes" />));
    act(() => void vi.advanceTimersByTime(50));
    act(() => mount(host, <Probe reading={false} watch="changes" />));
    act(() => void vi.advanceTimersByTime(READ_DELAY_MS));
    expect(host.querySelector('.note')).toBeNull();
  });
});
