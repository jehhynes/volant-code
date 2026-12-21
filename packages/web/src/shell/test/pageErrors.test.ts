import { describe, expect, it } from 'vitest';
import { PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import type { PageErrorLine } from '@volant/shared/routes/logRoutes';
import { framesOf, PAGE_ERROR_REPEAT_MS, PAGE_ERRORS_WAITING, pageErrors } from '../pageErrors.js';

type Answer = { value: { logged: boolean } } | { failed: { status: number; body: Record<string, unknown> } };

/** The page's errors over a connection the test turns on and off; each line sent waits for the test's answer. */
function start(options: { throwing?: boolean } = {}) {
  const clock = { at: 10_000 };
  const sent: Array<{ line: PageErrorLine; answer: (answer: Answer) => void }> = [];
  const listeners = new Set<() => void>();
  const window = new EventTarget();
  const closing = new AbortController();
  let connected = true;

  pageErrors(
    {
      callRoute: (route, line) => {
        expect(route).toBe(PAGE_ERROR);
        if (options.throwing === true) throw new Error('the route failed');
        return new Promise((resolve) => void sent.push({ line, answer: resolve }));
      },
      connection: {
        connected: () => connected,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
      installed: () => false,
      now: () => clock.at,
      browser: { userAgent: 'Mozilla/5.0 (iPhone)', onLine: true },
      window: window as unknown as Window,
    },
    closing.signal,
  );

  const throwError = (error: unknown, place: { filename?: string; lineno?: number; colno?: number } = {}): void =>
    void window.dispatchEvent(Object.assign(new Event('error'), { error, ...place }));
  const reject = (reason: unknown): void => void window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));

  return {
    sent,
    clock,
    throwError,
    reject,
    listeners,
    connect: (on: boolean): void => {
      connected = on;
      for (const listener of listeners) listener();
    },
    close: () => closing.abort(),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const ok: Answer = { value: { logged: true } };
const DRAFT = 'please call Alex about the invoice';

/** An error whose message holds draft text and whose stack names files with a query and a hash. */
const failure = (name = 'TypeError', line = 12): Error => {
  const error = new Error(`Could not save ${DRAFT}`);

  error.name = name;
  error.stack = [
    `${name}: Could not save ${DRAFT}`,
    `    at startDictation (https://pc.tail.ts.net/assets/index-3f2a.js?draft=${encodeURIComponent(DRAFT)}:${line}:4410)`,
    '    at https://pc.tail.ts.net/assets/index-3f2a.js#words:9:88',
  ].join('\n');
  return error;
};

describe("the page's errors in the server log", () => {
  it('reduces Chrome, Safari and Firefox stacks to function@file:line:col frames with no path, query or hash', () => {
    expect(framesOf('TypeError: x\n    at go (https://h/a/b.js?q=1:1:2)\n    at https://h/c.js:3:4\n    at new Thing (https://h/d.js#x:5:6)')).toEqual(['go@b.js:1:2', '?@c.js:3:4', 'newThing@d.js:5:6']);
    expect(framesOf('go@https://h/a/b.js:1:2\nglobal code@https://h/c.js?x=y:3:4\n@https://h/e.js:7:8\n[native code]')).toEqual(['go@b.js:1:2', 'globalcode@c.js:3:4', '?@e.js:7:8']);
    expect(framesOf(Array.from({ length: 12 }, (_, i) => `f${i}@https://h/a.js:${i + 1}:1`).join('\n'))).toHaveLength(8);
  });

  it('sends an uncaught error and an unhandled rejection with their names and frames, never their messages or values', async () => {
    const { sent, throwError, reject } = start();

    throwError(failure());
    sent[0]!.answer(ok);
    await flush();
    reject(`Could not save ${DRAFT}`);
    sent[1]!.answer(ok);
    await flush();
    reject({ draft: DRAFT });

    expect(sent.map(({ line }) => line)).toEqual([
      { kind: 'error', name: 'TypeError', frames: ['startDictation@index-3f2a.js:12:4410', '?@index-3f2a.js:9:88'], browser: 'Mozilla/5.0 (iPhone)', installed: false, lateMs: 0 },
      { kind: 'rejection', name: 'string', frames: [], browser: 'Mozilla/5.0 (iPhone)', installed: false, lateMs: 0 },
      { kind: 'rejection', name: 'object', frames: [], browser: 'Mozilla/5.0 (iPhone)', installed: false, lateMs: 0 },
    ]);

    for (const { line } of sent) {
      expect(JSON.stringify(line)).not.toMatch(/Alex|invoice|draft|words/);
      expect(PAGE_ERROR.input.parse(line)).toHaveProperty('value');
    }
  });

  it('never takes words shaped as a frame from the message, on one line or several, nor a frame outside a script or page', async () => {
    const { sent, throwError } = start();
    const shaped = new Error('please call Alex@example.com:12:34\n    at Invoice (https://h/assets/notes.js:1:2)');

    shaped.stack = `Error: ${shaped.message}\n    at save (https://h/assets/app.js:3:4)`;
    throwError(shaped);
    expect(sent[0]!.line.frames).toEqual(['save@app.js:3:4']);
    expect(framesOf('Alex@example.com:12:34')).toEqual([]);

    // A message that is part of a frame's URL leaves the URL whole, so its query is still dropped.
    const delimiter = Object.assign(new Error('?'), { stack: 'Error: ?\n    at save (https://h/assets/app.js?draft=private.js:5:6)' });

    throwError(delimiter);
    sent[0]!.answer(ok);
    await flush();
    expect(sent[1]!.line.frames).toEqual(['save@app.js:5:6']);
  });

  it("sends a stackless error's place, as a cross-origin script's, and an odd name as Error", async () => {
    const { sent, throwError } = start();
    const odd = Object.assign(new Error('x'), { name: 'Could not save my draft', stack: '' });

    throwError(null, { filename: 'https://h/assets/a.js?k=v', lineno: 3, colno: 7 });
    throwError(odd);
    sent[0]!.answer(ok);
    await flush();
    expect(sent.map(({ line }) => [line.name, line.frames])).toEqual([
      ['null', ['?@a.js:3:7']],
      ['Error', []],
    ]);
  });

  it("names an error event with no error by the browser's known message, never sending the message", async () => {
    const { sent, throwError } = start();

    throwError(null, { message: 'ResizeObserver loop completed with undelivered notifications.' } as never);
    throwError(null, { message: 'Script error.' } as never);
    throwError(null, { message: `Uncaught ${DRAFT}` } as never);
    throwError(failure('TypeError'), { message: 'Script error.' } as never);

    for (let i = 0; i < 4; i++) {
      sent[i]!.answer(ok);
      await flush();
    }

    expect(sent.map(({ line }) => line.name)).toEqual(['ResizeObserverLoop', 'ScriptError', 'null', 'TypeError']);
    expect(JSON.stringify(sent.map(({ line }) => line))).not.toMatch(/ResizeObserver loop|Script error|Alex/);
  });

  it('sends the same error once a minute, and another at once', async () => {
    const { sent, clock, throwError } = start();
    const answerAll = async () => {
      for (const one of sent) one.answer(ok);
      await flush();
    };

    throwError(failure());
    await answerAll();
    throwError(failure());
    throwError(failure('RangeError'));
    await answerAll();
    clock.at += PAGE_ERROR_REPEAT_MS;
    throwError(failure());
    await answerAll();

    expect(sent.map(({ line }) => line.name)).toEqual(['TypeError', 'RangeError', 'TypeError']);
  });

  it(`waits for the connection, keeping the newest ${PAGE_ERRORS_WAITING}, and says how late each went`, async () => {
    const { sent, clock, throwError, connect } = start();

    connect(false);
    for (let i = 0; i < PAGE_ERRORS_WAITING + 2; i++) throwError(failure('TypeError', i + 1));
    expect(sent).toEqual([]);
    clock.at += 4_000;
    connect(true);

    for (let i = 0; i < PAGE_ERRORS_WAITING; i++) {
      sent[i]!.answer(ok);
      await flush();
    }

    expect(sent.map(({ line }) => [line.frames[0], line.lateMs])).toEqual(Array.from({ length: PAGE_ERRORS_WAITING }, (_, i) => [`startDictation@index-3f2a.js:${i + 3}:4410`, 4_000]));
  });

  it('tries an unsent error again when the connection came back while it was on its way', async () => {
    const { sent, throwError, connect } = start();

    throwError(failure());
    connect(false);
    connect(true);
    sent[0]!.answer({ failed: { status: 0, body: {} } });
    await flush();
    expect(sent).toHaveLength(2);
  });

  it('keeps an unsent error through a dropped connection, and stops listening with the page', async () => {
    const { sent, throwError, connect, close, listeners } = start();

    throwError(failure());
    sent[0]!.answer({ failed: { status: 0, body: {} } });
    await flush();
    connect(true);
    expect(sent).toHaveLength(2);
    close();
    expect(listeners.size).toBe(0);
    throwError(failure('RangeError'));
    expect(sent).toHaveLength(2);
  });

  it('drops a failure while reporting, raising nothing and reporting nothing more', async () => {
    const { throwError } = start({ throwing: true });

    expect(() => throwError(failure())).not.toThrow();
    await flush();
    expect(() => throwError(failure('RangeError'))).not.toThrow();
  });
});
