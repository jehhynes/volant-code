import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToast, showToast, toast, TOAST_INFO_MS, TOAST_WARNING_MS } from '../toast.js';

describe("the page's toast (toast.tsx)", () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const texts = () => [...host.querySelectorAll('.toast-text')].map((one) => one.textContent);
  const card = (index = 0) => host.querySelectorAll<HTMLElement>('.toast')[index]!;
  /** A pointer event as a browser sends it, which jsdom cannot build. */
  const pointer = (target: EventTarget, type: string, x: number, at: number, pointerType = 'mouse') => {
    const event = new Event(type, { bubbles: true, cancelable: true });

    Object.defineProperties(event, { clientX: { value: x }, pointerId: { value: 1 }, pointerType: { value: pointerType }, button: { value: 0 }, timeStamp: { value: at } });
    target.dispatchEvent(event);
  };

  it('shows a refusal and anything else by their icons alone, up to three cards, the newest last', () => {
    const box = toast(host);

    box.show('This work item can no longer do that.');
    expect([card().className, card().getAttribute('role')]).toEqual(['toast warning', 'alert']);
    expect(card().querySelector('.codicon')!.className).toBe('codicon codicon-warning toast-icon');
    expect(card().querySelector('.codicon')!.getAttribute('aria-hidden')).toBe('true');
    box.show('Sent.', 'info');
    expect([card(1).className, card(1).getAttribute('role'), card(1).querySelector('.codicon')!.className]).toEqual(['toast info', 'status', 'codicon codicon-info toast-icon']);
    // The same text again adds no card; a fourth drops the oldest.
    box.show('Sent.', 'info');
    box.show('Not sent.');
    box.show('Dictation resumed.', 'info');
    expect(texts()).toEqual(['Sent.', 'Not sent.', 'Dictation resumed.']);
    expect(box.current()).toEqual({ text: 'Dictation resumed.', tone: 'info', action: null });
    // Clearing the refusals leaves the rest; clearing all closes them.
    box.clear('warning');
    expect(texts()).toEqual(['Sent.', 'Dictation resumed.']);
    box.clear();
    expect(host.querySelector('.toast')).toBeNull();
    expect(box.current()).toBeNull();
    box.close();
  });

  it('closes info after 6 s and a warning after 10 s shown on a visible page with the pointer and the focus off it, starting again when the same text comes again or the pointer leaves', () => {
    const box = toast(host);

    box.show('Not sent.');
    box.show('Sent.', 'info');
    vi.advanceTimersByTime(TOAST_INFO_MS);
    expect(texts()).toEqual(['Not sent.']);
    box.show('Not sent.');
    vi.advanceTimersByTime(TOAST_WARNING_MS - 1_000);
    expect(texts()).toEqual(['Not sent.']);
    // The pointer on it holds it.
    host.querySelector('.toast-text')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    vi.advanceTimersByTime(30_000);
    expect(texts()).toEqual(['Not sent.']);
    host.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(TOAST_WARNING_MS - 1_000);
    expect(texts()).toEqual(['Not sent.']);
    vi.advanceTimersByTime(1_000);
    expect(host.querySelector('.toast')).toBeNull();

    // A hidden page does not count, so the card is there when the operator comes back; nor does the time with the focus in the toast.
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    box.show('Not sent.');
    vi.advanceTimersByTime(60_000);
    expect(texts()).toEqual(['Not sent.']);
    hidden.mockReturnValue(false);
    host.querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.focus();
    vi.advanceTimersByTime(60_000);
    expect(texts()).toEqual(['Not sent.']);
    host.querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.blur();
    vi.advanceTimersByTime(TOAST_WARNING_MS);
    expect(host.querySelector('.toast')).toBeNull();
    hidden.mockRestore();

    // A card shown between two counts still gets its whole time.
    vi.advanceTimersByTime(500);
    box.show('First.', 'info');
    vi.advanceTimersByTime(TOAST_INFO_MS - 1);
    expect(texts()).toEqual(['First.']);
    vi.advanceTimersByTime(1);
    expect(host.querySelector('.toast')).toBeNull();

    // A touch does not hold it, since a finger may never send the leave.
    box.show('Touched.', 'info');
    const touch = new Event('pointerover', { bubbles: true });
    Object.defineProperty(touch, 'pointerType', { value: 'touch' });
    host.querySelector('.toast-text')!.dispatchEvent(touch);
    vi.advanceTimersByTime(TOAST_INFO_MS);
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
  });

  it('closes a card with its ×, or Escape in it, and runs its action from its button, which closes it, while its text opens nothing', () => {
    const run = vi.fn();
    const box = toast(host);

    box.show('Not done.');
    box.show('Also not done.');
    card().querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.click();
    expect(texts()).toEqual(['Also not done.']);
    expect(card().querySelector('[data-action="toast-action"]')).toBeNull();
    card().querySelector('.toast-text')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('.toast')).toBeNull();

    // A card whose action opens a work item takes the work item's briefcase, and counts 10 s.
    box.show('gh 7 asks for permission.', 'info', { label: 'Open', run });
    expect(card().querySelector('.codicon')!.className).toBe('codicon codicon-briefcase toast-icon');
    vi.advanceTimersByTime(TOAST_INFO_MS);
    expect(texts()).toEqual(['gh 7 asks for permission.']);
    card().querySelector<HTMLElement>('.toast-text')!.click();
    expect(run).not.toHaveBeenCalled();
    expect(card().querySelector('[data-action="toast-action"]')!.textContent).toBe('Open');
    card().querySelector<HTMLElement>('[data-action="toast-action"]')!.click();
    expect(run).toHaveBeenCalledOnce();
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
  });

  it('follows a drag sideways and closes the card past a third of its width or on a flick, springs back short of that, and drops the click a drag ends with', () => {
    const box = toast(host);
    const clicked = vi.fn();

    box.show('Not sent.');
    Object.defineProperty(card(), 'offsetWidth', { value: 300 });
    const text = card().querySelector('.toast-text')!;

    // A short, slow drag springs back, and its click does nothing.
    host.addEventListener('click', clicked);
    pointer(text, 'pointerdown', 100, 0);
    pointer(text, 'pointermove', 150, 200);
    expect([card().style.transform, card().classList.contains('dragging')]).toEqual(['translateX(50px)', true]);
    pointer(text, 'pointermove', 160, 400);
    pointer(text, 'pointerup', 160, 400);
    expect([texts(), card().style.transform, card().classList.contains('dragging')]).toEqual([['Not sent.'], '', false]);
    text.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(clicked).not.toHaveBeenCalled();

    // A drag brought back near its start, or held still before a release outside the toast, springs back too, and its click does nothing.
    pointer(text, 'pointerdown', 100, 500);
    pointer(text, 'pointermove', 150, 520);
    pointer(text, 'pointermove', 102, 540);
    expect(card().style.transform).toBe('translateX(2px)');
    pointer(document.body, 'pointerup', 102, 560);
    expect([texts(), card().style.transform]).toEqual([['Not sent.'], '']);
    pointer(text, 'pointerdown', 100, 600);
    pointer(text, 'pointermove', 140, 640);
    pointer(document.body, 'pointerup', 140, 2_640);
    expect([texts(), card().style.transform]).toEqual([['Not sent.'], '']);
    // The gesture ended: a later move does not drag it.
    pointer(text, 'pointermove', 200, 2_700);
    expect(card().style.transform).toBe('');
    text.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(clicked).not.toHaveBeenCalled();

    // A mouse drags it only to the right.
    pointer(text, 'pointerdown', 100, 1_000);
    pointer(text, 'pointermove', 0, 1_400);
    expect(card().style.transform).toBe('');
    pointer(text, 'pointerup', 0, 1_400);

    // Past a third of its width it goes.
    pointer(text, 'pointerdown', 100, 2_000);
    pointer(text, 'pointermove', 220, 2_600);
    pointer(text, 'pointerup', 220, 2_600);
    expect(host.querySelector('.toast')).toBeNull();

    // A finger's flick to the left takes it too.
    box.show('Not sent.');
    const touched = card().querySelector('.toast-text')!;

    Object.defineProperty(card(), 'offsetWidth', { value: 300 });
    pointer(touched, 'pointerdown', 200, 3_000, 'touch');
    pointer(touched, 'pointermove', 170, 3_040, 'touch');
    pointer(touched, 'pointerup', 170, 3_040, 'touch');
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
  });

  it('shows a refusal, and closes only refusals when it is withdrawn', () => {
    const box = toast(host);

    box.refuse('The source was not changed.');
    expect(card().className).toBe('toast warning');
    expect(texts()).toEqual(['The source was not changed.']);
    box.refuse(null);
    expect(host.querySelector('.toast')).toBeNull();
    box.show('Sent.', 'info');
    box.refuse(null);
    expect(texts()).toEqual(['Sent.']);
    box.close();
  });

  it("routes showToast and clearToast to the page's toast while it is open, and to nothing after", () => {
    showToast('Before the page.');
    expect(host.querySelector('.toast')).toBeNull();

    const box = toast(host);

    showToast('The server is not reachable. Try again.');
    expect(box.current()).toEqual({ text: 'The server is not reachable. Try again.', tone: 'warning', action: null });
    showToast('Sent.', 'info');
    clearToast('warning');
    expect(texts()).toEqual(['Sent.']);
    clearToast();
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
    showToast('After the page.');
    expect(host.querySelector('.toast')).toBeNull();
    // A closed toast's time stops with it.
    vi.advanceTimersByTime(1_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
