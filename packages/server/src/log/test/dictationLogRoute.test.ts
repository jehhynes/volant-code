import { describe, expect, it } from 'vitest';
import { DICTATION_END, DICTATION_PROBLEM, MIC_RELEASED, PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine } from '@volant/shared/routes/logRoutes';
import { declared } from '../../routes/test/declared.js';
import { DICTATION_LINES, DICTATION_WINDOW_MS, dictationLogRoutes, PAGE_ERROR_LINES } from '../dictationLogRoute.js';

const line: DictationEndLine = {
  mic: 'composer',
  cause: 'error:network',
  ms: 61_250,
  sinceResultMs: 820,
  results: 14,
  browser: 'Google Chrome 131 mobile',
  online: true,
  visible: true,
  focused: false,
  installed: true,
  connection: 'live',
  lateMs: 0,
};

function start() {
  const logged: string[] = [];
  const levels: string[] = [];
  const clock = { at: 1_000 };
  const [route, released, errored, problemRoute] = dictationLogRoutes((one, level = 'info') => void (logged.push(one), levels.push(level)), () => clock.at);
  const post = async (body: Record<string, unknown>, key = 'page-1') => declared(DICTATION_END, await route!.answer({ pageKey: key, opId: 'o1', ...body }, { key, remote: false }));
  const release = async (body: Record<string, unknown>, key = 'page-1') => declared(MIC_RELEASED, await released!.answer({ pageKey: key, opId: 'o1', ...body }, { key, remote: false }));

  const error = async (body: Record<string, unknown>, key = 'page-1') => declared(PAGE_ERROR, await errored!.answer({ pageKey: key, opId: 'o1', ...body }, { key, remote: false }));

  const problem = async (body: Record<string, unknown>, key = 'page-1') => declared(DICTATION_PROBLEM, await problemRoute!.answer({ pageKey: key, opId: 'o1', ...body }, { key, remote: false }));

  return { logged, levels, clock, route, post, release, error, problem };
}

describe('the page-dictation-end route', () => {
  it('writes one line to the server log for a dictation end, without words, saying how late a line came', async () => {
    const { logged, post } = start();

    expect(await post(line)).toEqual({ status: 200, body: { logged: true } });
    expect(await post({ ...line, mic: 'hold', cause: 'browser-end', sinceResultMs: null, connection: 'offline', installed: false, lateMs: 12_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=composer cause=error:network ran=61.3s sinceResult=0.8s results=14 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
      'Dictation ended: mic=hold cause=browser-end ran=61.3s sinceResult=none results=14 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=browser connection=offline sentLate=12.0s',
    ]);
  });

  it('says when the browser started, opened the mic and heard sound, and when the page said no words came, where the page sent them', async () => {
    const { logged, post } = start();

    expect(await post({ ...line, cause: 'stop', results: 0, sinceResultMs: null, startEventMs: 37, audioStartMs: 40, soundStartMs: null, noResultMs: 8_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=composer cause=stop ran=61.3s sinceResult=none results=0 startEvent=37ms audioStart=40ms soundStart=none noResultAfter=8000ms browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
    ]);
    expect(await post({ ...line, audioStartMs: -1 })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
  });

  it('says when a new recognition resumed the dictation, and how many results were final and how many rollovers and resumes it had', async () => {
    const { logged, post } = start();

    expect(await post({ ...line, resumed: true, finals: 6, rollovers: 1, resumes: 2 })).toEqual({ status: 200, body: { logged: true } });
    expect(await post({ ...line, cause: 'rollover', resumed: false, finals: 3, rollovers: 1, resumes: 0 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=composer cause=error:network resumed ran=61.3s sinceResult=0.8s results=14 finals=6 rollovers=1 resumes=2 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
      'Dictation ended: mic=composer cause=rollover ran=61.3s sinceResult=0.8s results=14 finals=3 rollovers=1 resumes=0 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
    ]);

    for (const body of [{ ...line, resumed: 'yes' }, { ...line, finals: -1 }, { ...line, rollovers: 1.5 }, { ...line, resumes: null }]) {
      expect(await post(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }
  });

  it("says how long a hold-to-talk press lasted, how far the finger moved and how far it was off the button, where the page sent them", async () => {
    const { logged, post } = start();

    expect(await post({ ...line, mic: 'hold', cause: 'cancel', results: 0, sinceResultMs: null, pressMs: 940, movedPx: 112, offPx: 64 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=hold cause=cancel ran=61.3s sinceResult=none results=0 pressed=0.9s moved=112px offButton=64px browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
    ]);

    for (const body of [{ ...line, movedPx: -1 }, { ...line, offPx: 1.5 }, { ...line, pressMs: null }]) {
      expect(await post(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }
  });

  it('refuses a line it does not read, an oversize browser name, a long or odd cause, or a negative or huge time', async () => {
    const { logged, post } = start();

    for (const body of [
      { ...line, mic: 'radio' },
      { ...line, browser: 'x'.repeat(121) },
      { ...line, cause: `error:${'x'.repeat(40)}` },
      { ...line, cause: 'stop now' },
      { ...line, cause: 'a\nDictation ended: forged' },
      { ...line, ms: -1 },
      { ...line, ms: 86_400_001 },
      { ...line, results: 1.5 },
      { ...line, words: undefined, online: 'yes' },
      {},
    ]) {
      expect(await post(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }

    expect(logged).toEqual([]);
  });

  it(`logs at most ${DICTATION_LINES} lines a minute from one page, then says how many it dropped`, async () => {
    const { logged, clock, post } = start();

    for (let i = 0; i < DICTATION_LINES + 5; i++) await post(line);
    expect(await post(line)).toEqual({ status: 200, body: { logged: false } });
    // Another page has its own limit.
    expect(await post(line, 'page-2')).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toHaveLength(DICTATION_LINES + 1);
    clock.at += DICTATION_WINDOW_MS;
    expect(await post(line)).toEqual({ status: 200, body: { logged: true } });
    expect(logged.slice(DICTATION_LINES + 1)).toEqual(['Dictation ended: 6 more lines from one page were not logged', expect.stringMatching(/^Dictation ended: mic=composer /)]);
  });

  it('says how the dictation had the microphone held open on iPhone and iPad, and how old it was, where the page sent them', async () => {
    const { logged, post } = start();

    expect(await post({ ...line, cause: 'stop', held: 'reused', heldAgeMs: 42_000, recAgeMs: 9_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(await post({ ...line, cause: 'error:not-allowed', held: 'opened', heldAgeMs: null })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=composer cause=stop ran=61.3s sinceResult=0.8s results=14 held=reused heldAgeMs=42000 recAgeMs=9000 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
      'Dictation ended: mic=composer cause=error:not-allowed ran=61.3s sinceResult=0.8s results=14 held=opened heldAgeMs=none browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
    ]);

    for (const body of [{ ...line, held: 'kept' }, { ...line, heldAgeMs: -1 }, { ...line, recAgeMs: -1 }]) {
      expect(await post(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }
  });

  it('writes one line for each release of the held microphone, within the same limit as the ends', async () => {
    const { logged, release, post } = start();
    const released = { reason: 'idle', heldMs: 305_250, dictations: 3, browser: 'Mozilla/5.0 (iPhone)', installed: true, lateMs: 0 };

    expect(await release(released)).toEqual({ status: 200, body: { logged: true } });
    expect(await release({ ...released, reason: 'hidden', installed: false, lateMs: 4_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual(['Microphone released: reason=idle held=305.3s dictations=3 browser="Mozilla/5.0 (iPhone)" app=installed', 'Microphone released: reason=hidden held=305.3s dictations=3 browser="Mozilla/5.0 (iPhone)" app=browser sentLate=4.0s']);

    for (const body of [{ ...released, reason: 'a\nforged' }, { ...released, heldMs: -1 }, { ...released, dictations: 1.5 }, {}]) {
      expect(await release(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }

    for (let i = 2; i < DICTATION_LINES; i++) await post(line);
    expect(await release(released)).toEqual({ status: 200, body: { logged: false } });
  });
});

describe("a dictation's trace and problems", () => {
  const trace = '+0 start +0 take:reused +31 onstart +2900 res i=0 n=1 new=0 live=14 +3000 stop +6000 stop-wait +6000 end:stop-wait';

  it('logs an end to diagnose as a warning with its trace, and others, from old pages too, as info without one', async () => {
    const { logged, levels, post } = start();

    expect(await post({ ...line, cause: 'stop-wait', notable: true, trace })).toEqual({ status: 200, body: { logged: true } });
    expect(await post(line)).toEqual({ status: 200, body: { logged: true } });
    expect(await post({ ...line, notable: false, trace: '' })).toEqual({ status: 200, body: { logged: true } });
    expect(logged[0]).toBe(`Dictation ended: mic=composer cause=stop-wait ran=61.3s sinceResult=0.8s results=14 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live trace="${trace}"`);
    expect(logged[2]).toBe(logged[1]);
    expect(levels).toEqual(['warn', 'info', 'info']);
  });

  it("logs a mic's problem as a warning with its trace, within the dictation lines' limit", async () => {
    const { logged, levels, problem, post } = start();
    const stuck = { mic: 'card', problem: 'stuck', trace, browser: 'Mozilla/5.0 (iPhone)', installed: true, lateMs: 2_000 };

    expect(await problem(stuck)).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([`Dictation problem: mic=card problem=stuck browser="Mozilla/5.0 (iPhone)" app=installed sentLate=2.0s trace="${trace}"`]);
    expect(levels).toEqual(['warn']);

    for (const body of [{ ...stuck, trace: 'a"b' }, { ...stuck, trace: 'a\nDictation ended: forged' }, { ...stuck, trace: 'x'.repeat(2_001) }, { ...stuck, problem: 'is stuck' }, { ...stuck, mic: 'radio' }]) {
      expect(await problem(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }

    for (let i = 1; i < DICTATION_LINES; i++) await post(line);
    expect(await problem(stuck)).toEqual({ status: 200, body: { logged: false } });
  });
});

describe('the page-error route', () => {
  const failure = { kind: 'error', name: 'TypeError', frames: ['startDictation@index-3f2a.js:12:4410', '?@index-3f2a.js:9:88'], browser: 'Mozilla/5.0 (iPhone)', installed: true, lateMs: 0 };

  it('writes one error line for an error the page did not catch, with its name and frames and no message', async () => {
    const { logged, levels, error } = start();

    expect(await error(failure)).toEqual({ status: 200, body: { logged: true } });
    expect(await error({ ...failure, kind: 'rejection', name: 'string', frames: [], installed: false, lateMs: 3_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Page error: kind=error name=TypeError at=startDictation@index-3f2a.js:12:4410,?@index-3f2a.js:9:88 browser="Mozilla/5.0 (iPhone)" app=installed',
      'Page error: kind=rejection name=string at=none browser="Mozilla/5.0 (iPhone)" app=browser sentLate=3.0s',
    ]);
    expect(levels).toEqual(['error', 'error']);
  });

  it('refuses a message, words, a query or a newline in a frame, too many frames, or an odd name', async () => {
    const { logged, error } = start();

    for (const body of [
      { ...failure, frames: ['save@app.js?draft=hello%20world:1:2'] },
      { ...failure, frames: ['save@https://pc/app.js:1:2'] },
      { ...failure, frames: ['could not save my draft@app.js:1:2'] },
      { ...failure, frames: ['save@app.js:1:2\nPage error: forged'] },
      { ...failure, frames: Array.from({ length: 9 }, () => 'a@b.js:1:2') },
      { ...failure, name: 'Could not save my draft' },
      { ...failure, kind: 'warning' },
      {},
    ]) {
      expect(await error(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }

    expect(logged).toEqual([]);
  });

  it(`logs at most ${PAGE_ERROR_LINES} errors a minute from one page, apart from its dictation lines`, async () => {
    const { logged, levels, clock, error, post } = start();

    for (let i = 0; i < PAGE_ERROR_LINES + 2; i++) await error(failure);
    expect(await error(failure)).toEqual({ status: 200, body: { logged: false } });
    // The errors take none of the dictation lines' limit.
    expect(await post(line)).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toHaveLength(PAGE_ERROR_LINES + 1);
    clock.at += DICTATION_WINDOW_MS;
    expect(await error(failure)).toEqual({ status: 200, body: { logged: true } });
    expect(logged.slice(PAGE_ERROR_LINES + 1)).toEqual(['Page error: 3 more errors from one page were not logged', expect.stringMatching(/^Page error: kind=error /)]);
    expect(levels.at(-2)).toBe('warn');
  });
});
