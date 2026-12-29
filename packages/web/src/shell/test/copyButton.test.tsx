import { afterEach, describe, expect, it, vi } from 'vitest';
import { COPIED_MS } from '../clipboard.js';
import { CopyButton } from '../copyButton.js';
import { mount, unmount } from '../island.js';
import { showToast } from '../toast.js';

vi.mock('../toast.js', () => ({ showToast: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('the icon copy button', () => {
  it('shows the copied indicator on the copy button when copying succeeds, resets on repeat clicks, and shows a warning and a toast when the browser refuses', async () => {
    vi.useFakeTimers();
    let ok = true;
    const host = document.createElement('div');

    document.body.append(host);
    mount(host, <CopyButton class="copy" label="Copy reply" name="Copy reply to clipboard" onCopy={async () => ok} />);

    const button = host.querySelector<HTMLButtonElement>('button.copy')!;
    const icon = () => button.querySelector('.codicon')!;

    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(true);
    expect(button.getAttribute('data-tip')).toBe('Copied');
    expect(button.getAttribute('aria-label')).toBe('Copied');
    expect(icon().classList.contains('codicon-check')).toBe(true);

    await vi.advanceTimersByTimeAsync(COPIED_MS - 400);
    button.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(button.classList.contains('copied')).toBe(true);

    await vi.advanceTimersByTimeAsync(COPIED_MS - 500);
    expect(button.classList.contains('copied')).toBe(false);
    expect(button.getAttribute('data-tip')).toBe('Copy reply');
    expect(button.getAttribute('aria-label')).toBe('Copy reply to clipboard');
    expect(icon().classList.contains('codicon-copy')).toBe(true);

    expect(showToast).not.toHaveBeenCalled();
    ok = false;
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(false);
    expect(icon().classList.contains('codicon-warning')).toBe(true);
    expect(button.getAttribute('data-tip')).toBe('Not copied: the browser did not allow access to the clipboard');
    expect(showToast).toHaveBeenCalledExactlyOnceWith('Not copied: the browser did not allow access to the clipboard');

    await vi.advanceTimersByTimeAsync(COPIED_MS);
    expect(icon().classList.contains('codicon-copy')).toBe(true);

    unmount(host);
  });
});
