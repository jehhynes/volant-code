import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIP_DELAY_MS, TIP_HOLD_MS, TIP_LINGER_MS, TIP_WARM_MS, tipOf, tips } from '../tip.js';

describe("the page's tooltip (tip.ts)", () => {
  let tip: HTMLElement;
  let listening: AbortController;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <button class="a" data-tip="More actions" aria-label="More actions"><span class="codicon"></span></button>
      <button class="b" data-tip="Settings" aria-describedby="own"></button>
      <span class="name" data-tip="Northwind">Northwind</span>
      <button class="mic" data-hold data-tip="Hold to talk"></button>
      <p class="plain">No tip</p>
      <div id="tip" class="tip" role="tooltip" hidden></div>`;
    tip = document.getElementById('tip')!;
    listening = new AbortController();
    tips(tip, listening.signal);
  });

  afterEach(() => {
    listening.abort();
    vi.useRealTimers();
  });

  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const pointer = (target: EventTarget, type: string, init: { pointerType?: string; x?: number; y?: number; related?: Element | null } = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true });

    Object.defineProperties(event, { pointerType: { value: init.pointerType ?? 'mouse' }, clientX: { value: init.x ?? 0 }, clientY: { value: init.y ?? 0 }, relatedTarget: { value: init.related ?? null } });
    target.dispatchEvent(event);
    return event;
  };
  const shown = () => (tip.hidden ? null : tip.textContent);

  it('shows after the mouse rests 500 ms, then at once for the next control until 300 ms pass with none, naming the tip while it shows', async () => {
    pointer($('.a .codicon'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS - 1);
    expect(shown()).toBeNull();
    // Moving within the control keeps its wait.
    pointer($('.a'), 'pointerover');
    vi.advanceTimersByTime(1);
    expect(shown()).toBe('More actions');
    expect($('.a').getAttribute('aria-describedby')).toBe('tip');

    pointer($('.a'), 'pointerout', { related: $('.b') });
    pointer($('.b'), 'pointerover');
    expect(shown()).toBe('Settings');
    expect([$('.a').hasAttribute('aria-describedby'), $('.b').getAttribute('aria-describedby')]).toEqual([false, 'own tip']);
    pointer($('.b'), 'pointerout', { related: $('.plain') });
    expect([shown(), $('.b').getAttribute('aria-describedby')]).toEqual([null, 'own']);
    vi.advanceTimersByTime(TIP_WARM_MS);
    pointer($('.a'), 'pointerover');
    expect(shown()).toBeNull();
    // Leaving before the wait ends shows nothing.
    pointer($('.a'), 'pointerout', { related: $('.plain') });
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
  });

  it('hides on a press, which keeps the pressed control quiet until the mouse leaves it, on Escape alone, on a scroll, and when the control leaves the page', async () => {
    const show = () => {
      pointer($('.a'), 'pointerover');
      vi.advanceTimersByTime(TIP_DELAY_MS);
      expect(shown()).toBe('More actions');
    };

    show();
    pointer($('.a'), 'pointerdown');
    expect(shown()).toBeNull();
    pointer($('.a .codicon'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
    pointer($('.a'), 'pointerout', { related: $('.plain') });
    pointer($('.plain'), 'pointermove');
    vi.advanceTimersByTime(TIP_WARM_MS);

    show();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const after = vi.fn();

    document.addEventListener('keydown', after);
    $('.a').dispatchEvent(escape);
    expect([shown(), escape.defaultPrevented, after.mock.calls.length]).toEqual([null, true, 0]);
    // With no tip, Escape goes on.
    $('.a').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(after).toHaveBeenCalledOnce();
    document.removeEventListener('keydown', after);

    pointer($('.a'), 'pointerout', { related: $('.plain') });
    vi.advanceTimersByTime(TIP_WARM_MS);
    show();
    document.dispatchEvent(new Event('scroll'));
    expect(shown()).toBeNull();

    vi.advanceTimersByTime(TIP_WARM_MS);
    pointer($('.a'), 'pointerout', { related: $('.plain') });
    show();
    $('.a').setAttribute('data-tip', 'Fewer actions');
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toBe('Fewer actions');
    $('.a').remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toBeNull();
  });

  it('stays away from a tapped or clicked control that redraws under a still mouse, as Windows leaves the mouse where a finger tapped, until the mouse moves off it', () => {
    for (const pointerType of ['touch', 'mouse']) {
      pointer($('.mic'), 'pointerdown', { pointerType });
      pointer($('.mic'), 'pointerup', { pointerType });
      // The browser's own events for the control drawn again.
      pointer($('.mic'), 'pointerout');
      pointer($('.mic'), 'pointerover');
      vi.advanceTimersByTime(TIP_DELAY_MS);
      expect(shown(), pointerType).toBeNull();

      pointer($('.mic'), 'pointerout', { related: $('.plain') });
      pointer($('.plain'), 'pointermove');
      pointer($('.mic'), 'pointerover');
      vi.advanceTimersByTime(TIP_DELAY_MS);
      expect(shown(), pointerType).toBe('Hold to talk');
    }
  });

  it('shows a tip that repeats the text only while the text is cut off', () => {
    const name = $('.name');

    expect(tipOf(name)).toBeNull();
    Object.defineProperty(name, 'scrollWidth', { value: 120 });
    Object.defineProperty(name, 'clientWidth', { value: 80 });
    expect(tipOf(name)).toBe('Northwind');
    expect(tipOf($('.a'))).toBe('More actions');
  });

  it('shows on a long press of a finger held still, until 1.5 s after it lifts, and drops the click it ends with; not on a hold control', () => {
    const clicked = vi.fn();

    $('.a').addEventListener('click', clicked);
    pointer($('.a'), 'pointerdown', { pointerType: 'touch', x: 10, y: 10 });
    vi.advanceTimersByTime(TIP_HOLD_MS);
    expect(shown()).toBe('More actions');
    pointer($('.a'), 'pointerup', { pointerType: 'touch', x: 10, y: 10 });
    $('.a').click();
    expect(clicked).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TIP_LINGER_MS);
    expect(shown()).toBeNull();

    // A tap clicks; a finger that moves shows nothing.
    pointer($('.a'), 'pointerdown', { pointerType: 'touch', x: 10, y: 10 });
    pointer($('.a'), 'pointerup', { pointerType: 'touch', x: 10, y: 10 });
    $('.a').click();
    expect(clicked).toHaveBeenCalledOnce();
    pointer($('.a'), 'pointerdown', { pointerType: 'touch', x: 10, y: 10 });
    pointer($('.a'), 'pointermove', { pointerType: 'touch', x: 30, y: 10 });
    vi.advanceTimersByTime(TIP_HOLD_MS);
    expect(shown()).toBeNull();

    pointer($('.mic'), 'pointerdown', { pointerType: 'touch' });
    vi.advanceTimersByTime(TIP_HOLD_MS);
    expect(shown()).toBeNull();
    // A finger's hover shows nothing.
    pointer($('.a'), 'pointerover', { pointerType: 'touch' });
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
  });
});
