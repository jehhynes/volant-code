import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToast, showToast, toast, TOAST_DONE_MS, TOAST_LONG_MS, TOAST_MS } from '../toast.js';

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

  it('shows a failure as danger by default and anything else as default, up to three cards, the newest last', () => {
    const box = toast(host);

    box.show('This action is no longer available for the work item.');
    expect([card().className, card().getAttribute('role')]).toEqual(['toast toast-danger', 'alert']);
    expect(card().querySelector('.codicon')!.className).toBe('codicon codicon-warning toast-icon');
    expect(card().querySelector('.codicon')!.getAttribute('aria-hidden')).toBe('true');
    box.show('Sent.', 'default');
    expect([card(1).className, card(1).getAttribute('role'), card(1).querySelector('.codicon')!.className]).toEqual(['toast toast-default', 'status', 'codicon codicon-info toast-icon']);
    // The same text again adds no card; a fourth drops the oldest.
    box.show('Sent.', 'default');
    box.show('Not sent.');
    box.show('Dictation resumed.', 'default');
    expect(texts()).toEqual(['Sent.', 'Not sent.', 'Dictation resumed.']);
    expect(box.current()).toEqual({ text: 'Dictation resumed.', tone: 'default', action: null, icon: 'info', iconTone: 'muted', sticky: false });
    // Clearing the refusals leaves the rest; clearing all closes them.
    box.clear('danger');
    expect(texts()).toEqual(['Sent.', 'Dictation resumed.']);
    box.clear();
    expect(host.querySelector('.toast')).toBeNull();
    expect(box.current()).toBeNull();
    box.close();
  });

  it('closes info after 6 s and a warning after 10 s shown on a visible page with the pointer and the focus off it, starting again when the same text comes again or the pointer leaves', () => {
    const box = toast(host);

    box.show('Not sent.');
    box.show('Sent.', 'default');
    vi.advanceTimersByTime(TOAST_MS);
    expect(texts()).toEqual(['Not sent.']);
    box.show('Not sent.');
    vi.advanceTimersByTime(TOAST_LONG_MS - 1_000);
    expect(texts()).toEqual(['Not sent.']);
    // The pointer on it holds it.
    host.querySelector('.toast-text')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    vi.advanceTimersByTime(30_000);
    expect(texts()).toEqual(['Not sent.']);
    host.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(TOAST_LONG_MS - 1_000);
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
    vi.advanceTimersByTime(TOAST_LONG_MS);
    expect(host.querySelector('.toast')).toBeNull();
    hidden.mockRestore();

    // A card shown between two counts still gets its whole time.
    vi.advanceTimersByTime(500);
    box.show('First.', 'default');
    vi.advanceTimersByTime(TOAST_MS - 1);
    expect(texts()).toEqual(['First.']);
    vi.advanceTimersByTime(1);
    expect(host.querySelector('.toast')).toBeNull();

    // A touch does not hold it, since a finger may never send the leave.
    box.show('Touched.', 'default');
    const touch = new Event('pointerover', { bubbles: true });
    Object.defineProperty(touch, 'pointerType', { value: 'touch' });
    host.querySelector('.toast-text')!.dispatchEvent(touch);
    vi.advanceTimersByTime(TOAST_MS);
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
  });

  it('shows an action from its press until it ends, then a check for 1 s in the same words, or why it failed, and nothing for one that never ran', () => {
    const box = toast(host);
    const look = () => [...host.querySelectorAll('.toast')].map((one) => [one.className, one.querySelector('.codicon')!.className.replace(/ ?toast-icon/, ''), one.querySelector('.toast-text')!.textContent]);
    const spinning = ['toast toast-default', 'codicon codicon-loading codicon-modifier-spin', 'Mark done · Fix it'];
    let work = box.working('Mark done · Fix it');

    vi.advanceTimersByTime(60_000);
    expect(look()).toEqual([spinning]);
    // Clearing the failures leaves it.
    box.clear('danger');

    const drawn = card();

    work.done();
    expect(look()).toEqual([['toast toast-default', 'codicon codicon-check', 'Mark done · Fix it']]);
    expect(card()).toBe(drawn);
    vi.advanceTimersByTime(TOAST_DONE_MS - 1);
    expect(texts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);

    // The same card says why it failed, as long as any failure does.
    work = box.working('Mark done · Fix it');
    work.failed('It is done already.');
    expect(look()).toEqual([['toast toast-danger', 'codicon codicon-warning', 'It is done already.']]);
    vi.advanceTimersByTime(TOAST_LONG_MS - 1);
    expect(texts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);

    // Dismissed, it stays away once done, but a failure still shows.
    for (const failed of [false, true]) {
      work = box.working('Mark done · Fix it');
      card().querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.click();
      if (failed) work.failed('Up to 5.', 'default');
      else work.done();
      expect(look()).toEqual(failed ? [['toast toast-default', 'codicon codicon-info', 'Up to 5.']] : []);
    }

    // Two actions of one name each end their own card, and another card shown meanwhile keeps no check up longer.
    box.clear();
    const [first, second] = [box.working('Mark done · Fix it'), box.working('Mark done · Fix it')];

    first.close();
    second.done();
    expect(look()).toEqual([['toast toast-default', 'codicon codicon-check', 'Mark done · Fix it']]);
    vi.advanceTimersByTime(TOAST_DONE_MS - 100);
    box.show('Sent.', 'default');
    vi.advanceTimersByTime(100);
    expect(texts()).toEqual(['Sent.']);

    // A card done goes before a newer failure as cards come.
    box.clear();
    const old = box.working('Mark done · Fix it');

    box.show('Not sent.');
    box.show('Not saved.');
    old.done();
    box.show('Sent.', 'default');
    expect(texts()).toEqual(['Not sent.', 'Not saved.', 'Sent.']);

    box.clear();
    box.working('Mark done · Fix it').close();
    expect(texts()).toEqual([]);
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

    // A card with an action counts 10 s; its icon is the one it names, and its action a default button.
    box.show('gh 7 asks for permission.', 'default', { action: { label: 'Open', run }, icon: 'question', iconTone: 'attention' });
    expect(card().querySelector('.codicon')!.className).toBe('codicon codicon-question toast-icon tone-attention');
    expect(card().querySelector('[data-action="toast-action"]')!.className).toBe('dialog-button toast-action');
    vi.advanceTimersByTime(TOAST_MS);
    expect(texts()).toEqual(['gh 7 asks for permission.']);
    card().querySelector<HTMLElement>('.toast-text')!.click();
    expect(run).not.toHaveBeenCalled();
    expect(card().querySelector('[data-action="toast-action"]')!.textContent).toBe('Open');
    card().querySelector<HTMLElement>('[data-action="toast-action"]')!.click();
    expect(run).toHaveBeenCalledOnce();
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
  });

  it('keeps a card whose action stays, its button busy through another draw, until its × closes it', () => {
    const run = vi.fn();
    const box = toast(host);
    const action = () => host.querySelector<HTMLElement>('[data-action="toast-action"]')!;

    box.show('Update ready', 'primary', { action: { label: 'Reload', run, stays: true }, sticky: true });
    expect(action().getAttribute('aria-busy')).toBeNull();
    action().click();
    box.show('Sent.', 'default');
    expect(run).toHaveBeenCalledOnce();
    expect(texts()).toEqual(['Update ready', 'Sent.']);
    expect([action().getAttribute('aria-busy'), action().textContent]).toEqual(['true', 'Reload']);
    card().querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.click();
    expect(texts()).toEqual(['Sent.']);
    box.close();
  });

  it('keeps a sticky card until it is dismissed, drops older timed cards before it, and drops it only when every other card is sticky', () => {
    const run = vi.fn();
    const box = toast(host);

    box.show('Update ready', 'primary', { action: { label: 'Reload', run }, icon: 'sync', sticky: true });
    expect([card().className, card().getAttribute('role'), card().querySelector('.codicon')!.className]).toEqual(['toast toast-primary', 'status', 'codicon codicon-sync toast-icon']);
    expect(card().querySelector('[data-action="toast-action"]')!.className).toBe('dialog-button toast-action primary');
    vi.advanceTimersByTime(10 * TOAST_LONG_MS);
    expect(texts()).toEqual(['Update ready']);

    // Newer cards past three drop the oldest timed one, not the older sticky one.
    box.show('One.', 'default');
    box.show('Two.');
    box.show('Three.', 'default');
    expect(texts()).toEqual(['Update ready', 'Two.', 'Three.']);
    vi.advanceTimersByTime(TOAST_LONG_MS);
    expect(texts()).toEqual(['Update ready']);

    // Three sticky cards: a fourth card drops the oldest of them.
    box.show('Second sticky.', 'default', { sticky: true });
    box.show('Third sticky.', 'default', { sticky: true });
    box.show('Four.', 'default');
    expect(texts()).toEqual(['Second sticky.', 'Third sticky.', 'Four.']);

    // Its × closes it; a danger card's action is a default button.
    card().querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.click();
    expect(texts()).toEqual(['Third sticky.', 'Four.']);
    box.show('Not sent.', 'danger', { action: { label: 'Retry', run } });
    expect(card(2).querySelector('[data-action="toast-action"]')!.className).toBe('dialog-button toast-action');
    box.close();
  });

  it('re-shows a card with its new options: at the bottom, with its new tone, icon, action and time', () => {
    const box = toast(host);

    box.show('Update ready', 'primary', { action: { label: 'Reload', run: vi.fn() }, icon: 'sync', sticky: true });
    box.show('Other.', 'default');
    box.show('Update ready', 'default');
    expect(texts()).toEqual(['Other.', 'Update ready']);
    expect([card(1).className, card(1).querySelector('.codicon')!.className, card(1).querySelector('[data-action="toast-action"]')]).toEqual(['toast toast-default', 'codicon codicon-info toast-icon', null]);
    vi.advanceTimersByTime(TOAST_MS);
    expect(host.querySelector('.toast')).toBeNull();
    box.close();
  });

  it.each(['touch', 'mouse'])('runs its action from a %s press that drifts, and stays through a drag past its width', (pointerType) => {
    const box = toast(host);
    const run = vi.fn();

    box.show('Update ready.', 'primary', { action: { label: 'Reload', run } });
    Object.defineProperty(card(), 'offsetWidth', { value: 300 });
    pointer(card(), 'pointerdown', 0, 0, pointerType);
    pointer(card(), 'pointermove', 400, 40, pointerType);
    pointer(card(), 'pointerup', 400, 40, pointerType);
    expect(texts()).toEqual(['Update ready.']);

    const button = card().querySelector<HTMLButtonElement>('[data-action="toast-action"]')!;

    pointer(button, 'pointerdown', 100, 1_000, pointerType);
    pointer(button, 'pointermove', 112, 1_040, pointerType);
    pointer(button, 'pointerup', 112, 1_080, pointerType);
    button.click();
    expect(run).toHaveBeenCalledOnce();
    box.close();
  });

  it('shows a refusal, and closes only refusals when it is withdrawn', () => {
    const box = toast(host);

    box.refuse('The source was not changed.');
    expect(card().className).toBe('toast toast-danger');
    expect(texts()).toEqual(['The source was not changed.']);
    box.refuse(null);
    expect(host.querySelector('.toast')).toBeNull();
    box.show('Sent.', 'default');
    box.refuse(null);
    expect(texts()).toEqual(['Sent.']);
    box.close();
  });

  it("routes showToast and clearToast to the page's toast while it is open, and to nothing after", () => {
    showToast('Before the page.');
    expect(host.querySelector('.toast')).toBeNull();

    const box = toast(host);

    showToast('The server is not reachable. Try again.');
    expect(box.current()).toMatchObject({ text: 'The server is not reachable. Try again.', tone: 'danger', action: null });
    showToast('Sent.', 'default');
    clearToast('danger');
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
