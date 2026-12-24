import { describe, expect, it } from 'vitest';
import { PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import { declared } from '../../routes/test/declared.js';
import { PAGE_LINES, PAGE_LINES_MS, pageLogRoutes } from '../pageLogRoutes.js';

function start() {
  const logged: string[] = [];
  const levels: string[] = [];
  const clock = { at: 1_000 };
  const [errored] = pageLogRoutes((one, level = 'info') => void (logged.push(one), levels.push(level)), () => clock.at);
  const error = async (body: Record<string, unknown>, key = 'page-1') => declared(PAGE_ERROR, await errored!.answer({ pageKey: key, opId: 'o1', ...body }, { key, remote: false }));

  return { logged, levels, clock, error };
}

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

  it(`logs at most ${PAGE_LINES} errors a minute from one page`, async () => {
    const { logged, levels, clock, error } = start();

    for (let i = 0; i < PAGE_LINES + 2; i++) await error(failure);
    expect(await error(failure)).toEqual({ status: 200, body: { logged: false } });
    expect(logged).toHaveLength(PAGE_LINES);
    clock.at += PAGE_LINES_MS;
    expect(await error(failure)).toEqual({ status: 200, body: { logged: true } });
    expect(logged.slice(PAGE_LINES)).toEqual(['Page error: 3 more errors from one page were not logged', expect.stringMatching(/^Page error: kind=error /)]);
    expect(levels.at(-2)).toBe('warn');
  });
});
