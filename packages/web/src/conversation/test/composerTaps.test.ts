import { afterEach, describe, expect, it, vi } from 'vitest';
import { composerTaps, partOf, TAP_REPEAT_MS, TAP_TRACE_CHARS, TAP_WAIT_MS } from '../composerTaps.js';
import type { TapControl, TapState } from '../composerTaps.js';

/** A box in the viewport: Send at x 100 to 140, the mic at x 50 to 90, both y 0 to 40. */
let BOXES: Record<TapControl, { left: number; right: number }>;

function start(states: Partial<Record<TapControl, Partial<TapState>>> = {}) {
  vi.useFakeTimers();
  BOXES = { send: { left: 100, right: 140 }, mic: { left: 50, right: 90 } };

  const host = document.createElement('div');
  const send = document.createElement('button');
  const mic = document.createElement('button');
  const footer = document.createElement('div');
  const end = document.createElement('div');
  const micHost = document.createElement('span');

  host.className = 'composer';
  footer.className = 'composer-footer';
  end.className = 'composer-end';
  micHost.className = 'composer-mic';
  send.className = 'send';
  mic.className = 'mic';
  micHost.append(mic);
  end.append(micHost, send);
  footer.append(end);
  host.append(footer);
  document.body.append(host);

  const marks: Record<TapControl, number> = { send: 0, mic: 0 };
  const reports: Array<{ problem: string; trace: string }> = [];
  const closing = new AbortController();
  /** The element at every point, as a layer over the buttons; null hits the button under the point. */
  let over: Element | null = null;
  let tail = '';
  let at = 0;

  vi.spyOn(performance, 'now').mockImplementation(() => at);

  const taps = composerTaps(
    {
      document,
      window,
      control: (which) => (which === 'send' ? send : mic),
      box: (element) => {
        const box = BOXES[element === send ? 'send' : 'mic'];

        return { ...box, top: 0, bottom: 40, width: box.right - box.left, height: 40 };
      },
      hit: (x) => over ?? (x >= 100 ? send : x >= 50 ? mic : document.body),
      state: (which) => ({ mode: which === 'send' ? 'send' : 'mic:off', disabled: false, why: [], detail: 'sendingMs=- draftMs=- conn=live', ...states[which] }),
      mark: (which) => String(marks[which]),
      drawn: () => '3/3',
      tail: (which) => (which === 'mic' ? tail : ''),
      report: (problem, trace) => void reports.push({ problem, trace }),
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
    taps,
    abort: () => closing.abort(),
    send,
    mic,
    marks,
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
    setTail: (text: string): void => {
      tail = text;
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

    page.send.addEventListener('click', () => page.marks.send++);
    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('logs a tap that did nothing, with what it hit, its click and how it ended', () => {
    const page = start({ send: { disabled: true, why: ['sending:reply'], detail: 'sendingMs=41234 draftMs=- conn=live' } });

    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toHaveLength(1);
    expect(page.reports[0]!.problem).toBe('send-dead');
    expect(page.reports[0]!.trace).toBe(
      'ptr=touch mode=send disabled=1 why=sending:reply sendingMs=41234 draftMs=- conn=live hitDown=send hitUp=send click=1 end=up pressMs=50 lagMs=0 drawn=3/3',
    );
    page.close();
  });

  it('ignores a press outside both buttons', () => {
    const page = start();

    page.tap(document.body, 10);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('names a layer over the mic, even when the layer drives the same mic', () => {
    const page = start();
    const layer = document.createElement('button');

    layer.className = 'hold-talk';
    document.body.append(layer);
    layer.addEventListener('pointerdown', () => page.marks.mic++);
    page.cover(layer);
    page.tap(layer, 70);
    page.wait();

    expect(page.reports.map((one) => one.problem)).toEqual(['mic-dead']);
    expect(page.reports[0]!.trace).toContain('hitDown=hold-talk hitUp=hold-talk click=0');
    page.close();
  });

  it('is not settled by an outcome outside its own events', () => {
    const page = start();

    page.tap(page.send, 120);
    page.marks.send++;
    page.wait();

    expect(page.reports.map((one) => one.problem)).toEqual(['send-dead']);
    page.close();
  });

  it('logs the first of two quick taps when only the second acted', () => {
    const page = start();
    let taps = 0;

    page.send.addEventListener('click', () => taps++ === 1 && page.marks.send++);
    page.tap(page.send, 120, 1);
    page.wait(100);
    page.tap(page.send, 120, 2);
    page.wait();

    expect(page.reports).toHaveLength(1);
    expect(page.reports[0]!.trace).toContain('end=up');
    page.close();
  });

  it('is not settled by a second pointer', () => {
    const page = start();

    page.send.addEventListener('pointerdown', (event) => (event as PointerEvent).pointerId === 2 && page.marks.send++);
    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(page.send, 'pointerdown', 120, 2, false);
    page.pointer(page.send, 'pointerup', 120, 1);
    page.wait();

    expect(page.reports.map((one) => one.problem)).toEqual(['send-dead']);
    page.close();
  });

  it('logs a press whose release never came, as replaced or by the window losing focus', () => {
    const page = start();

    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(page.mic, 'pointerdown', 70, 2);
    window.dispatchEvent(new Event('blur'));

    expect(page.reports.map((one) => [one.problem, /end=(\S+)/.exec(one.trace)![1]])).toEqual([
      ['send-dead', 'replaced'],
      ['mic-dead', 'blur'],
    ]);
    page.close();
  });

  it('logs nothing for Send with an empty box, whatever else keeps it off', () => {
    const page = start({ send: { disabled: true, why: ['conversation:none', 'empty'] } });

    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('logs the same reasons once a minute, as the send they wait on ages', () => {
    const page = start({
      send: {
        why: ['sending:reply'],
        get detail() {
          return `sendingMs=${performance.now()}`;
        },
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
      page.marks.send++;
    });
    page.tap(page.send, 120);
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it("keeps the press's fields before a long dictation tail, and names no page id or class", () => {
    const page = start();
    const odd = document.createElement('div');

    odd.id = 'secret-id';
    odd.className = 'secret-class';
    document.body.append(odd);
    page.cover(odd);
    page.setTail(`${'x'.repeat(3_000)}END`);
    page.tap(page.mic, 70);
    page.wait();

    const trace = page.reports[0]!.trace;

    expect(trace.length).toBeLessThanOrEqual(TAP_TRACE_CHARS);
    expect(trace).toMatch(/^ptr=touch mode=mic:off .* hitDown=div hitUp=div .* drawn=3\/3 \| …x+END$/);
    expect(trace).not.toMatch(/secret/);
    page.close();
  });

  it('measures how late its check ran', () => {
    const page = start();

    page.tap(page.send, 120);
    page.wait(TAP_WAIT_MS + 250);

    expect(page.reports[0]!.trace).toContain('lagMs=250');
    page.close();
  });
});

describe('composer taps, settled only by their own press', () => {
  it("is not settled by a keyboard's click or another pointer's click after a dead tap", () => {
    const page = start();

    page.send.addEventListener('click', () => page.marks.send++);
    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(page.send, 'pointerup', 120, 1);
    page.send.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    page.send.dispatchEvent(Object.assign(new MouseEvent('click', { bubbles: true, detail: 1 }), { pointerId: 9 }));
    page.wait();

    expect(page.reports.map((one) => one.trace.match(/click=\d/)![0])).toEqual(['click=0']);
    page.close();
  });

  it("keeps a dead mic tap's dictation trace when a later press starts another", () => {
    const page = start();

    page.setTail('first-trace');
    page.tap(page.mic, 70, 1);
    page.setTail('second-trace');
    page.mic.addEventListener('pointerdown', () => page.marks.mic++);
    page.tap(page.mic, 70, 2);
    page.wait();

    expect(page.reports.map((one) => one.trace.split(' | ')[1])).toEqual(['first-trace']);
    page.close();
  });

  it('is settled by a hold its control entered on a timer, even when the window then loses focus', () => {
    const page = start();

    page.pointer(page.mic, 'pointerdown', 70, 1);
    page.wait(300);
    page.taps.settle('mic');
    window.dispatchEvent(new Event('blur'));
    page.wait();

    expect(page.reports).toEqual([]);
    page.close();
  });

  it('takes a press dragged off Send and released away as no tap, so a dead tap after it still logs', () => {
    const page = start({ send: { disabled: true, why: ['sending:reply'] } });

    page.pointer(page.send, 'pointerdown', 120, 1);
    page.pointer(document.body, 'pointerup', 10, 1);
    page.wait();
    expect(page.reports).toEqual([]);

    page.tap(page.send, 120, 2);
    page.wait();
    expect(page.reports.map((one) => one.problem)).toEqual(['send-dead']);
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
  it('is not settled by a hold a layer over the mic entered', () => {
    const page = start();
    const layer = document.createElement('button');

    layer.className = 'hold-talk';
    document.body.append(layer);
    page.cover(layer);
    page.pointer(layer, 'pointerdown', 70, 1);
    page.wait(300);
    page.taps.settle('mic');
    page.pointer(layer, 'pointerup', 70, 1);
    page.wait();

    expect(page.reports.map((one) => one.problem)).toEqual(['mic-dead']);
    page.close();
  });

  it("keeps the trace from the tap's own events when a dictation starts elsewhere before it is judged", () => {
    const page = start();

    page.setTail('first-trace');
    page.tap(page.mic, 70);
    page.setTail('other-trace');
    page.wait();

    expect(page.reports.map((one) => one.trace.split(' | ')[1])).toEqual(['first-trace']);
    page.close();
  });

  it('judges a release where the button was pressed, though a redraw moved it', () => {
    const page = start();

    page.pointer(page.send, 'pointerdown', 120, 1);
    BOXES.send = { left: 300, right: 340 };
    page.pointer(page.send, 'pointerup', 120, 1);
    page.wait();

    expect(page.reports.map((one) => /end=(\S+)/.exec(one.trace)![1])).toEqual(['up']);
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
