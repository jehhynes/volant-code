import { afterEach, describe, expect, it, vi } from 'vitest';
import { composerTaps, partOf, TAP_REPEAT_MS, TAP_WAIT_MS } from '../composerTaps.js';
import type { TapState } from '../composerTaps.js';

/** Send's box in the viewport, at y 0 to 40. */
let sendBox: { left: number; right: number };

function start(state: Partial<TapState> = {}) {
  vi.useFakeTimers();
  sendBox = { left: 100, right: 140 };

  const host = document.createElement('div');
  const send = document.createElement('button');
  const footer = document.createElement('div');
  const end = document.createElement('div');

  host.className = 'composer';
  footer.className = 'composer-footer';
  end.className = 'composer-end';
  send.className = 'send';
  end.append(send);
  footer.append(end);
  host.append(footer);
  document.body.append(host);

  const acted = { times: 0 };
  const reports: string[] = [];
  const closing = new AbortController();
  /** The element at every point, as a layer over Send; null hits what is under the point. */
  let over: Element | null = null;
  let at = 0;

  vi.spyOn(performance, 'now').mockImplementation(() => at);

  composerTaps(
    {
      document,
      window,
      button: () => send,
      box: () => ({ ...sendBox, top: 0, bottom: 40, width: sendBox.right - sendBox.left, height: 40 }),
      hit: (x) => over ?? (x >= 100 ? send : document.body),
      state: () => ({ mode: 'send', disabled: false, why: [], detail: 'sendingMs=- draftMs=- conn=live', ...state }),
      mark: () => acted.times,
      drawn: () => '3/3',
      report: (trace) => void reports.push(trace),
      now: () => at,
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    },
    closing.signal,
  );

  const pointer = (target: Element, type: string, x: number, id = 1, primary = true): void => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 20, button: 0 });

    Object.defineProperty(event, 'pointerId', { value: id });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    Object.defineProperty(event, 'isPrimary', { value: primary });
    target.dispatchEvent(event);
  };

  return {
    abort: () => closing.abort(),
    send,
    acted,
    reports,
    pointer,
    /** A tap at x on `target`: press, release after 50 ms, and the click. */
    tap: (target: Element, x: number, id = 1): void => {
      pointer(target, 'pointerdown', x, id);
      at += 50;
      pointer(target, 'pointerup', x, id);
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    },
    wait: (ms = TAP_WAIT_MS): void => {
      at += ms;
      vi.advanceTimersByTime(ms);
    },
    cover: (element: Element | null): void => {
      over = element;
    },
    host,
    close: () => {
      closing.abort();
      host.remove();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('composer taps', () => {
  it('logs nothing for a tap whose own click acts', () => {
    const page = start();

    page.send.addEventListener('click', () => page.acted.times++);
    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('logs a tap that did nothing, with what it hit, its click and how it ended', () => {
    const page = start({ disabled: true, why: ['sending:reply'], detail: 'sendingMs=41234 draftMs=- conn=live' });

    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toHaveLength(1);
    expect(page.reports[0]).toBe(
      'ptr=touch mode=send disabled=1 why=sending:reply sendingMs=41234 draftMs=- conn=live hitDown=send hitUp=send click=1 end=up pressMs=50 lagMs=0 drawn=3/3',
    );
    page.close();
  });

  it('ignores a press outside Send', () => {
    const page = start();

    page.tap(document.body, 10);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('is not settled by an outcome outside its own events', () => {
    const page = start();

    page.tap(page.send, 120);
    page.acted.times++;
    page.wait();

    expect(page.reports).toHaveLength(1);
    page.close();
  });

  it('logs the first of two quick taps when only the second acted', () => {
    const page = start();
    let taps = 0;

    page.send.addEventListener('click', () => taps++ === 1 && page.acted.times++);
    page.tap(page.send, 120, 1);
    page.wait(100);
    page.tap(page.send, 120, 2);
    page.wait();

    expect(page.reports).toHaveLength(1);
    expect(page.reports[0]).toContain('end=up');
    page.close();
  });

  it('is not settled by a second pointer', () => {
    const page = start();

    page.send.addEventListener('pointerdown', (event) => (event as PointerEvent).pointerId === 2 && page.acted.times++);
    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(page.send, 'pointerdown', 120, 2, false);
    page.pointer(page.send, 'pointerup', 120, 1);
    page.wait();

    expect(page.reports).toHaveLength(1);
    page.close();
  });

  it('logs a press whose release never came, as replaced or by the window losing focus', () => {
    const page = start();

    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(page.send, 'pointerdown', 130, 2);
    window.dispatchEvent(new Event('blur'));

    // The same reasons a second time are not logged again.
    expect(page.reports.map((one) => /end=(\S+)/.exec(one)![1])).toEqual(['replaced']);
    page.wait(TAP_REPEAT_MS);
    page.pointer(page.send, 'pointerdown', 120, 3);
    window.dispatchEvent(new Event('blur'));
    expect(/end=(\S+)/.exec(page.reports[1]!)![1]).toBe('blur');
    page.close();
  });

  it('logs nothing for Send with an empty box, whatever else keeps it off', () => {
    const page = start({ disabled: true, why: ['conversation:none', 'empty'] });

    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('logs the same reasons once a minute, as the send they wait on ages', () => {
    const page = start({
      why: ['sending:reply'],
      get detail() {
        return `sendingMs=${performance.now()}`;
      },
    });

    for (let i = 0; i < 3; i++) {
      page.wait(10_000);
      page.tap(page.send, 120);
      page.wait();
    }

    expect(page.reports).toHaveLength(1);
    page.wait(TAP_REPEAT_MS);
    page.tap(page.send, 120);
    page.wait();
    expect(page.reports).toHaveLength(2);
    page.close();
  });

  it('counts a change made by a handler that stops the event', () => {
    const page = start();

    page.send.addEventListener('click', (event) => {
      event.stopPropagation();
      page.acted.times++;
    });
    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('names no page id or class', () => {
    const page = start();
    const odd = document.createElement('div');

    odd.id = 'secret-id';
    odd.className = 'secret-class';
    document.body.append(odd);
    page.cover(odd);
    page.tap(page.send, 120);
    page.wait();

    expect(page.reports[0]).toMatch(/ hitDown=div hitUp=div /);
    expect(page.reports[0]).not.toMatch(/secret/);
    page.close();
  });

  it('measures how late its check ran', () => {
    const page = start();

    page.tap(page.send, 120);
    page.wait(TAP_WAIT_MS + 250);

    expect(page.reports[0]).toContain('lagMs=250');
    page.close();
  });
});

describe('composer taps, settled only by their own press', () => {
  it("is not settled by a keyboard's click or another pointer's click after a dead tap", () => {
    const page = start();

    page.send.addEventListener('click', () => page.acted.times++);
    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(page.send, 'pointerup', 120, 1);
    page.send.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    page.send.dispatchEvent(Object.assign(new MouseEvent('click', { bubbles: true, detail: 1 }), { pointerId: 9 }));
    page.wait();

    expect(page.reports.map((one) => one.match(/click=\d/)![0])).toEqual(['click=0']);
    page.close();
  });

  it('takes a press dragged off Send and released away as no tap, so a dead tap after it still logs', () => {
    const page = start({ disabled: true, why: ['sending:reply'] });

    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(document.body, 'pointerup', 10, 1);
    page.wait();
    expect(page.reports).toEqual([]);

    page.tap(page.send, 120, 2);
    page.wait();
    expect(page.reports).toHaveLength(1);
    page.close();
  });

  it('logs nothing after the page closes, for every watch still waiting', () => {
    const page = start();

    page.tap(page.send, 120, 1);
    page.tap(page.send, 120, 2);
    page.abort();
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });
});

describe('composer taps, after review round 2', () => {
  it('judges a release where the button was pressed, though a redraw moved it', () => {
    const page = start();

    page.pointer(page.send, 'pointerdown', 120, 1);
    sendBox = { left: 300, right: 340 };
    page.pointer(page.send, 'pointerup', 120, 1);
    page.wait();

    expect(page.reports.map((one) => /end=(\S+)/.exec(one)![1])).toEqual(['up']);
    page.close();
  });
});

describe('partOf', () => {
  it('names a glyph inside a button by the button', () => {
    const button = document.createElement('button');
    const glyph = document.createElement('span');
    const holder = document.createElement('div');

    holder.className = 'composer-end';
    button.className = 'send';
    button.append(glyph);
    holder.append(button);

    expect(partOf(glyph)).toBe('send');
    expect(partOf(null)).toBe('none');
  });
});
