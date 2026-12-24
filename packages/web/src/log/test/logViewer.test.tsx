import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { render } from 'preact';
import { earlierLines, LogViewer, LOG_POLL_MS, mergeTail, parseRows, splitLines } from '../logViewer.js';
import { expectWorking } from '../../test/working.js';
import { toast } from '../../shell/toast.js';
import type { Toast } from '../../shell/toast.js';

let host: HTMLElement;
/** The page's toast, which says a copy. */
let cards: Toast;
const flush = async () => { await act(async () => { await Promise.resolve(); }); };
/** The file only grows unless a test says otherwise. */
let size = 0;
const reply = (text: string, more = false, extra: Record<string, unknown> = {}) => ({ ok: true, json: async () => ({ text, more, limited: false, missing: false, file: 'f1', size: size += text.length, ...extra }) }) as Response;
/** A button by its text, or by its name where it shows an icon alone, as Pause. */
const button = (label: string) => [...host.querySelectorAll('button')].find((node) => node.textContent === label || (node.textContent === '' && node.getAttribute('aria-label') === label));
const click = async (label: string) => { await act(() => { button(label)!.click(); }); };
/** Opens the bar's menu whose button is named `label` (Log, Filters, Log options), unless it is open. */
const openMenu = async (label: string) => {
  const opener = [...host.querySelectorAll<HTMLElement>('.server-log-bar [aria-haspopup=menu]')].find((node) => (node.getAttribute('aria-label') ?? '').startsWith(label))!;
  if (opener.getAttribute('aria-expanded') !== 'true') await act(() => { opener.click(); });
};
/** Clicks a row of the bar's menu named `menu`. */
const choose = async (menu: string, row: string) => { await openMenu(menu); await click(row); };
const output = () => host.querySelector<HTMLElement>('[role=log]')!;
const lines = () => [...host.querySelectorAll('.server-log-line')].map((node) => node.textContent);
const status = () => host.querySelector('[role=status]')!.textContent!;
const tick = async (ms = LOG_POLL_MS) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `2026-11-22T12:00:${String(from + i).padStart(2, '0')}.000Z line ${from + i}\n`).join('');
/** jsdom lays nothing out: each line is 20 px tall in a 100 px window. */
const layout = () => {
  const node = output();
  Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => node.querySelectorAll('.server-log-line').length * 20 });
  Object.defineProperty(node, 'clientHeight', { configurable: true, value: 100 });
};
const scrollTo = async (top: number) => { await act(() => { output().scrollTop = top; output().dispatchEvent(new Event('scroll')); }); };

beforeEach(() => {
  size = 0;
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.replaceChildren(host);
  cards = toast(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => render(null, host));
  cards.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the server log lines', () => {
  it('splits a read into lines and marks a last line with no newline yet', () => {
    expect(splitLines('a\r\nb\n')).toEqual({ rows: ['a', 'b'], partial: false });
    expect(splitLines('a\nb')).toEqual({ rows: ['a', 'b'], partial: true });
    expect(splitLines('')).toEqual({ rows: [], partial: false });
  });

  it('appends only the lines after the held end, tells repeated lines apart, and reports a gap when the read does not reach it', () => {
    expect(mergeTail(['a', 'b', 'c'], ['b', 'c', 'd', 'e'])).toEqual({ rows: ['a', 'b', 'c', 'd', 'e'], added: 2, gap: false });
    expect(mergeTail(['a', 'b'], ['a', 'b'])).toEqual({ rows: ['a', 'b'], added: 0, gap: false });
    // "x" repeats: the held end could be either x, so the read starts the view again rather than guess.
    expect(mergeTail(['1', 'x', 'x', '2', 'x'], ['x', 'x', '2', 'x', 'x', '2', 'x', 'new'])).toMatchObject({ gap: true });
    expect(mergeTail(['1', 'x', '2'], ['x', '2', 'y', 'new'])).toEqual({ rows: ['1', 'x', '2', 'y', 'new'], added: 2, gap: false });
    expect(mergeTail(['a', 'b'], ['y', 'z'])).toEqual({ rows: ['y', 'z'], added: 2, gap: true });
    expect(mergeTail(['a', 'b', 'c'], ['c'])).toEqual({ rows: ['a', 'b', 'c'], added: 0, gap: false });
    expect(mergeTail(['a', 'b'], ['b', 'x', 'b'])).toEqual({ rows: ['a', 'b', 'x', 'b'], added: 2, gap: false });
    // The held end recurs among the new lines: which is the held one is unknown, so nothing is dropped silently.
    expect(mergeTail(['b'], ['b', 'x', 'b'])).toEqual({ rows: ['b', 'x', 'b'], added: 3, gap: true });
    expect(mergeTail(['p', 'q'], ['p', 'q', 'r', 'p', 'q'])).toMatchObject({ gap: true });
    // One line at the read's start could be the held end too.
    expect(mergeTail(['p', 'q'], ['q', 'r', 'p', 'q'])).toMatchObject({ gap: true });
  });

  it('finds the lines before the held start in a longer read, or none when the read no longer holds them', () => {
    expect(earlierLines(['c', 'd'], ['a', 'b', 'c', 'd', 'e'])).toEqual(['a', 'b']);
    expect(earlierLines(['c', 'd'], ['c', 'd'])).toEqual([]);
    expect(earlierLines(['c', 'd'], ['x', 'y'])).toBeNull();
  });
});

describe('the server log levels', () => {
  it('reads the time, level and area, counts a line before levels as info, and gives a stack frame the line above\'s', () => {
    const rows = parseRows(['2026-11-26T01:04:18.000Z warn  sessions: could not list', '    at read (x.js:1)', '2026-11-26T01:04:19.000Z voice target abc', '2026-11-26T01:04:20.000Z debug session bfd12580 (work item 3): sent', '2026-11-26T01:04:21.000Z info  work item 4: artifact updated: a.md', 'no stamp at the start']);
    expect(rows.map((row) => [row.level, row.area, row.continued])).toEqual([['warn', 'sessions', false], ['warn', 'sessions', true], ['info', 'voice', false], ['debug', 'session', false], ['info', 'work item', false], ['info', 'work item', true]]);
    expect(rows[0]!.text).toBe('sessions: could not list');
    expect(rows[1]!.at).toEqual(rows[0]!.at);
  });
});

describe('the server log sheet', () => {
  it('shows local times with a date line, colors warnings and errors, hides details until asked, and filters by level and area', async () => {
    const text = [
      '2026-11-25T10:00:00.000Z info  server: restarted on build b1',
      '2026-11-25T10:00:01.000Z debug voice: now for session s1',
      '2026-11-26T10:00:02.000Z warn  sessions: could not list running Codex sessions',
      '2026-11-26T10:00:03.000Z error server: unexpected error: boom',
      '    at main (server.js:1)',
      '2026-11-26T10:00:04.000Z voice: an old line with no level',
    ].join('\n') + '\n';
    const read = vi.fn().mockResolvedValue(reply(text));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    // Details are off by default: the debug line is hidden.
    expect(lines()).toHaveLength(5);
    expect(host.textContent).not.toContain('now for session');
    const first = host.querySelector('.server-log-line')!;
    expect(first.querySelector('.server-log-time')!.textContent).toBe(new Date('2026-11-25T10:00:00.000Z').toLocaleTimeString());
    expect(first.getAttribute('data-tip')).toBe('2026-11-25T10:00:00.000Z');
    expect([...host.querySelectorAll('.server-log-day')].map((node) => node.textContent)).toEqual(['2026-11-25T10:00:00.000Z', '2026-11-26T10:00:02.000Z'].map((at) => new Date(at).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })));
    expect(host.querySelector('.server-log-line.level-warn')!.textContent).toContain('could not list');
    expect(host.querySelector('.server-log-line.level-error:not(.continued)')!.textContent).toContain('boom');
    expect(host.querySelector('.continued')!.classList.contains('level-error')).toBe(true);
    // The levels and the area are in Filters' menu, which counts the filters changed from the default.
    await choose('Filters', 'Details');
    expect(lines()).toHaveLength(6);
    expect(host.querySelector('.server-log-filters')!.getAttribute('aria-label')).toBe('Filters, 1 changed');
    expect(status()).toContain('6 lines');
    await click('1 error in loaded lines');
    expect(lines()).toEqual([expect.stringContaining('boom'), '    at main (server.js:1)']);
    expect(status()).toContain('2 of 6 lines match');
    // Pressed again, it shows the default levels; pressed once more, only the errors.
    await click('1 error in loaded lines');
    expect(lines()).toHaveLength(5);
    await click('1 error in loaded lines');
    expect(lines()).toHaveLength(2);
    // Clicks between renders all count.
    await openMenu('Filters');
    await act(() => { for (const label of ['Errors', 'Info', 'Warnings', 'Details']) button(label)!.click(); });
    expect(['Errors', 'Warnings', 'Info', 'Details'].map((label) => button(label)!.getAttribute('aria-checked'))).toEqual(['false', 'true', 'true', 'true']);
    expect([...host.querySelectorAll<HTMLElement>('.server-log-filters-menu [data-area]')].map((one) => one.dataset['area'])).toEqual(['', 'server', 'sessions', 'voice']);
    await click('voice');
    expect(lines()).toEqual([expect.stringContaining('now for session'), expect.stringContaining('an old line with no level')]);
    // Copy, in Log options, keeps the file's own text.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await choose('Log options', 'Copy shown lines');
    expect(writeText).toHaveBeenCalledWith('2026-11-25T10:00:01.000Z debug voice: now for session s1\n2026-11-26T10:00:04.000Z voice: an old line with no level\n');
  });

  it('reads 500 lines, shows text as text, filters with a match count, wraps, and copies the shown lines, saying so in the toast', async () => {
    const read = vi.fn().mockResolvedValue(reply('2026-11-22T12:01:00Z ready\r\n2026-11-22T12:02:00Z ERROR <img src=x>\r\n', true));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    expect(read).toHaveBeenCalledWith('/v1/page/server-log?lines=500', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }));
    expect(lines()).toHaveLength(2);
    expect(lines()[1]).toContain('ERROR <img src=x>');
    expect(host.querySelector('img')).toBeNull();
    const filter = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(() => { filter.value = 'error'; filter.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toContain('ERROR <img src=x>');
    expect(status()).toContain('1 of 2 lines match · Load earlier lines to search further');
    await choose('Log options', 'Wrap long lines');
    expect(output().classList.contains('wrap')).toBe(true);
    expect(button('Wrap long lines')!.getAttribute('aria-checked')).toBe('true');
    await click('Copy shown lines');
    await flush();
    expect(writeText).toHaveBeenCalledWith('2026-11-22T12:02:00Z ERROR <img src=x>\n');
    // The toast says it, and a refused copy says why.
    expect(cards.current()).toMatchObject({ text: 'Copied.', tone: 'default', icon: 'check' });
    writeText.mockRejectedValueOnce(new Error('denied'));
    await choose('Log options', 'Copy shown lines');
    await flush();
    expect(cards.current()).toMatchObject({ text: 'Copy failed. Select the log text to copy it.', tone: 'danger' });
    await act(() => { filter.value = 'absent'; filter.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(status()).toContain('No lines match in the loaded lines.');
    await openMenu('Log options');
    expect(button('Copy shown lines')!.disabled).toBe(true);
  });

  it('says it is live with the newest line\'s local time and how long ago it checked', async () => {
    const read = vi.fn().mockResolvedValue(reply('2026-11-22T12:00:05.000Z one\nstack line\n'));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    const time = new Date('2026-11-22T12:00:05.000Z').toLocaleTimeString();
    expect(status()).toContain(`● Live — last line ${time}, checked 0 s ago`);
    // A stalled read shows the check aging.
    read.mockImplementation(() => new Promise(() => {}));
    await tick(LOG_POLL_MS + 5_000);
    expect(status()).toMatch(/checked [67] s ago/);
  });

  it('polls without overlapping, stops while hidden, and aborts when closed', async () => {
    const read = vi.fn().mockResolvedValue(reply('first\n'));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await tick(LOG_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(read).toHaveBeenCalledTimes(3);
    await act(() => render(null, host));
    await tick(LOG_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('keeps the lines while reads fail, says it is not updating, and recovers on the next poll', async () => {
    const read = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: '', more: false, limited: false, missing: true, file: '', size: 0 }) });
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    expect(status()).toContain('No log yet.');
    read.mockResolvedValueOnce(reply('kept\n'));
    await tick();
    read.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Access to the server log ended.' }) });
    await tick();
    expect(status()).toContain('Not updating — Access to the server log ended.; retrying');
    expect(host.querySelector('.server-log-failing')).not.toBeNull();
    expect(lines()).toEqual(['kept']);
    read.mockResolvedValueOnce({ ok: true, json: async () => ({ text: 'kept\nnew\n', more: true, limited: true, missing: false, file: 'f1', size: size += 100 }) });
    await tick();
    expect(status()).not.toContain('Not updating');
    expect(lines()).toEqual(['kept', 'new']);
    expect(host.querySelector<HTMLElement>('.server-log-earlier .dialog-detail')?.textContent).toBe('Last 4 MiB only');
    expect(button('Load earlier lines')).toBeUndefined();
  });

  it('does not overlap a slow read or apply its answer after the sheet closes', async () => {
    let release: ((answer: Response) => void) | undefined;
    const read = vi.fn(() => new Promise<Response>((done) => { release = done; }));
    await act(() => render(<LogViewer fetch={read} />, host));
    await tick(LOG_POLL_MS * 5);
    expect(read).toHaveBeenCalledTimes(1);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(read).toHaveBeenCalledTimes(1);
    const signal = (read.mock.calls[0] as unknown as [string, RequestInit])[1].signal!;
    await act(() => render(null, host));
    expect(signal.aborted).toBe(true);
    await act(async () => { release!(reply('late private text\n')); });
    expect(host.textContent).toBe('');
    await tick(LOG_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('aborts a stalled poll when hidden and starts a fresh one on return, ignoring late answers', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    let release: ((answer: Response) => void) | undefined;
    const read = vi.fn().mockImplementationOnce(() => new Promise<Response>((done) => { release = done; })).mockResolvedValue(reply('fresh\n'));
    await act(() => render(<LogViewer fetch={read} />, host));
    const signal = read.mock.calls[0]![1].signal as AbortSignal;
    hidden.mockReturnValue(true);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(signal.aborted).toBe(true);
    hidden.mockReturnValue(false);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(lines()).toEqual(['fresh']);
    await act(async () => { release!(reply('stale\n')); });
    expect(lines()).toEqual(['fresh']);
    await tick();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('loads earlier lines at the top and keeps the line in view where it was', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(11, 20), true));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    layout();
    await scrollTo(60);
    const earlier = host.querySelector('.server-log-earlier')!;
    // The button is above the first line, inside the scroller.
    expect(earlier.compareDocumentPosition(host.querySelector('.server-log-line')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector('.server-log-line')!.textContent).toContain('line 11');
    read.mockResolvedValueOnce(reply(numbered(1, 21), false));
    await click('Load earlier lines');
    await flush();
    expect(read.mock.calls.at(-1)![0]).toBe('/v1/page/server-log?lines=510');
    expect(lines()[0]).toContain('line 1');
    expect(lines()).toHaveLength(20);
    // Ten lines of 20 px were drawn above: the view moved down by 200 px, so line 14 is still at the top.
    expect(output().scrollTop).toBe(260);
    // The read started at the file's first line, so there is nothing earlier.
    expect(button('Load earlier lines')).toBeUndefined();
    // A newer line is held back, since the view is scrolled up.
    read.mockResolvedValue(reply(numbered(11, 21), true));
    await tick();
    expect(status()).toContain('Paused — 1 new line');
  });

  it('shows Load earlier lines as working from the press, while the poll on its way before it still runs, until they come', async () => {
    const read = vi.fn().mockResolvedValueOnce(reply(numbered(11, 20), true));
    const answers: Array<(response: Response) => void> = [];
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    read.mockImplementation(() => new Promise<Response>((done) => answers.push(done)));
    await tick();
    expect(answers).toHaveLength(1);
    await expectWorking(host, '.server-log-earlier button');
    await act(async () => answers[0]!(reply(numbered(11, 20), true)));
    await tick(0);
    expect([read.mock.calls.at(-1)![0], button('Load earlier lines')!.ariaBusy]).toEqual(['/v1/page/server-log?lines=510', 'true']);
    await act(async () => answers[1]!(reply(numbered(5, 20), true)));
    await flush();
    expect([lines()[0], button('Load earlier lines')!.ariaBusy, button('Load earlier lines')!.disabled]).toEqual([expect.stringContaining('line 5'), null, false]);
  });

  it('gives Load earlier lines back once its read fails, and polls on as usual', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(11, 20), true));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    read.mockRejectedValueOnce(new Error('Failed to fetch'));
    await click('Load earlier lines');
    await flush();
    expect([button('Load earlier lines')!.disabled, host.textContent]).toEqual([false, expect.stringContaining('Failed to fetch')]);
    const asked = read.mock.calls.length;
    await tick(0);
    expect(read).toHaveBeenCalledTimes(asked);
    await tick();
    expect(read.mock.calls.at(-1)![0]).toBe('/v1/page/server-log?lines=500');
  });

  it('says when earlier lines are gone because the file was replaced', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(11, 20), true));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    read.mockResolvedValueOnce(reply(numbered(30, 40), true));
    await click('Load earlier lines');
    await flush();
    expect(host.textContent).toContain('Earlier lines are no longer in the file');
    expect(lines()[0]).toContain('line 11');
  });

  it('holds new lines back while scrolled up, counts them, and draws them with Jump to latest', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(1, 10)));
    await act(() => render(<LogViewer fetch={read} />, host));
    layout();
    await flush();
    expect(output().scrollTop).toBe(200);
    await scrollTo(40);
    read.mockResolvedValue(reply(numbered(1, 12)));
    await tick();
    expect(lines()).toHaveLength(10);
    expect(output().scrollTop).toBe(40);
    expect(status()).toContain('Paused — 2 new lines');
    read.mockResolvedValue(reply(numbered(1, 13)));
    await tick();
    expect(status()).toContain('Paused — 3 new lines');
    await click('Jump to latest');
    expect(lines()).toHaveLength(13);
    expect(output().scrollTop).toBe(260);
    expect(status()).toContain('● Live');
  });

  it('pauses with Pause, resumes with Resume, and follows again when scrolled to the end', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(1, 10)));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    layout();
    await click('Pause');
    expect(status()).toContain('Paused — no new lines');
    read.mockResolvedValue(reply(numbered(1, 11)));
    await tick();
    expect(lines()).toHaveLength(10);
    expect(status()).toContain('Paused — 1 new line');
    await click('Jump to latest');
    expect(lines()).toHaveLength(11);
    await click('Pause');
    await click('Resume');
    expect(status()).toContain('● Live');
    // Scrolled up and back to the end, the waiting lines are drawn.
    await scrollTo(0);
    read.mockResolvedValue(reply(numbered(1, 12)));
    await tick();
    expect(lines()).toHaveLength(11);
    await scrollTo(output().scrollHeight - 100);
    expect(lines()).toHaveLength(12);
    expect(status()).toContain('● Live');
  });

  it('starts again with a note when the file is replaced, cut, or more lines came than one read holds', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(1, 5)));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    read.mockResolvedValue(reply('2026-11-22T13:00:00.000Z fresh\n', false, { file: 'f2' }));
    await tick();
    expect(lines()).toEqual([expect.stringContaining('fresh')]);
    expect(host.textContent).toContain('The log was replaced or cut; showing the new file.');
    read.mockResolvedValue(reply(numbered(30, 40), true, { file: 'f2' }));
    await tick();
    expect(lines()[0]).toContain('line 30');
    expect(host.textContent).toContain('Some lines were skipped; showing the newest.');
  });

  it('draws a partial last line completed while paused once the view is back at its end', async () => {
    const read = vi.fn().mockResolvedValue(reply(numbered(1, 10) + 'tw'));
    await act(() => render(<LogViewer fetch={read} />, host));
    layout();
    await flush();
    await scrollTo(0);
    read.mockResolvedValue(reply(numbered(1, 10) + 'two\n'));
    await tick();
    expect(lines().at(-1)).toBe('tw');
    expect(status()).toContain('Paused — no new lines');
    await scrollTo(output().scrollHeight - 100);
    expect(lines().at(-1)).toBe('two');
  });

  it('reads a partial last line again once it is complete', async () => {
    const read = vi.fn().mockResolvedValue(reply('one\ntw'));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    expect(lines()).toEqual(['one', 'tw']);
    read.mockResolvedValue(reply('one\ntwo\nthree\n'));
    await tick();
    expect(lines()).toEqual(['one', 'two', 'three']);
  });

  it('picks the terminal holder log, starting the view again, and offers no voice log', async () => {
    const read = vi.fn().mockResolvedValue(reply('2026-11-26T01:00:00.000Z info  server: started\n'));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    // The log is a dropdown of its own on the bar, named by the log shown.
    await openMenu('Log');
    expect([...host.querySelectorAll('[data-source]')].map((one) => one.textContent)).toEqual(['Server', 'Terminal host']);
    read.mockResolvedValue(reply('2026-11-26T01:00:00.000Z info  Listening on 127.0.0.1:1\n', false, { file: 'h1' }));
    await click('Terminal host');
    expect(host.querySelector('.server-log-source')!.getAttribute('aria-label')).toBe('Log: Terminal host');
    await flush();
    expect(read.mock.calls.at(-1)![0]).toBe('/v1/page/server-log?lines=500&log=holder');
    expect(lines()).toEqual([expect.stringContaining('Listening on 127.0.0.1:1')]);
    // A new file of another log is no replacement: no note says the log was cut.
    expect(host.textContent).not.toContain('replaced or cut');
    read.mockResolvedValue({ ok: true, json: async () => ({ text: '', more: false, limited: false, missing: true, file: '', size: 0 }) });
    await choose('Log', 'Server');
    await flush();
    expect(status()).toContain('No log yet.');
  });

  it('retries an interrupted Load earlier lines after returning', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const read = vi.fn().mockResolvedValue(reply('recent\n', true));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    read.mockImplementationOnce(() => new Promise<Response>(() => {}));
    await click('Load earlier lines');
    const signal = read.mock.calls.at(-1)![1].signal as AbortSignal;
    hidden.mockReturnValue(true);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(signal.aborted).toBe(true);
    read.mockResolvedValue(reply('older\nrecent\n'));
    hidden.mockReturnValue(false);
    await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(read.mock.calls.at(-1)![0]).toBe('/v1/page/server-log?lines=501');
    expect(lines()).toEqual(['older', 'recent']);
  });
});

describe('the server log on a phone', () => {
  const text = [
    '2026-11-26T10:00:01.000Z debug voice: now for session s1',
    '2026-11-26T10:00:02.000Z warn  sessions: could not list running Codex sessions',
    '2026-11-26T10:00:03.000Z error server: unexpected error: boom',
    '2026-11-26T10:00:04.000Z info  server: listening',
  ].join('\n') + '\n';
  const filters = () => host.querySelector<HTMLButtonElement>('.server-log-bar .server-log-filters')!;
  const sheet = () => document.querySelector<HTMLElement>('.dialog.server-log-sheet');
  const foot = (label: string) => [...sheet()!.querySelectorAll<HTMLButtonElement>('.dialog-foot button')].find((one) => one.textContent === label)!;
  const pick = async (select: HTMLSelectElement, value: string) => { await act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); }); };

  it('keeps the filter, Filters with its count and Pause on one row, and the status on one line', async () => {
    const read = vi.fn().mockResolvedValue(reply(text));
    await act(() => render(<LogViewer fetch={read} phone />, host));
    await flush();
    expect([...host.querySelector('.server-log-bar')!.children].map((one) => one.getAttribute('aria-label'))).toEqual(['Filter log', 'Filters', 'Pause']);
    expect(host.querySelector('select, .server-log-chip, input[type=checkbox]')).toBeNull();
    expect(button('Copy shown lines')).toBeUndefined();
    expect(filters().querySelector('.bar-dropdown-count')).toBeNull();
    const time = new Date('2026-11-26T10:00:04.000Z').toLocaleTimeString();
    expect(status()).toBe(`● Live · ${time} · 3 of 4 lines`);
    expect(host.querySelector('.server-log-status')).not.toBeNull();
    const filter = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(() => { filter.value = 'server'; filter.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(status()).toBe(`● Live · ${time} · 2 of 4 lines`);
    // Pause turns into Play, which resumes.
    const pause = host.querySelector<HTMLButtonElement>('.server-log-pause')!;
    expect(pause.querySelector('.codicon-debug-pause')).not.toBeNull();
    await act(() => pause.click());
    const play = host.querySelector<HTMLButtonElement>('.server-log-pause')!;
    expect(play.getAttribute('aria-label')).toBe('Resume');
    expect(play.querySelector('.codicon-play')).not.toBeNull();
    expect(status()).toBe('Paused · 2 of 4 lines');
    await act(() => play.click());
    expect(host.querySelector('.server-log-pause')!.getAttribute('aria-label')).toBe('Pause');
  });

  it('opens the filters in a sheet that applies each change at once, counts the changed ones on Filters, and resets them', async () => {
    const read = vi.fn().mockResolvedValue(reply(text));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await act(() => render(<LogViewer fetch={read} phone />, host));
    await flush();
    expect(sheet()).toBeNull();
    await act(() => filters().click());
    expect(sheet()!.getAttribute('aria-modal')).toBe('true');
    expect(sheet()!.querySelector('.dialog-title')!.textContent).toBe('Log filters');
    expect([...sheet()!.querySelectorAll('.dialog-label, legend')].map((one) => one.textContent)).toEqual(['Log', 'Show lines', 'Area']);
    expect(foot('Reset').disabled).toBe(true);
    expect(filters().getAttribute('aria-expanded')).toBe('true');

    // The levels count as one filter, the area as another.
    await click('Details');
    expect(lines()).toHaveLength(4);
    await click('Warnings');
    expect(filters().getAttribute('aria-label')).toBe('Filters, 1 changed');
    await pick(sheet()!.querySelector<HTMLSelectElement>('#server-log-sheet-area')!, 'server');
    expect(lines()).toEqual([expect.stringContaining('boom'), expect.stringContaining('listening')]);
    expect(filters().getAttribute('aria-label')).toBe('Filters, 2 changed');
    expect(filters().querySelector('.bar-dropdown-count')!.textContent).toBe('2');

    // Wrap is a choice row; Copy shown lines says it copied in the toast.
    const wrap = sheet()!.querySelector<HTMLLabelElement>('.dialog-card > label.dialog-choice')!;
    expect(wrap.textContent).toBe('Wrap long lines');
    await act(() => wrap.querySelector('input')!.click());
    expect(output().classList.contains('wrap')).toBe(true);
    await click('Copy shown lines');
    await flush();
    expect(writeText).toHaveBeenCalledWith('2026-11-26T10:00:03.000Z error server: unexpected error: boom\n2026-11-26T10:00:04.000Z info  server: listening\n');
    expect(cards.current()?.text).toBe('Copied.');

    // Reset restores the log, the levels and the area, and leaves Wrap.
    await act(() => foot('Reset').click());
    expect(filters().getAttribute('aria-label')).toBe('Filters');
    expect(lines()).toHaveLength(3);
    expect(output().classList.contains('wrap')).toBe(true);

    // Another log counts too and starts the view again; Done closes the sheet, as Escape and the backdrop do.
    read.mockResolvedValue(reply('2026-11-26T10:00:05.000Z info  holder: ready\n', false, { file: 'h1' }));
    await pick(sheet()!.querySelector<HTMLSelectElement>('#server-log-sheet-source')!, 'holder');
    await flush();
    expect(read).toHaveBeenLastCalledWith('/v1/page/server-log?lines=500&log=holder', expect.anything());
    expect(filters().getAttribute('aria-label')).toBe('Filters, 1 changed');
    await act(() => foot('Done').click());
    expect(sheet()).toBeNull();
    expect(filters().getAttribute('aria-expanded')).toBe('false');
    await act(() => filters().click());
    await act(() => { sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(sheet()).toBeNull();
    await act(() => filters().click());
    await act(() => document.querySelector<HTMLElement>('.dialog-backdrop')!.click());
    expect(sheet()).toBeNull();
  });

  it('draws the sheet into its host and has the page take it in as it opens and closes', async () => {
    const read = vi.fn().mockResolvedValue(reply(text));
    const sheetHost = document.body.appendChild(document.createElement('div'));
    const sync = vi.fn();
    await act(() => render(<LogViewer fetch={read} phone sheet={{ host: sheetHost, sync }} />, host));
    await flush();
    sync.mockClear();
    await act(() => filters().click());
    expect(sheetHost.querySelector('.dialog.server-log-sheet')).not.toBeNull();
    expect(host.querySelector('.dialog')).toBeNull();
    expect(sync).toHaveBeenCalledTimes(1);
    await act(() => foot('Done').click());
    expect(sheetHost.querySelector('.dialog')).toBeNull();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('closes the sheet outside the phone\'s layout, so it does not open again unasked on the way back', async () => {
    const read = vi.fn().mockResolvedValue(reply(text));
    await act(() => render(<LogViewer fetch={read} phone />, host));
    await flush();
    await act(() => filters().click());
    expect(sheet()).not.toBeNull();
    await act(() => render(<LogViewer fetch={read} phone={false} />, host));
    expect(sheet()).toBeNull();
    await act(() => render(<LogViewer fetch={read} phone />, host));
    expect(sheet()).toBeNull();
  });

  it('keeps the log, the filter, Filters, Pause and Log options on one row outside the phone\'s layout', async () => {
    const read = vi.fn().mockResolvedValue(reply(text));
    await act(() => render(<LogViewer fetch={read} />, host));
    await flush();
    // One row: the log, the filter, Filters, Pause and Log options, each menu button a bar dropdown but Log options' ⋯; no sheet.
    expect([...host.querySelector('.server-log-bar')!.querySelectorAll(':scope > *, :scope > .server-log-anchor > button')].map((one) => one.getAttribute('aria-label')).filter((one) => one !== null)).toEqual(['Log: Server', 'Filter log', 'Filters', 'Pause', 'Log options']);
    expect(host.querySelector('select, .server-log-chip, input[type=checkbox]')).toBeNull();
    await act(() => filters().click());
    expect(sheet()).toBeNull();
    expect(host.querySelector('.server-log-filters-menu')).not.toBeNull();
  });
});
