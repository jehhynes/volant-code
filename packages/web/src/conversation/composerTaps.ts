// Logs a tap on the composer's Send or mic that did nothing, so a button that stops answering can be told apart: a layer over it, a press the
// browser took, a click that never came, or a state that blocks it, such as a send that never answered. A press inside the button's box starts
// a watch; only a change the button's own events made, while they reach the button, settles it, so another tap, another pointer or a layer
// that acts never hides a dead one. No text, word, file name, id or class from the page goes in the line.

/** The composer's two buttons this watches. */
export type TapControl = 'send' | 'mic';

/** How long after a press ends a watch that nothing settled is logged, giving the click after the release time to come. */
export const TAP_WAIT_MS = 700;
/** How long the same control, mode and reasons are logged once. */
export const TAP_REPEAT_MS = 60_000;
/** The longest trace the line takes, under the log's own limit, so its cut never drops the press's fields before the dictation's tail. */
export const TAP_TRACE_CHARS = 1_900;

/** A control's state at a press, before its handlers run. */
export interface TapState {
  /** What the control does now, as `send`, `stop` or `mic:off`. */
  readonly mode: string;
  readonly disabled: boolean;
  /** Why it may not act, as stable codes such as `sending:reply` or `offline:connecting`, without ages; `empty` for an empty box's Send, which never acts. */
  readonly why: readonly string[];
  /** Ages and counts for the line, as `sendingMs=41234`, which the repeat check leaves out. */
  readonly detail: string;
}

export interface ComposerTapsPorts {
  readonly document: Pick<Document, 'addEventListener' | 'visibilityState'>;
  readonly window: Pick<Window, 'addEventListener'>;
  /** The control's button while it shows, else null. */
  control(which: TapControl): Element | null;
  /** A control's box in the viewport, as `getBoundingClientRect`. */
  box(element: Element): Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;
  /** The element at a point of the viewport, as `document.elementFromPoint`. */
  hit(x: number, y: number): Element | null;
  state(which: TapControl): TapState;
  /** A value that changes whenever the control acts: a send, a refusal shown or an interrupt for Send; the dictation's state for the mic. */
  mark(which: TapControl): string;
  /** How many draws of the composer started and finished, as `812/812`. */
  drawn(): string;
  /** The end of the mic's dictation trace; '' for Send. */
  tail(which: TapControl): string;
  report(problem: string, trace: string): void;
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

/** Page parts a tap can land on, first match by `closest`; anything else is named by its tag. */
const PARTS: ReadonlyArray<readonly [string, string]> = [
  ['.composer-end .send', 'send'],
  ['.composer-mic .mic', 'mic'],
  ['.hold-talk-line', 'hold-talk-line'],
  ['.hold-talk', 'hold-talk'],
  ['.mic-hold-line', 'mic-hold-line'],
  ['.composer-menu', 'composer-list'],
  ['.composer-input', 'composer-box'],
  ['.composer-footer', 'composer-footer'],
  ['.composer', 'composer'],
  ['.toast', 'toast'],
  ['#tip', 'tip'],
  ['[role="menu"]', 'menu'],
  ['dialog, [role="dialog"]', 'dialog'],
  ['.question-card', 'question-card'],
];

/** A page part's name for the line: one from `PARTS`, else its tag; `none` for no element. */
export function partOf(element: Element | null): string {
  if (element === null) {
    return 'none';
  }

  for (const [selector, name] of PARTS) {
    if (element.closest(selector) !== null) return name;
  }

  return element.tagName.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'element';
}

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

type End = 'up' | 'away' | 'cancel' | 'lost-capture' | 'blur' | 'hidden' | 'replaced';

interface Watch {
  readonly which: TapControl;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly at: number;
  readonly state: TapState;
  readonly hitDown: string;
  /** The button's box at the press, so a release is judged against where it was pressed, not where a redraw moved it. */
  readonly box: Box;
  hitUp: string;
  click: boolean;
  settled: boolean;
  end: End | null;
  endedAt: number;
  /** The mic's dictation trace after the press's own last event, before a later dictation can clear it. */
  tail: string;
}

/** What the composer tells the watch outside a button's events. */
export interface ComposerTaps {
  /** The control acted on its own timer, as the mic entering a hold: the press under way on it is settled, if it landed on the control itself. */
  settle(which: TapControl): void;
}

export function composerTaps(ports: ComposerTapsPorts, signal: AbortSignal): ComposerTaps {
  let watch: Watch | null = null;
  /** The timers waiting, all cleared with the page. */
  const timers = new Set<unknown>();
  const later = (run: () => void, ms: number): void => {
    const timer = ports.setTimeout(() => {
      timers.delete(timer);
      if (!signal.aborted) run();
    }, ms);

    timers.add(timer);
  };
  /** The watch's own event being dispatched and the control's mark before its handlers ran. */
  let open: { event: Event; watch: Watch; before: string } | null = null;
  /** When each control, mode and reasons was last logged. */
  const logged = new Map<string, number>();

  const boxOf = (which: TapControl): Box | null => {
    const element = ports.control(which);

    return element === null ? null : ports.box(element);
  };
  const within = (box: Box | null, x: number, y: number): boolean => box !== null && box.width > 0 && box.height > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  const targetsOwn = (one: Watch, event: Event): boolean => {
    const element = ports.control(one.which);

    return element !== null && event.target instanceof Node && element.contains(event.target);
  };
  /** Reads the mark before the handlers of the watch's own event that reaches its button; `close` compares it after them. */
  const begin = (one: Watch, event: Event): void => {
    close();

    if (targetsOwn(one, event)) {
      open = { event, watch: one, before: ports.mark(one.which) };
      // A handler that stops the event's propagation keeps it from the window: the next turn compares instead.
      later(() => open?.event === event && close(), 0);
    }
  };
  const close = (): void => {
    const was = open;

    open = null;

    if (was === null) {
      return;
    }

    if (ports.mark(was.watch.which) !== was.before) was.watch.settled = true;
    was.watch.tail = ports.tail(was.watch.which);
  };
  /** Logs the watch when nothing settled it, unless its box was empty, so Send had nothing to send. */
  const judge = (one: Watch): void => {
    if (watch === one) watch = null;

    if (one.settled || one.end === 'away' || one.state.why.includes('empty')) return;

    const now = ports.now();
    const key = `${one.which} ${one.state.mode} ${one.state.disabled} ${one.state.why.join(',')}`;
    const last = logged.get(key);

    if (last !== undefined && now - last < TAP_REPEAT_MS) {
      return;
    }

    logged.set(key, now);

    const lag = one.end === 'up' || one.end === 'cancel' || one.end === 'lost-capture' ? Math.max(0, Math.round(now - one.endedAt - TAP_WAIT_MS)) : 0;
    const fields = [
      `ptr=${one.pointerType.replace(/[^a-z]/g, '').slice(0, 10) || 'unknown'}`,
      `mode=${one.state.mode}`,
      `disabled=${one.state.disabled ? 1 : 0}`,
      `why=${one.state.why.join(',') || 'none'}`,
      one.state.detail,
      `hitDown=${one.hitDown}`,
      `hitUp=${one.hitUp}`,
      `click=${one.click ? 1 : 0}`,
      `end=${one.end ?? 'none'}`,
      `pressMs=${Math.max(0, Math.round(one.endedAt - one.at))}`,
      `lagMs=${lag}`,
      `drawn=${ports.drawn()}`,
    ].filter((field) => field !== '');
    const head = fields.join(' ');
    const tail = one.tail;
    const room = TAP_TRACE_CHARS - head.length - 3;
    const trace = tail === '' || room <= 1 ? head : `${head} | ${tail.length <= room ? tail : `…${tail.slice(tail.length - room + 1)}`}`;

    ports.report(one.which === 'send' ? 'send-dead' : 'mic-dead', trace.slice(0, TAP_TRACE_CHARS));
  };
  /** Ends the watch's press as `end`: judged after `TAP_WAIT_MS` for a release, at once where no click can follow. */
  const finish = (one: Watch, end: End, at: number): void => {
    if (one.end !== null) {
      return;
    }

    one.end = end;
    one.endedAt = at;
    // A press that ended with no event of its own on the button has the trace as it stands now.
    if (one.tail === '') one.tail = ports.tail(one.which);

    if (end === 'up' || end === 'away' || end === 'cancel' || end === 'lost-capture') {
      later(() => judge(one), TAP_WAIT_MS);
    } else {
      judge(one);
    }
  };
  const listen = (target: Pick<EventTarget, 'addEventListener'>, type: string, run: (event: Event) => void, capture: boolean): void =>
    target.addEventListener(type, run, { capture, signal });

  listen(
    ports.document,
    'pointerdown',
    (event) => {
      const press = event as PointerEvent;

      if (press.button !== 0 || press.isPrimary === false) {
        return;
      }

      // A press whose release never came ends as replaced by this one.
      if (watch !== null && watch.end === null) finish(watch, 'replaced', ports.now());

      const sendBox = boxOf('send');
      const micBox = boxOf('mic');
      const which: TapControl | null = within(sendBox, press.clientX, press.clientY) ? 'send' : within(micBox, press.clientX, press.clientY) ? 'mic' : null;

      if (which === null) {
        return;
      }

      const hit = partOf(ports.hit(press.clientX, press.clientY));
      const one: Watch = {
        which,
        pointerId: press.pointerId,
        pointerType: typeof press.pointerType === 'string' ? press.pointerType : '',
        at: ports.now(),
        state: ports.state(which),
        hitDown: hit,
        box: (which === 'send' ? sendBox : micBox)!,
        hitUp: 'none',
        click: false,
        settled: false,
        end: null,
        endedAt: 0,
        tail: '',
      };

      watch = one;
      begin(one, event);
    },
    true,
  );
  listen(
    ports.document,
    'pointerup',
    (event) => {
      const one = watch;
      const press = event as PointerEvent;

      if (one === null || one.end !== null || press.pointerId !== one.pointerId) {
        return;
      }

      one.hitUp = partOf(ports.hit(press.clientX, press.clientY));
      begin(one, event);
      // Released away from the button, as a press dragged off it: a gesture the operator took back, not a tap.
      finish(one, within(one.box, press.clientX, press.clientY) ? 'up' : 'away', ports.now());
    },
    true,
  );
  for (const [type, end] of [
    ['pointercancel', 'cancel'],
    ['lostpointercapture', 'lost-capture'],
  ] as const) {
    listen(
      ports.document,
      type,
      (event) => {
        const one = watch;

        if (one !== null && one.end === null && (event as PointerEvent).pointerId === one.pointerId) {
          begin(one, event);
          finish(one, end, ports.now());
        }
      },
      true,
    );
  }
  listen(
    ports.document,
    'click',
    (event) => {
      const one = watch;
      const id = (event as Partial<PointerEvent>).pointerId;

      // Only the click that follows the press's own release: not a keyboard's (`detail` 0), nor another pointer's.
      if (one !== null && one.end === 'up' && !one.click && (event as MouseEvent).detail !== 0 && (typeof id !== 'number' || id < 0 || id === one.pointerId) && targetsOwn(one, event)) {
        one.click = true;
        begin(one, event);
      }
    },
    true,
  );

  // After the button's handlers: whether its own event changed what it does.
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'click']) {
    listen(ports.window, type, (event) => open?.event === event && close(), false);
  }

  listen(ports.window, 'blur', () => watch !== null && watch.end === null && finish(watch, 'blur', ports.now()), false);
  listen(ports.document, 'visibilitychange', () => ports.document.visibilityState === 'hidden' && watch !== null && watch.end === null && finish(watch, 'hidden', ports.now()), false);
  signal.addEventListener('abort', () => {
    for (const timer of timers) ports.clearTimeout(timer);
    timers.clear();
  });

  return {
    settle(which) {
      if (watch !== null && watch.which === which && watch.hitDown === which && watch.end === null) watch.settled = true;
    },
  };
}
