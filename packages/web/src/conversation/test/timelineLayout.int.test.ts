// @vitest-environment node
// The conversation's layout measured in a real browser: the whole page (fixtures/timelinePage.ts) with the page's own stylesheets, at a
// desktop's width, in a conversation column under 600 px and on a phone. jsdom lays nothing out, so this is where the column's edges are checked.
import { join } from 'node:path';
import esbuild from 'esbuild';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { BROWSER_HOOK_MS, launchChromium } from '../../test/chromium.js';

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/timelinePage.ts')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      write: false,
      jsx: 'automatic',
      jsxImportSource: 'preact',
      logLevel: 'silent',
    })
  ).outputFiles[0]!.text;
  const css = ['codicon.css', 'theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>html, body { height: 100%; margin: 0; }</style><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launchChromium('conversation layout check');
}, BROWSER_HOOK_MS);

afterAll(async () => {
  await browser?.close();
}, BROWSER_HOOK_MS);

/**
 * The page at `width` by `height`, as a phone with `mobile`, once its conversation shows; `search` is the fixture's options. `touch` gives a
 * touch screen, which a phone has, so a desktop's page can have one too.
 */
async function open(width: number, height: number, search = '', mobile = false, touch = mobile): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: mobile });
  const page = await context.newPage();
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));
  // The icon fonts, which give a chevron and an icon their widths, are served under their hashed names.
  await page.route('http://localhost/**', (route) => {
    const font = /\/(codicon|volant-icons)[^/]*\.ttf$/.exec(new URL(route.request().url()).pathname);

    return font === null ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ contentType: 'font/ttf', body: Buffer.from(PAGE_ASSETS[`${font[1]}.ttf`]!.body, 'base64') });
  });
  // An attached picture, 600 by 200.
  await page.route(/pasted-/, (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#4a7"/></svg>' }));
  await page.goto(`http://localhost/page/${search}`);

  if (mobile) {
    await page.getByText('Fix CSV export dates').first().click();
  }

  // On a phone the conversation's screen, composer included, shows only once the tap has opened it.
  await page.waitForFunction(() => document.querySelector('#root .timeline > li')?.checkVisibility() === true && document.querySelector('#composer .composer')?.checkVisibility() === true, null, { timeout: 15_000 }).catch(() => {
    throw new Error(`The page did not draw the conversation.\n${errors.join('\n')}`);
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

/** Until the pane's height and scroll hold for three frames running, the draws and fits a fold causes done. */
function settled(page: Page): Promise<void> {
  return page.evaluate(() => new Promise<void>((done) => {
    const pane = document.querySelector('.scroll')!;
    let last = '';
    let same = 0;
    const check = (): void => {
      const now = `${pane.scrollHeight} ${pane.scrollTop}`;

      same = now === last ? same + 1 : 0;
      last = now;
      if (same >= 3) done();
      else requestAnimationFrame(check);
    };

    requestAnimationFrame(check);
  }));
}

/** The left and right edge of each element `selector` finds that is drawn: of its first text where `text`, else of its box; rounded to a pixel. */
function edges(page: Page, selector: string, text = false): Promise<Array<{ left: number; right: number }>> {
  return page.evaluate(
    ({ selector, text }) =>
      // A closed fold's content keeps its boxes (content-visibility), so only what is drawn counts.
      [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility()).map((element) => {
        let rect = element.getBoundingClientRect();

        if (text) {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();

          while (node !== null && node.textContent!.trim() === '') node = walker.nextNode();

          if (node !== null) {
            const range = document.createRange();

            range.selectNodeContents(node);
            rect = range.getClientRects()[0] ?? rect;
          }
        }

        return { left: Math.round(rect.left), right: Math.round(rect.right) };
      }),
    { selector, text },
  );
}

/** Selectors of what starts at the column's left edge as text, and of the surfaces that span the column. */
const TEXTS = ['.timeline > .reply > .body', '.timeline > .note', 'p.notice'];
/** Dividers: a centered label between two rules that reach the column's edges. */
const DIVIDERS = ['.still-open-title', '.timeline > .day'];
const CARDS = ['.question-card.qc', '.artifact-open', '.request'];

describe('the conversation column', () => {
  it('starts every item at the composer box and ends cards and bubbles at its right edge on a desktop', async () => {
    const page = await open(1280, 900, '?end=permission&reason=Reconnecting');
    const [box] = await edges(page, '#composer .composer');

    const [earlier] = await edges(page, '.earlier-items');

    expect(Math.abs(earlier!.left + earlier!.right - box!.left - box!.right)).toBeLessThanOrEqual(2);
    expect(earlier!.right - earlier!.left).toBeLessThan(250);

    for (const selector of TEXTS) {
      const found = await edges(page, selector, TEXTS.includes(selector));

      expect(found.length, selector).toBeGreaterThan(0);
      expect(new Set(found.map((one) => one.left)), selector).toEqual(new Set([box!.left]));
    }

    for (const selector of DIVIDERS) {
      const boxes = await edges(page, selector);
      const labels = await edges(page, selector, true);

      expect(boxes.length, selector).toBeGreaterThan(0);
      expect(new Set(boxes.map((one) => `${one.left} ${one.right}`)), selector).toEqual(new Set([`${box!.left} ${box!.right}`]));

      for (const label of labels) {
        expect(label.left, selector).toBeGreaterThan(box!.left);
        expect(Math.abs(label.left + label.right - box!.left - box!.right), selector).toBeLessThanOrEqual(2);
      }
    }

    for (const selector of CARDS) {
      const found = await edges(page, selector);

      expect(found.length, selector).toBeGreaterThan(0);
      expect(new Set(found.map((one) => `${one.left} ${one.right}`)), selector).toEqual(new Set([`${box!.left} ${box!.right}`]));
    }

    expect(new Set((await edges(page, '.message .box')).map((one) => one.right))).toEqual(new Set([box!.right]));
    expect(await page.locator('.reply .dot').count()).toBe(0);
    await page.context().close();
  });

  it('shows no Show more on a folded reply until the keyboard focuses it, opens the reply by a click, and shows Show less after Copy on its meta line', async () => {
    const page = await open(1280, 900);
    const [box] = await edges(page, '#composer .composer');
    const reply = page.locator('.reply.folded').first();
    const id = await reply.getAttribute('data-id');
    const toggle = page.locator(`li[data-id="${id}"] > .meta > .reply-toggle`);
    const size = () => toggle.evaluate((element) => { const rect = element.getBoundingClientRect(); return [Math.round(rect.width), Math.round(rect.height)]; });

    // Folded: the control stays for the keyboard and assistive readers, named and collapsed, and draws nothing; hovering the reply shows none.
    expect(await page.getByRole('button', { name: 'Show more', expanded: false }).count()).toBeGreaterThan(0);
    expect(await size()).toEqual([1, 1]);
    await reply.hover();
    expect(await size()).toEqual([1, 1]);
    // The keyboard's focus shows it, as a link after Copy, which stands at the column's left edge.
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await toggle.evaluate((element) => element === document.activeElement && element.matches(':focus-visible'))).toBe(true);
    expect((await size())[0]).toBeGreaterThan(40);
    expect((await edges(page, `li[data-id="${id}"] > .meta .copy`))[0]!.left).toBe(box!.left);
    await page.locator('#composer textarea, #composer [contenteditable]').first().focus();
    expect(await size()).toEqual([1, 1]);
    // A click on the folded reply opens it; Show less and the Copy before it show without hover.
    await page.locator(`li[data-id="${id}"] .reply-fade`).click({ position: { x: 5, y: 5 } });
    await page.mouse.move(0, 0);
    await expect.poll(() => toggle.evaluate((element) => [element.textContent, element.getAttribute('aria-expanded'), element.previousElementSibling!.matches('.meta-marks:has(> .copy)'), getComputedStyle(element.previousElementSibling!).opacity])).toEqual(['Show less', 'true', true, '1']);
    expect((await edges(page, `li[data-id="${id}"] > .meta .copy`))[0]!.left).toBe(box!.left);
    await page.context().close();
  });

  it("draws a reply's Copy at the column's left edge and a message's line to its right edge, moves nothing when an item is hovered, and shows an update's line to the keyboard", async () => {
    const page = await open(1280, 900, '?fold=0');
    const [box] = await edges(page, '#composer .composer');
    const tops = () => page.evaluate(() => [...document.querySelectorAll('.timeline > li')].map((item) => Math.round(item.getBoundingClientRect().top + document.querySelector('.scroll')!.scrollTop)));
    const before = await tops();

    expect(new Set((await edges(page, '.timeline > .reply > .meta .copy')).map((one) => one.left))).toEqual(new Set([box!.left]));
    expect(new Set((await edges(page, '.message .meta')).map((one) => one.right))).toEqual(new Set([box!.right]));

    for (const selector of ['.turn-chapters > .reply.aside', '.timeline > .reply', '.message', '.from-session']) {
      await page.locator(selector).first().hover();
      expect(await tops(), selector).toEqual(before);
    }

    // Copy shows when the keyboard reaches it too.
    const copy = page.locator('.timeline > .reply').first().locator('.meta .copy');

    await page.mouse.move(0, 0);
    expect(await copy.evaluate((button) => getComputedStyle(button.closest('.meta-marks')!).opacity)).toBe('0');
    await page.locator('#composer textarea, #composer [contenteditable]').first().focus();
    for (let presses = 0; presses < 200 && !(await copy.evaluate((button) => button === document.activeElement)); presses++) await page.keyboard.press('Shift+Tab');
    expect(await copy.evaluate((button) => [button === document.activeElement, getComputedStyle(button.closest('.meta-marks')!).opacity])).toEqual([true, '1']);
    await page.context().close();
  });

  it('moves, resizes and recolors no text while a turn runs, then folds its work once as it ends, leaving the reader where they were', async () => {
    for (const read of ['end', 'final', 'update'] as const) {
      const page = await open(900, 700, '?end=working&calm=1');
      const emit = (type: string, event: Record<string, unknown>) => page.evaluate(({ type, event }) => (window as unknown as { emit(type: string, event: unknown): void }).emit(type, event), { type, event });
      const at = Date.now() + 1000;
      const item = (id: string, ord: number, text: string, extra: Record<string, unknown> = {}) => ({ type: 'reply', id, sessionId: 's', at: at + ord, ord: 900 + ord, provisional: false, kind: 'reply', answers: null, opening: text, withdrawn: false, unread: false, primaryResponse: null, ...extra });
      const said = (id: string, ord: number, text: string) => ({ type: 'message', id, sessionId: 's', workItemId: 1, at: at + ord, ord: 900 + ord, provisional: false, withdrawn: false, origin: 'typed', text, delivery: 'sent', error: null });
      const heads = (id: string, ord: number, marker: unknown, count = 0) => ({ id: `chapter:${id}`, marker, count, from: at + ord, to: at + ord });
      const turn = (id: string, ord: number, chapters: unknown[], finalReplyId: string | null, finished: boolean) => ({ id, messageId: id, chapters, totals: { updates: chapters.length, calls: 0, from: at + ord, to: at + ord + 1 }, finished, finalReplyId, live: finished ? 0 : chapters.length });
      const text = 'Reading the export module and its tests, to see where the date column is built. '.repeat(6);
      // Taller than the pane, so a reader at its top is not at the conversation's end.
      const final = Array.from({ length: 12 }, () => text).join('\n\n');
      // Each text's place in the conversation, size and color, by its item.
      const seen = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].map((row) => {
        const part = row.querySelector<HTMLElement>('.body, .stage-text, .box') ?? row;
        const style = getComputedStyle(part);

        return [row.dataset['id']!, `${Math.round(part.getBoundingClientRect().top - document.querySelector('.timeline')!.getBoundingClientRect().top)} ${style.fontSize} ${style.color}`];
      })));
      const u = (id: string, ord: number, count = 0) => heads(id, ord, { kind: 'update', replyId: id }, count);
      const steps: Array<[string, Record<string, unknown>]> = [
        ['message', { message: said('n1', 0, 'Check the importer too.') }],
        ['turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [], null, false)] }],
        // Text arrives, grows, and its tool call shows it is an update; then the server says so.
        ['reply', { reply: item('w1', 1, 'Reading the', { provisional: true }) }],
        ['reply', { reply: item('w1', 1, text, { provisional: true }) }],
        ['reply', { reply: item('w1', 1, text, { kind: 'aside' }) }],
        ['turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [u('w1', 1)], null, false)] }],
        // Its calls are counted as they come.
        ['turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [u('w1', 1, 1)], null, false)] }],
        ['turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [u('w1', 1, 13)], null, false)] }],
        ['turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [u('w1', 1, 13), heads('sx', 2, { kind: 'stage', stateId: 'sx', headline: 'checking the importer' })], null, false)] }],
        ['reply', { reply: item('w2', 3, text, { kind: 'aside' }) }],
        // The operator writes mid-turn, which starts a display turn and ends none.
        ['message', { message: said('n2', 4, 'And the audit log?') }],
        ['turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [u('w1', 1, 13), heads('sx', 2, { kind: 'stage', stateId: 'sx', headline: 'checking the importer' }), u('w2', 3)], null, false), turn('n2', 4, [], null, false)] }],
        ['reply', { reply: item('w3', 5, text, { kind: 'aside' }) }],
        ['turn-chapters', { sessionId: 's', turns: [turn('n2', 4, [u('w3', 5)], null, false)] }],
        ['reply', { reply: item('w4', 6, final, { provisional: true }) }],
      ];
      let before = await seen();

      for (const [at, [type, event]] of steps.entries()) {
        await emit(type, event);
        // The page asked for its frame as the event came, so two asked for now come after its draw.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const now = await seen();

        for (const [id, one] of Object.entries(before)) expect(now[id], `step ${at} ${type}: ${id}`).toBe(one);
        before = now;
      }

      // The last step may be drawn later than its wait on a slow machine.
      await expect.poll(async () => Object.keys((before = await seen())).slice(-8)).toEqual(['n1', 'w1', 'calls:chapter:w1', 'chapter:sx', 'w2', 'n2', 'w3', 'w4']);
      // A stage reads as the replies beside it do.
      expect(before['chapter:sx']!.split(' ').slice(1)).toEqual(before['w2']!.split(' ').slice(1));

      const row = page.locator(`.timeline li[data-id="${read === 'final' ? 'w4' : 'w3'}"]`);
      const top = () => page.evaluate(() => Math.round(document.querySelector('.scroll')!.getBoundingClientRect().top));

      if (read !== 'end') {
        await row.evaluate((one) => {
          const scroller = one.closest('.scroll')!;

          scroller.scrollTop += one.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
        });
        await page.waitForTimeout(150);
      }

      const from = await row.evaluate((one) => Math.round(one.getBoundingClientRect().top));

      await emit('reply', { reply: item('w4', 6, final) });
      await emit('turn-chapters', { sessionId: 's', turns: [turn('n1', 0, [u('w1', 1, 13), heads('sx', 2, { kind: 'stage', stateId: 'sx', headline: 'checking the importer' })], 'w2', true), turn('n2', 4, [u('w3', 5)], 'w4', true)] });
      await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].slice(-6).map((one) => one.dataset['id']))).toEqual(['n1', 'turn:n1', 'w2', 'n2', 'turn:n2', 'w4']);
      // The place read settles after the fold.
      await page.waitForTimeout(150);
      if (read === 'end') {
        expect(await page.evaluate(() => { const scroller = document.querySelector('.scroll')!; return Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight); })).toBeLessThanOrEqual(1);
      } else if (read === 'final') {
        expect(Math.abs(await row.evaluate((one) => Math.round(one.getBoundingClientRect().top)) - from), 'the reply read').toBeLessThanOrEqual(1);
      } else {
        // The update read folded away: its turn's line is in view.
        const line = await page.locator('.timeline > li[data-id="turn:n2"]').evaluate((one) => Math.round(one.getBoundingClientRect().top));

        expect(line).toBeGreaterThanOrEqual((await top()) - 1);
        expect(line).toBeLessThan((await top()) + 700);
      }

      await page.context().close();
    }
  });

  // Each of its many steps waits for its redraw, so late frames (chromium.ts) would only slow it, past its limit.
  it.skipIf(process.env['VOLANT_LATE_FRAMES']).each([['a desktop', 1000, false], ['a phone', 390, true]] as const)('keeps every line drawn in its place as replies and tool calls stream on %s', async (_, width, mobile) => {
    const page = await open(width, 900, '?end=working&calm=1', mobile);
    const at = Date.now() + 1000;
    const item = (id: string, ord: number, text: string, extra: Record<string, unknown> = {}) => ['reply', { reply: { type: 'reply', id, sessionId: 's', at: at + ord, ord: 900 + ord, provisional: false, kind: 'reply', answers: null, opening: text, withdrawn: false, unread: false, primaryResponse: null, ...extra } }];
    const turn = (...counts: number[]) => ['turn-chapters', { sessionId: 's', turns: [{ id: 'n1', messageId: 'n1', chapters: counts.map((count, index) => ({ id: `chapter:w${index + 1}`, marker: { kind: 'update', replyId: `w${index + 1}` }, count, from: at + index, to: at + index })), totals: { updates: counts.length, calls: 0, from: at, to: at + 1 }, finished: false, finalReplyId: null, live: counts.length }] }];
    // Each block Markdown draws, each following text whose start could be read as another block: a list's `-` under a paragraph, a blank line
    // between items, a table's first row, and code that only looks like one.
    const text = 'What **I** know:\n- the writer\n- the date\n\n- the zone\n\nCallers:\n1. export\n2. audit\n\n| Caller | Zone |\n| --- | --- |\n| invoice | UTC |\n\n> A quote.\n\n```sh\n-\n| a\n```\n\n## Next\n\nLast.';
    const first = 'First text, long enough to wrap. '.repeat(8);
    const whole = `${text}\n\nMore:\n- one`;
    const grown = (from: string, to: string, extra: Record<string, unknown>) => Array.from({ length: to.length - from.length }, (_, index) => item('w3', 3, to.slice(0, from.length + index + 1), extra));
    const steps = [
      ['message', { message: { type: 'message', id: 'n1', sessionId: 's', workItemId: 1, at, ord: 900, provisional: false, withdrawn: false, origin: 'typed', text: 'Go', delivery: 'sent', error: null } }],
      turn(),
      // The next reply starts before the one above it is read from the transcript, as does the calls line's count.
      item('w1', 1, first, { provisional: true }),
      turn(2),
      item('w2', 2, 'Second text.', { provisional: true }),
      item('w1', 1, first, { kind: 'aside' }),
      turn(13),
      item('w3', 3, 'W', { provisional: true }),
      item('w2', 2, 'Second text.', { kind: 'aside' }),
      ...grown('W', text, { provisional: true }),
      // Read from the transcript with its primary response, a reply still grows by its later blocks, its details.
      ...grown(text, whole, { primaryResponse: text }),
    ];
    const moved = await page.evaluate(async (steps) => {
      const seen = () => {
        const top = document.querySelector('.timeline')!.getBoundingClientRect().top;
        const lines = new Map<string, number[]>();

        for (const row of document.querySelectorAll<HTMLElement>('.timeline > li:not(.working)')) {
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);

          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const range = document.createRange();

            range.selectNodeContents(node);
            // The line under a reply goes down as the reply grows.
            const boxes = node.textContent!.trim() === '' || node.parentElement!.closest('.meta') !== null || !node.parentElement!.checkVisibility() ? [] : [...range.getClientRects()];

            if (boxes.length > 0) lines.set(`${row.dataset['id']} ${node.textContent!.trim().slice(0, 12)}`, boxes.map((box) => box.top - top));
          }
        }
        return lines;
      };
      const found: string[] = [];
      let before = seen();

      for (const [type, event] of steps) {
        (window as unknown as { emit(type: unknown, event: unknown): void }).emit(type, event);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const now = seen();

        // Text may change where it is, as a count or a `**` that turns bold does; each line drawn stays where it was.
        const stays = (top: number, is: number | undefined) => is !== undefined && Math.abs(is - top) <= 0.3;

        for (const [line, was] of before) {
          const is = now.get(line);

          if (is === undefined ? ![...now.values()].some(([top]) => stays(was[0]!, top)) : was.some((top, index) => !stays(top, is[index]))) found.push(`${line}: ${was.join()} to ${is?.join()} at ${JSON.stringify(event).slice(0, 1200)}`);
        }
        before = now;
      }
      return { found, lines: [...before.keys()].filter((line) => line.startsWith('w3')).map((line) => line.slice(3)) };
    }, steps);

    expect(moved.found).toEqual([]);
    expect(moved.lines).toEqual(['What', 'I', 'know:', 'the writer', 'the date', 'the zone', 'Callers:', 'export', 'audit', 'Caller', 'Zone', 'invoice', 'UTC', 'A quote.', '-\n| a', 'Next', 'Last.', 'More:', 'one']);
    await page.context().close();
  }, 60_000);

  it('shows a meta line\'s time, Copy and marks together: on hover or focus without message details, always with them or under a held or unconfirmed message', async () => {
    // Each item's meta line, the time on a session message's folded line, as what of them is seen: time, Copy, Dictated, delivery mark.
    const lines = (page: Page) => page.evaluate(() => {
      const seen = (element: Element | null): boolean => {
        if (element === null || !element.checkVisibility({ visibilityProperty: true })) return false;
        for (let one: Element | null = element; one !== null; one = one.parentElement) if (getComputedStyle(one).opacity === '0') return false;
        return true;
      };

      return [...document.querySelectorAll('.timeline > li[data-id]:is(.reply, .message, .from-session)')].map((item) => {
        const time = item.querySelector(':scope > .meta > time, :scope .bubble > .meta > time, :scope summary > time');
        const parts = [time === null ? null : `time ${seen(time)}`, ...[...item.querySelectorAll('.meta .copy, .meta .voice-mark, .delivery')].map((part) => `${part.className.split(' ')[0]} ${seen(part)}`)];

        return `${item.getAttribute('data-id')}: ${parts.filter((part) => part !== null).join(', ')}`;
      });
    });
    const page = await open(1280, 900, '?end=idle');
    const all = await lines(page);
    const held = (line: string): boolean => / delivery true/.test(line);

    // Unhovered: only the held and unconfirmed messages show their lines, time included; no other item, the first after a divider included.
    expect(all.filter(held).length).toBe(2);
    for (const line of all) expect(line, line).toMatch(held(line) ? /^[^:]+: time true(, \S+ true)+$/ : /^[^:]+: (time false)?(, )?(copy false)?$/);
    // Hovered, a reply's whole line shows; then the line hides again.
    const reply = page.locator('.timeline > .reply:not(.aside)').first();
    const id = await reply.getAttribute('data-id');
    const line = async (): Promise<string> => (await lines(page)).find((one) => one.startsWith(`${id}:`))!;

    await reply.hover();
    expect(await line()).toBe(`${id}: time true, copy true`);
    await page.mouse.move(0, 0);
    expect(await line()).toBe(`${id}: time false, copy false`);
    // The keyboard reaches Copy, and the whole line shows while it holds the focus.
    await reply.locator('.meta .copy').focus();
    expect(await line()).toBe(`${id}: time true, copy true`);
    await page.locator('#composer textarea, #composer [contenteditable]').first().focus();
    expect(await line()).toBe(`${id}: time false, copy false`);
    // A click that opens the reply gives it the focus, which shows no time once the pointer leaves; Copy stays with Show less.
    await reply.locator('.reply-fade').click({ position: { x: 5, y: 5 } });
    await page.mouse.move(0, 0);
    expect(await page.evaluate((id) => document.activeElement?.getAttribute('data-id'), id)).toBe(id);
    await expect.poll(line).toBe(`${id}: time false, copy true`);
    // With message details on, every line shows, Dictated included.
    const detailed = await open(1280, 900, '?end=idle&times=1');

    for (const one of await lines(detailed)) expect(one, one).not.toMatch(/false/);
    expect((await lines(detailed)).some((one) => one.includes('voice-mark true'))).toBe(true);
    // On a phone, with no hover, a line shows only where it always does, and never a meta line's Copy.
    const phone = await open(390, 844, '?end=idle', true);

    for (const one of await lines(phone)) expect(one, one).toMatch(held(one) ? /^[^:]+: time true(, (?!copy)\S+ true)+$/ : /^[^:]+: (time false)?(, )?(copy false)?$/);
    const phoneDetailed = await open(390, 844, '?end=idle&times=1', true);

    for (const one of await lines(phoneDetailed)) expect(one, one).toMatch(/^[^:]+: time true(, (copy false|\S+ true))*$/);
    for (const one of [page, detailed, phone, phoneDetailed]) await one.context().close();
  }, 30_000);

  for (const [name, width, height, mobile] of [['a desktop', 1280, 1900, false], ['a phone', 390, 2400, true]] as const) {
    it(`keeps a fold the operator opens or closes where it was in a conversation at its end, on ${name}, and follows the end again once scrolled there`, async () => {
      const page = await open(width, height, '?end=idle', mobile);
      const press = (selector: string) => (mobile ? page.locator(selector).first().tap({ position: { x: 5, y: 5 } }) : page.locator(selector).first().click({ position: { x: 5, y: 5 } }));
      // Each element `selector` finds first: its top below the pane's top, its height; and how far the pane is from its end.
      const at = (selector: string) => page.evaluate((selector) => {
        const pane = document.querySelector('.scroll')!;
        const box = document.querySelector(selector)!.getBoundingClientRect();

        return { top: Math.round(box.top - pane.getBoundingClientRect().top), height: Math.round(box.height), gap: Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight) };
      }, selector);
      const settle = () => settled(page);
      const toEnd = () => page.evaluate(() => {
        const pane = document.querySelector('.scroll')!;

        pane.scrollTop = pane.scrollHeight;
        pane.dispatchEvent(new Event('scroll'));
      });
      // The pane holds the end, and the fold is in view.
      const id = await page.locator('.reply.folded').first().getAttribute('data-id');
      const reply = `li[data-id="${id}"]`;
      const before = await at(reply);

      expect(before.gap).toBeLessThanOrEqual(1);
      expect(before.top).toBeGreaterThan(0);
      // A click opens the reply, which grows below where it was.
      await press(`${reply} .reply-fade`);
      await settle();
      const opened = await at(reply);

      expect(opened.height).toBeGreaterThan(before.height + 20);
      expect(Math.abs(opened.top - before.top)).toBeLessThanOrEqual(1);
      // Show less with room below keeps it too.
      await press(`${reply} .reply-toggle`);
      await settle();
      expect(Math.abs((await at(reply)).top - before.top)).toBeLessThanOrEqual(1);
      // Show less at the end moves it no further than the end must, and leaves its top in view.
      await press(`${reply} .reply-fade`);
      await settle();
      await toEnd();
      await settle();
      const ended = await at(reply);

      await press(`${reply} .reply-toggle`);
      await settle();
      const folded = await at(reply);

      expect(folded.top).toBeGreaterThanOrEqual(0);
      expect(folded.top - ended.top).toBeGreaterThanOrEqual(0);
      expect(folded.top - ended.top).toBeLessThanOrEqual(ended.height - folded.height + 1);
      // Closed at the end, it leaves the conversation following its end: what grows next, within the hold, is followed.
      await page.evaluate(() => void ((document.querySelector('.timeline > li:last-child') as HTMLElement).style.paddingBottom = '200px'));
      await settle();
      expect((await at('.timeline')).gap).toBeLessThanOrEqual(1);
      await page.evaluate(() => void ((document.querySelector('.timeline > li:last-child') as HTMLElement).style.paddingBottom = ''));
      // A session message's line, clicked or with Enter, at the end, keeps its place as it opens.
      for (const [index, how] of [[0, 'press'], [1, 'enter']] as const) {
        await toEnd();
        await settle();
        const line = await page.locator('.from-session > .from-fold > summary').nth(index).evaluate((element) => element.closest('li')!.getAttribute('data-id'));
        const target = `li[data-id="${line}"] > .from-fold > summary`;
        const shut = await at(target);

        expect(shut.gap, how).toBeLessThanOrEqual(1);
        if (how === 'press') await press(target);
        else {
          await page.locator(target).focus();
          await page.keyboard.press('Enter');
        }
        await settle();
        expect(await page.locator(target).evaluate((element) => (element.parentElement as HTMLDetailsElement).open), how).toBe(true);
        expect(Math.abs((await at(target)).top - shut.top), how).toBeLessThanOrEqual(1);
      }
      // Scrolled back to its end by the operator, which ends the hold, the conversation follows its end as it grows.
      await page.mouse.move(Math.round(width / 2), 200);
      await page.mouse.wheel(0, 5000);
      await settle();
      expect((await at('.timeline')).gap).toBeLessThanOrEqual(1);
      await page.evaluate(() => void ((document.querySelector('.timeline > li:last-child') as HTMLElement).style.paddingBottom = '300px'));
      await settle();
      expect((await at('.timeline')).gap).toBeLessThanOrEqual(1);
      await page.context().close();
    });
  }

  it('follows the end of a conversation that fit its pane when a fold closed there and a reply then overflows it', async () => {
    const page = await open(1280, 3400, '?end=idle');
    const pane = () => page.evaluate(() => { const one = document.querySelector('.scroll')!; return { fits: one.scrollHeight <= one.clientHeight, gap: Math.round(one.scrollHeight - one.scrollTop - one.clientHeight) }; });
    const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const reply = page.locator(`li[data-id="${await page.locator('.reply.folded').first().getAttribute('data-id')}"]`);

    await reply.locator('.reply-fade').click({ position: { x: 5, y: 5 } });
    await page.mouse.wheel(0, 100);
    await frames();
    expect((await pane()).fits).toBe(true);
    // Show less while it fits, then, within the hold, the end grows past the pane.
    await reply.locator('.reply-toggle').click();
    await frames();
    expect((await pane()).fits).toBe(true);
    await page.evaluate(() => void ((document.querySelector('.timeline > li:last-child') as HTMLElement).style.paddingBottom = '2000px'));
    await frames();
    expect(await pane()).toEqual({ fits: false, gap: 0 });
    await page.context().close();
  });

  it('draws what the operator said on one tint surface: a message, a slash command, an answer message and the reference above a typed answer', async () => {
    const surface = (page: Page, selector: string) => page.evaluate((selector) => [...document.querySelectorAll(selector)].map((element) => {
      const style = getComputedStyle(element);

      return [style.backgroundColor, style.borderTopLeftRadius, style.borderBottomRightRadius, style.borderTopWidth, style.borderLeftWidth, style.paddingLeft].join(' ');
    }), selector);
    const page = await open(1280, 900);
    const boxes = await surface(page, '.message .box');

    expect(await page.locator('.message .box.answers').count()).toBe(1);
    // A slash command is a message like any other, in the message's font.
    expect(new Set(await page.evaluate(() => [...document.querySelectorAll('.message .box')].map((box) => getComputedStyle(box).fontFamily))).size).toBe(1);
    expect(new Set(boxes).size).toBe(1);
    expect(boxes[0]).toMatch(/ 8px 8px 0px 0px 12px$/);
    await page.context().close();

    const typed = await open(1280, 900, '?typed=1');
    const [box] = await edges(typed, '#composer .composer');

    expect(await surface(typed, '.answer-ref')).toEqual([boxes[0]]);
    expect((await edges(typed, '.answer-ref'))[0]!.right).toBe(box!.right);
    await typed.context().close();
  });

  it('draws every card on one surface across the column: question card, artifact row, permission card, harness request, terminal prompt and message approval', async () => {
    const seen = new Set<string>();

    // At the same time, since five pages one after another take about half the test's time limit.
    await Promise.all(['permission', 'native-permission', 'question', 'prompt', 'server'].map(async (end) => {
      const page = await open(1280, 900, `?end=${end}`);
      const [box] = await edges(page, '#composer .composer');
      const cards = await page.evaluate(() => [...document.querySelectorAll('.question-card.qc, .artifact-open, .request')].map((card) => {
        const style = getComputedStyle(card);
        const rect = card.getBoundingClientRect();

        return { edges: `${Math.round(rect.left)} ${Math.round(rect.right)}`, surface: [style.backgroundColor, style.borderTopColor, style.borderTopWidth, style.borderTopLeftRadius, style.paddingTop, style.paddingLeft].join(' ') };
      }));

      expect(await page.locator('.request').count(), end).toBe(1);
      expect(new Set(cards.map((card) => card.edges)), end).toEqual(new Set([`${box!.left} ${box!.right}`]));
      for (const card of cards) seen.add(card.surface);
      await page.context().close();
    }));

    expect([...seen]).toHaveLength(1);
    expect([...seen][0]).toMatch(/ 1px 8px 10px 14px$/);
  });

  it('leaves as much room above a card\'s or a tint\'s first line, or the first under a question card\'s tabs, as below its last, with a mouse, a touch screen and on a phone', async () => {
    // At the same time, since six pages one after another take about as long as a test may.
    await Promise.all(([[1280, 900, false, false], [1280, 900, false, true], [390, 844, true, true]] as const).flatMap(([width, height, mobile, touch]) =>
      // The permission card, then a terminal prompt with a typed answer's reference; both hold the open and Still open question cards.
      ['?end=permission', '?end=prompt&typed=1'].map(async (search) => {
        const page = await open(width, height, search, mobile, touch);
        const surfaces = await page.evaluate(() => [...document.querySelectorAll('.question-card.qc, .artifact-open, .request, .message .box, .answer-ref')].filter((surface) => surface.checkVisibility()).map((surface) => {
          // What the surface draws: its text, and its boxes with a fill or a border, such as an option row or a button.
          const drawn: DOMRect[] = [];
          const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);

          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            if (node.textContent!.trim() === '' || !node.parentElement!.checkVisibility({ visibilityProperty: true }) || node.parentElement!.closest('.qc-sr, .qc-head') !== null) continue;
            const range = document.createRange();

            range.selectNodeContents(node);
            drawn.push(...range.getClientRects());
          }

          for (const element of surface.querySelectorAll('*')) {
            const style = getComputedStyle(element);

            if (element.closest('.qc-head') === null && element.checkVisibility({ visibilityProperty: true }) && (parseFloat(style.borderTopWidth) > 0 || style.backgroundColor !== 'rgba(0, 0, 0, 0)')) drawn.push(element.getBoundingClientRect());
          }

          const box = surface.getBoundingClientRect();
          const style = getComputedStyle(surface);
          const sized = drawn.filter((rect) => rect.height > 0);

          return {
            name: surface.className,
            above: Math.min(...sized.map((rect) => rect.top)) - (surface.querySelector('.qc-head')?.getBoundingClientRect().bottom ?? box.top + parseFloat(style.borderTopWidth)),
            below: box.bottom - parseFloat(style.borderBottomWidth) - Math.max(...sized.map((rect) => rect.bottom)),
          };
        }));
        const label = `${width}${touch ? ' touch' : ''} ${search}`;

        expect(surfaces.length, label).toBeGreaterThan(8);
        // A line's text sits a pixel or two off its line box's middle, by the font's ascent and descent.
        for (const one of surfaces) expect(Math.abs(one.above - one.below), `${label} ${one.name}: ${one.above} above, ${one.below} below`).toBeLessThanOrEqual(2.5);
        await page.context().close();
      }),
    ));
  });

  it('draws a harness\'s question and a terminal prompt\'s options as the question card\'s rows', async () => {
    const row = (page: Page, selector: string) => page.locator(selector).first().evaluate((option) => {
      const style = getComputedStyle(option);

      return [style.borderTopWidth, style.borderTopLeftRadius, style.paddingLeft, style.backgroundColor, Math.round(option.getBoundingClientRect().width - option.parentElement!.getBoundingClientRect().width)].join(' ');
    });
    const card = await open(1280, 900);
    const expected = await row(card, '.question-card.qc .qc-option:not(.qc-selected)');

    await card.context().close();

    for (const end of ['question', 'prompt']) {
      const page = await open(1280, 900, `?end=${end}`);

      expect(await row(page, '.request .qc-option:not(.qc-selected)'), end).toBe(expected);
      await page.context().close();
    }
  });

  it('starts each fold\'s label and the turn\'s row at the column\'s left edge, the chevron after the label and an opened session message under its sender', async () => {
    const page = await open(1280, 900, '?end=activity');
    const [box] = await edges(page, '#composer .composer');

    const marks = await edges(page, '.from-fold > summary > .fold-chevron');
    // The line starts with the message's icon.
    const labels = await edges(page, '.from-fold > summary > .from-icon');

    expect(marks.length).toBeGreaterThan(0);
    expect(labels).toHaveLength(marks.length);
    expect(new Set(labels.map((one) => one.left))).toEqual(new Set([box!.left]));
    expect(marks.every((mark, index) => mark.left >= labels[index]!.right && mark.right <= box!.right)).toBe(true);

    expect((await edges(page, '.working > :first-child'))[0]!.left).toBe(box!.left);
    // Closed, the chevron points right; opened, down, and the text and its actions start under the sender's name.
    const turned = () => page.locator('.from-fold > summary > .fold-chevron').first().evaluate((chevron) => getComputedStyle(chevron).transform);

    expect(await turned()).toBe('none');
    await page.locator('.from-fold > summary .from-gist').first().click();
    // The chevron turns in a transition, which a slow runner may still be in after a fixed wait.
    await expect.poll(turned).toBe('matrix(0, 1, -1, 0, 0, 0)');
    const [name] = await edges(page, '.from-fold[open] > summary > .from-who', true);

    expect((await edges(page, '.from-fold[open] .from-text', true))[0]!.left).toBe(name!.left);
    expect(await page.locator('.from-fold[open] .from-body').first().evaluate((body) => getComputedStyle(body).borderLeftWidth)).toBe('0px');
    expect(await page.locator('.from-fold[open] .from-actions .copy').first().evaluate((copy) => [copy.checkVisibility({ opacityProperty: true, visibilityProperty: true }), getComputedStyle(copy).opacity])).toEqual([true, '1']);
    await page.context().close();
  });

  it("folds each turn into one line under its message that opens to its chapters, each calls line opening to one line per call", async () => {
    for (const fold of ['', '&fold=0']) {
      const page = await open(1280, 900, `?updates=1&tail=4&end=idle${fold}`);
      const [box] = await edges(page, '#composer .composer');
      const lines = () => page.locator('.timeline > .turn > details > summary').allInnerTexts();
      const tops = () => page.evaluate(() => [...document.querySelectorAll('.timeline > li')].map((item) => Math.round(item.getBoundingClientRect().top + document.querySelector('.timeline')!.closest('.scroll')!.scrollTop)));
      const first = page.locator('.turn-fold').first();

      // Each finished turn is one line right after its message, its final reply after it; Focus mode closes it, off opens it.
      expect(await lines(), fold).toEqual(['Worked for 10m · 10 updates · 61 tool calls', 'Worked for 3s · 1 agent message', 'Worked for 4m · 4 updates · 22 tool calls']);
      expect(await page.locator('.timeline > .turn').first().evaluate((turn) => [turn.previousElementSibling!.className, turn.nextElementSibling!.matches('.reply:not(.aside)')]), fold).toEqual(['message', true]);
      expect(await first.evaluate((details: HTMLDetailsElement) => details.open), fold).toBe(fold !== '');
      // The line is a fold as the others: its label at the column's left edge, then its chevron.
      const [mark] = await edges(page, '.turn-fold > summary > .fold-chevron');
      const [label] = await edges(page, '.turn-fold > summary > .turn-label', true);

      expect(label!.left, fold).toBe(box!.left);
      expect(mark!.left, fold).toBeGreaterThanOrEqual(label!.right);
      // Hovering the line moves nothing; opened, it lists its chapters at the same edge, ending at the column's right edge, every calls line closed.
      const before = await tops();

      await page.locator('.turn-fold > summary').first().hover();
      expect(await tops(), fold).toEqual(before);
      if (fold === '') await page.locator('.turn-fold > summary').first().click();
      await expect.poll(() => first.evaluate((details: HTMLDetailsElement) => [details.open, getComputedStyle(details.querySelector('.fold-chevron')!).transform])).toEqual([true, 'matrix(0, 1, -1, 0, 0, 0)']);
      expect(await first.locator('.calls-fold[open]').count(), fold).toBe(0);
      const inside = await edges(page, '.turn-fold[data-fold="turn:m1"] .turn-chapters > li.aside > .body', true);

      expect(inside, fold).toHaveLength(9);
      expect(new Set(inside.map((one) => one.left)), fold).toEqual(new Set([label!.left]));
      expect(new Set((await edges(page, '.turn-fold[data-fold="turn:m1"] .turn-chapters > li')).map((one) => one.right)), fold).toEqual(new Set([box!.right]));
      expect(await first.locator('.turn-chapters > li').evaluateAll((rows) => rows.slice(0, 6).map((row) => (row.classList.contains('chapter-calls') ? row.querySelector('summary')!.textContent : row.className))), fold).toEqual(['Start · 4 tool calls · 2m', 'reply aside', '3 tool calls · 2m', 'reply aside', '4 tool calls · 2m', 'stage-line']);
      // A calls line sits 6 px under its update, 10 px before the next chapter, and the final reply 12 px under the turn.
      const gaps = await first.evaluate((details) => {
        const box = (one: Element) => one.getBoundingClientRect();
        const rows = [...details.querySelectorAll('.turn-chapters > li')];
        const above = (row: Element) => Math.round(box(row.firstElementChild!).top - box(row.previousElementSibling!).bottom);
        const turn = details.closest('.turn')!;

        return { calls: rows.slice(1).filter((row) => row.matches('.chapter-calls')).map(above), chapters: rows.slice(1).filter((row) => !row.matches('.chapter-calls')).map(above), reply: Math.round(box(turn.nextElementSibling!.firstElementChild!).top - box(details).bottom) };
      });

      // An update's text adds up to 2 px of its own.
      expect(gaps.calls.every((gap) => gap >= 6 && gap <= 8), `${fold} calls ${gaps.calls.join()}`).toBe(true);
      expect(gaps.chapters.every((gap) => gap >= 10 && gap <= 12), `${fold} chapters ${gaps.chapters.join()}`).toBe(true);
      expect(gaps.reply, fold).toBeGreaterThanOrEqual(12);
      expect(gaps.reply, fold).toBeLessThanOrEqual(14);
      // A calls line opens to its newest 20 calls, one line each, a long one cut with an ellipsis, then Show 5 earlier reads the rest.
      await first.locator('.calls-fold > summary').first().click();
      await expect.poll(() => first.locator('.call').count()).toBe(20);
      const calls = await first.locator('.call').evaluateAll((all) => all.map((call) => [Math.round(call.getBoundingClientRect().height), call.scrollWidth > call.clientWidth]));

      expect(new Set(calls.map(([height]) => height)).size, fold).toBe(1);
      expect(calls.at(-1)![1], fold).toBe(true);
      await first.locator('.calls-earlier').click();
      await expect.poll(() => first.locator('.call').count()).toBe(25);
      await page.context().close();
    }
  });

  it("shows each item's time at the column's right edge right under it while hovered, its Copy at the left, moving nothing, and none in an open turn", async () => {
    const page = await open(1280, 900, '?updates=1&end=idle&fold=0');
    const [box] = await edges(page, '#composer .composer');
    const tops = () => page.evaluate(() => [...document.querySelectorAll('.timeline > li, .turn-chapters > li')].map((row) => Math.round(row.getBoundingClientRect().top + document.querySelector('.scroll')!.scrollTop)));
    const before = await tops();

    for (const [row, text] of [['.timeline > .reply:not(.aside)', '.body'], ['.timeline > .message', '.box']] as const) {
      const item = page.locator(row).first();

      await item.locator(text).first().hover();
      const placed = await item.evaluate((one, text) => {
        const time = one.querySelector('.meta > time')!.getBoundingClientRect();
        const copy = one.querySelector('.meta .copy')?.getBoundingClientRect();
        const above = one.querySelector(text)!.getBoundingClientRect();

        return { visible: one.querySelector('.meta > time')!.checkVisibility({ visibilityProperty: true, opacityProperty: true }), right: Math.round(time.right), under: time.top >= above.bottom - 1 && time.top - above.bottom <= 8, copyLeft: copy === undefined ? null : Math.round(copy.left - above.left) };
      }, text);

      expect(placed, row).toEqual({ visible: true, right: box!.right, under: true, copyLeft: row.endsWith('.message') ? null : 0 });
      expect(await tops(), row).toEqual(before);
    }
    expect(await page.locator('.turn-chapters .meta').count()).toBe(0);

    await page.context().close();
  });

  it('draws a line between agents in an opened turn as large as one outside it', async () => {
    const page = await open(1280, 900, '?end=idle&calm=1&long=1');

    for (const line of await page.locator('.timeline > .turn > .calls-fold > summary').all()) await line.click();
    await expect.poll(() => page.locator('.agent-lines .from-line').count()).toBeGreaterThan(0);
    expect(new Set(await page.locator('.from-line').evaluateAll((all) => all.map((line) => getComputedStyle(line).fontSize))).size).toBe(1);
    await page.context().close();
  });

  it('spaces items 12 px apart, 6 px before a reply that follows no turn, 24 px before the operator\'s message and a divider, 8 px between our messages and 2 px within a run', async () => {
    const page = await open(1280, 900, '?updates=1&tail=2');
    // The gap between two items as drawn: from the end of what the one above draws to the start of what this one draws.
    const gaps = await page.evaluate(() => {
      const kind = (item: Element | null): string => (item === null ? 'start' : (['day', 'continued', 'message', 'live-calls', 'from-session', 'aside', 'turn', 'note', 'artifact', 'working'].find((name) => item.classList.contains(name)) ?? 'reply'));
      const drawn = (item: Element): { top: number; bottom: number } => {
        const boxes = [...item.querySelectorAll('*')].filter((one) => one.checkVisibility()).map((one) => one.getBoundingClientRect()).filter((box) => box.height > 0);
        const own = item.getBoundingClientRect();

        // An item that is only text, as a divider or a note, draws its own content box.
        return boxes.length === 0 || ['day', 'continued', 'note'].some((name) => item.classList.contains(name)) ? { top: own.top + parseFloat(getComputedStyle(item).paddingTop), bottom: own.bottom } : { top: Math.min(...boxes.map((box) => box.top)), bottom: own.bottom - parseFloat(getComputedStyle(item).paddingBottom) };
      };

      return [...new Set([...document.querySelectorAll('.timeline > li')].map((item) => `${kind(item.previousElementSibling)} > ${kind(item)}: ${item.previousElementSibling === null ? Math.round(parseFloat(getComputedStyle(item).paddingTop)) : Math.round(drawn(item).top - drawn(item.previousElementSibling).bottom)}`))].sort();
    });
    const wide = (pair: string) => /> (day|continued|message): /.test(pair);
    const tight = (pair: string) => /^(aside|from-session|turn) > (aside|from-session|turn): /.test(pair);
    // A box's edge may fall on half a pixel, so a gap reads within 1 px of its rule.
    const within = (pair: string, rule: number): boolean => Math.abs(Number(pair.split(': ')[1]) - rule) <= 1;

    expect(gaps.length).toBeGreaterThan(8);
    for (const pair of gaps) {
      expect(within(pair, pair.startsWith('start >') ? 0 : pair.startsWith('message > message') ? 8 : wide(pair) ? 24 : tight(pair) ? 2 : /^turn > reply: /.test(pair) ? 12 : /> live-calls: /.test(pair) ? (pair.startsWith('message') ? 12 : 0) : /^live-calls > reply: /.test(pair) ? 10 : /> reply: /.test(pair) ? 6 : 12), pair).toBe(true);
    }

    expect(gaps.filter(tight).length).toBeGreaterThan(0);
    await page.context().close();
  });

  it('gives every control of the conversation a 44 px target on a phone, option rows 56 px, with no sideways scroll', async () => {
    const page = await open(390, 844, '?updates=1&end=question&typed=1&long=1', true);

    await page.locator('.from-fold > summary .from-gist').first().click();
    await page.locator('.turn-fold > summary').first().click();
    await page.locator('.calls-fold > summary').first().click();
    await page.locator('.calls-earlier').waitFor();
    await page.locator('.reply.folded .reply-fade').first().click({ position: { x: 5, y: 5 } });
    await page.locator('.reply-toggle[aria-expanded="true"]').first().waitFor();
    const measured = await page.evaluate(() => {
      const controls = ['.earlier-items', '.note-fold > summary', '.from-fold > summary', '.turn-fold > summary', '.calls-fold > summary', '.calls-earlier', '.reply-toggle[aria-expanded="true"]', '.continued-from', '.answer-ref', '.from-open', '.from-actions .copy', '.meta .resend', '.artifact-open', '.request .qc-primary', '.request .question-other', '.question-waiting'];
      const heights = (selector: string): number[] => [...document.querySelectorAll(selector)].filter((control) => control.checkVisibility()).map((control) => Math.round(control.getBoundingClientRect().height));
      const scroller = document.querySelector('.timeline')!.closest('.scroll')!;

      return { missing: controls.filter((selector) => heights(selector).length === 0), short: controls.filter((selector) => heights(selector).some((height) => height < 44)), rows: heights('.qc-option'), overflow: scroller.scrollWidth - scroller.clientWidth };
    });

    expect(measured.missing).toEqual([]);
    expect(measured.short).toEqual([]);
    expect(measured.rows.length).toBeGreaterThan(2);
    expect(Math.min(...measured.rows)).toBeGreaterThanOrEqual(56);
    expect(measured.overflow).toBe(0);
    await page.context().close();
  });

  it('draws a note as one line cut with an ellipsis, which a click or a tap opens whole in its place and another closes', async () => {
    for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]] as const) {
      const page = await open(width, height, '?long=1', mobile);
      /** Each note's text: its rendered lines, whether it is cut with an ellipsis, whether it is a fold, open, and the column's sideways overflow. */
      const notes = (): Promise<Array<{ text: string; lines: number; ellipsis: boolean; fold: boolean; open: boolean; overflow: number }>> =>
        page.evaluate(() => {
          const scroller = document.querySelector('.timeline')!.closest('.scroll')!;

          return [...document.querySelectorAll<HTMLElement>('.timeline > .note')].map((note) => {
            const line = note.querySelector<HTMLElement>('.note-text')!;
            const range = document.createRange();

            range.selectNodeContents(line);
            return {
              text: line.innerText,
              lines: new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size,
              ellipsis: getComputedStyle(line).textOverflow === 'ellipsis' && line.scrollWidth > line.clientWidth,
              fold: note.querySelector('summary') !== null,
              open: note.querySelector('details')?.open === true,
              overflow: scroller.scrollWidth - scroller.clientWidth,
            };
          });
        });
      const press = (text: string) => (mobile ? page.locator('.note summary', { hasText: text }).tap() : page.locator('.note summary', { hasText: text }).click());
      const [short, unbroken, twoLines] = await notes();

      // A short note is plain text; the long ones and the one of two lines are closed folds of one line.
      expect(short, `${width}`).toMatchObject({ text: 'Allowed once from Android · Chrome.', lines: 1, ellipsis: false, fold: false });
      expect(unbroken, `${width}`).toMatchObject({ lines: 1, ellipsis: true, fold: true, open: false });
      expect(twoLines, `${width}`).toMatchObject({ text: 'Codex is retrying. …', lines: 1, fold: true, open: false });

      await press('unbroken-unbroken');
      await press('Codex is retrying');
      const [, unbrokenOpen, twoLinesOpen] = await notes();

      expect([unbrokenOpen!.open, unbrokenOpen!.lines > 1, unbrokenOpen!.overflow], `${width}`).toEqual([true, true, 0]);
      expect(twoLinesOpen, `${width}`).toMatchObject({ text: 'Codex is retrying.\nAttempt 2 of 5.', lines: 2, open: true });

      await press('unbroken-unbroken');
      expect((await notes())[1], `${width}`).toMatchObject({ lines: 1, ellipsis: true, open: false });

      // The keyboard opens a note too.
      await page.locator('.note summary', { hasText: 'unbroken-unbroken' }).focus();
      await page.keyboard.press('Enter');
      expect((await notes())[1]!.open, `${width}`).toBe(true);
      await page.context().close();
    }
  });

  it('makes a note a fold as it is cut, and plain text again once it fits and is closed, as the column narrows and widens', async () => {
    const page = await open(1280, 900);
    const fold = (): Promise<boolean> => page.evaluate(() => document.querySelector('.timeline > .note summary') !== null);

    expect(await fold()).toBe(false);
    // The column narrowed below the note's width, then widened again.
    await page.evaluate(() => void (document.querySelector<HTMLElement>('.timeline')!.style.width = '120px'));
    await page.waitForFunction(() => document.querySelector('.timeline > .note summary') !== null);
    await page.evaluate(() => void (document.querySelector<HTMLElement>('.timeline')!.style.width = ''));
    await page.waitForFunction(() => document.querySelector('.timeline > .note summary') === null);

    // Opened while cut, then closed once it fits: plain text again.
    await page.evaluate(() => void (document.querySelector<HTMLElement>('.timeline')!.style.width = '120px'));
    await page.locator('.timeline > .note summary').first().click();
    // Another fold's change draws the conversation again, with the note's fold open.
    await page.locator('.reply.folded .reply-fade').first().click({ position: { x: 5, y: 5 } });
    await page.locator('.reply-toggle[aria-expanded="true"]').first().waitFor();
    await page.evaluate(() => void (document.querySelector<HTMLElement>('.timeline')!.style.width = ''));
    expect(await page.evaluate(() => document.querySelector<HTMLDetailsElement>('.timeline > .note details')?.open)).toBe(true);
    await page.locator('.timeline > .note summary').first().click();
    // With no other draw of the conversation; the browser tells the note it closed in a later task, so it may take more than a frame.
    await page.waitForFunction(() => document.querySelector('.timeline > .note summary') === null);
    await page.context().close();
  });

  it('keeps a long sender name, work item title, slash command and held reason inside the column, the time and actions still shown', async () => {
    for (const [width, height, mobile] of [[1280, 900, false], [1040, 900, false], [390, 844, true]] as const) {
      const page = await open(width, height, '?long=1&times=1', mobile);

      // The folds that hold only work between agents, then the message with the longest sender name, which shows Copy and Open <sender>.
      for (const fold of await page.locator('.timeline > .turn > .calls-fold > summary').all()) await fold.click();
      await page.locator('.from-session', { hasText: 'unbroken' }).locator('summary .fold-chevron').click();
      await page.locator('.from-fold[open] .from-actions .copy').waitFor();
      // Halfway round, a turning chevron's box is wider than at rest.
      await page.evaluate(() => Promise.all(document.getAnimations().filter((one) => one instanceof CSSTransition).map((one) => one.finished)));
      const out = await page.evaluate(() => {
        const column = document.querySelector('.timeline')!.getBoundingClientRect();
        const scroller = document.querySelector('.timeline')!.closest('.scroll')!;
        const beyond = [...document.querySelectorAll('.timeline > li, .from-fold > summary > *, .from-actions > *, .message .box, .message .meta > *, .meta .resend')].filter((one) => one.checkVisibility()).filter((one) => { const box = one.getBoundingClientRect(); return box.right > column.right + 0.5 || box.left < column.left - 4.5; }).map((one) => one.className);

        return { beyond, overflow: scroller.scrollWidth - scroller.clientWidth, stamps: [...document.querySelectorAll('.from-fold > summary > .stamp')].filter((stamp) => stamp.getBoundingClientRect().width > 20).length, lines: document.querySelectorAll('.from-fold > summary').length, actions: [...document.querySelectorAll<HTMLElement>('.meta .resend, .from-actions > button')].filter((one) => one.checkVisibility()).map((one) => { const box = one.getBoundingClientRect(); const clip = one.closest('.meta-marks, .from-actions')!.getBoundingClientRect(); return `${one.textContent!.trim().slice(0, 12)}: ${box.width >= 14 && box.left >= clip.left - 0.5 && box.right <= clip.right + 0.5}`; }) };
      });

      expect(out.beyond, String(width)).toEqual([]);
      // However long the name, a failure's word shows whole.
      expect(await page.locator('.from-outcome.failed').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().right <= one.closest('.timeline')!.getBoundingClientRect().right))).toEqual([true]);
      expect(out.overflow, String(width)).toBe(0);
      expect(out.lines, String(width)).toBe(6);
      // The opened one's time stands under its text.
      expect(out.stamps, String(width)).toBe(out.lines - 1);
      // The opened message's Copy and Open <sender>, then Open console and Send again under our two messages: each drawn whole.
      expect(out.actions, String(width)).toEqual([': true', 'Open Codex s: true', 'Open console: true', 'Send again: true']);
      await page.context().close();
    }
  });

  it('keeps the composer box in a conversation column under 600 px beside a wide list', async () => {
    const page = await open(1040, 900, '?end=permission');
    const [box] = await edges(page, '#composer .composer');
    const texts = await edges(page, '.timeline > .reply > .body', true);
    const cards = await edges(page, '.question-card.qc');

    expect(new Set(texts.map((one) => one.left))).toEqual(new Set([box!.left]));
    expect(new Set(cards.map((one) => `${one.left} ${one.right}`))).toEqual(new Set([`${box!.left} ${box!.right}`]));
    await page.context().close();
  });

  it.each([['a desktop', 1280, false], ['a phone', 390, true]] as const)('cuts a permission card\'s command to three lines, and Show more opens it in its place on %s', async (_, width, mobile) => {
    const page = await open(width, 800, '?end=permission&command=30', mobile);
    const toggle = page.locator('.permission-toggle > summary');
    const command = () => page.evaluate(() => {
      const box = document.querySelector('.permission-summary')!;
      const text = box.querySelector('span')!;

      return { top: Math.round(box.getBoundingClientRect().top), lines: Math.round(text.clientHeight / parseFloat(getComputedStyle(text).lineHeight)), whole: text.scrollHeight <= text.clientHeight };
    });
    const shot = async (name: string) => process.env['SHOTS'] && (await page.screenshot({ path: `${process.env['SHOTS']}/${mobile ? 'phone' : 'desktop'}-command-${name}.png` }));

    await toggle.waitFor();
    const closed = await command();

    expect([closed.lines, closed.whole, await toggle.textContent()]).toEqual([3, false, 'Show more']);
    const toggleTop = (await toggle.boundingBox())!.y;

    await shot('closed');
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('.permission-toggle')!.textContent === 'Show less');
    await settled(page);
    // Past the pane's one-second hold for a fold, a resize that would follow the end still leaves the command and its toggle where they were.
    await page.evaluate(() => {
      const real = Date.now;

      Date.now = () => real() + 2_000;
    });
    await page.setViewportSize({ width, height: 790 });
    await page.waitForFunction(() => innerHeight === 790);
    await settled(page);
    expect((await toggle.boundingBox())!.y).toBe(toggleTop);
    expect(await command()).toEqual({ top: closed.top, lines: 30, whole: true });
    expect(await toggle.textContent()).toBe('Show less');
    await shot('open');
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('.permission-toggle')!.textContent === 'Show more');
    expect((await command()).lines).toBe(3);
    await page.context().close();
  });

  it('shows a permission card\'s command of three lines whole, with no Show more', async () => {
    const page = await open(1280, 800, '?end=permission&command=3');

    expect(await page.locator('.permission-summary').innerText()).toBe('echo step 1\necho step 2\necho step 3');
    expect(await page.locator('.permission-toggle').count()).toBe(0);
    await page.context().close();
  });

  it('keeps text 8 px in on a phone, where cards reach across the scroller between its scrollbar gutters, with no sideways scroll', async () => {
    const page = await open(390, 844, '?end=permission', true);
    const [box] = await edges(page, '#composer .composer');
    const texts = await edges(page, '.timeline > .reply > .body', true);
    const cards = await edges(page, '.question-card.qc, .request, .artifact-open');
    // The scroller keeps a scrollbar gutter on both sides, which a phone's overlay scrollbars leave empty and this browser's do not.
    const gutter = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.timeline')!.closest<HTMLElement>('.scroll')!;

      return (scroller.offsetWidth - scroller.clientWidth) / 2;
    });

    expect(box).toEqual({ left: 0, right: 390 });
    expect(new Set(cards.map((one) => `${one.left} ${one.right}`))).toEqual(new Set([`${gutter} ${390 - gutter}`]));
    expect(new Set(texts.map((one) => one.left))).toEqual(new Set([gutter + 8]));
    expect(await page.evaluate(() => {
      const scroller = document.querySelector('.timeline')!.closest('.scroll')!;

      return scroller.scrollWidth - scroller.clientWidth;
    })).toBe(0);
    await page.context().close();
  });

  it('puts Answer after the line of a card with a skipped question, and opens that question in its place and folds it back', async () => {
    for (const [width, mobile] of [[1280, false], [390, true]] as const) {
      const page = await open(width, 800, '?skipped=1', mobile);
      const row = page.locator('.closed-row');
      const shot = async (name: string) => process.env['SHOTS'] && (await page.screenshot({ path: `${process.env['SHOTS']}/${mobile ? 'phone' : 'desktop'}-${name}.png` }));

      await row.scrollIntoViewIfNeeded();

      const [line, button] = [(await row.locator('summary').boundingBox())!, (await row.locator('.qc-reopen').boundingBox())!];

      expect(button.x).toBeGreaterThanOrEqual(line.x + line.width);
      expect(Math.abs(button.y + button.height / 2 - line.y - line.height / 2)).toBeLessThanOrEqual(1);
      if (mobile) expect(button.height).toBeGreaterThanOrEqual(44);
      await shot('answer-line');
      await row.locator('.qc-reopen').click();

      const card = page.locator('.question-card[data-step="release-note"]');

      await card.waitFor();
      await shot('answer-open');
      await card.locator('.qc-dismiss').click();
      await row.waitFor();
      await page.context().close();
    }
  });

  it('keeps a question card\'s tabs inside it whatever their names, on a phone the shown one whole and the others cut equally, and scrolls the conversation from its Comment field', async () => {
    for (const [width, mobile] of [[1280, false], [1040, false], [390, true]] as const) {
      const page = await open(width, 800, '?end=questions', mobile);
      const card = page.locator('.question-card:has(.qc-tab)');

      await card.scrollIntoViewIfNeeded();

      const seen = await card.evaluate((element) => {
        const head = element.querySelector('.qc-head')!;
        const names = [...element.querySelectorAll('.qc-tab-name')].filter((name) => name.checkVisibility());
        const controls = [...element.querySelectorAll('.qc-tab, .qc-dismiss')].map((one) => one.getBoundingClientRect());
        const comment = element.querySelector('textarea')!;

        return { over: head.scrollWidth - head.clientWidth, names: names.length, tabs: element.querySelectorAll('.qc-tab').length, smallest: Math.min(...controls.flatMap((box) => [box.width, box.height])), apart: controls.every((box, index) => index === 0 || box.left >= controls[index - 1]!.right), rows: (comment.clientHeight - 8) / parseFloat(getComputedStyle(comment).fontSize) };
      });

      expect(seen, `${width}`).toMatchObject({ over: 0, tabs: 4, names: 4, apart: true });
      if (mobile) {
        expect(seen.smallest).toBeGreaterThanOrEqual(44);
        await card.locator('.qc-tab', { hasText: 'Push' }).click();
        await card.locator('.qc-tab[aria-current]', { hasText: 'Push' }).waitFor();

        const tabs = await card.locator('.qc-tab').evaluateAll((all) => all.map((tab) => {
          const name = tab.querySelector('.qc-tab-name')!;

          return { width: Math.round(tab.getBoundingClientRect().width), cut: name.scrollWidth > name.clientWidth };
        }));

        expect(tabs.map((tab) => tab.cut)).toEqual([true, true, true, false]);
        expect(Math.max(...tabs.slice(0, 3).map((tab) => tab.width)) - Math.min(...tabs.slice(0, 3).map((tab) => tab.width))).toBeLessThanOrEqual(1);
        expect(await card.locator('.qc-head').evaluate((head) => head.scrollWidth - head.clientWidth)).toBe(0);

        // Eight tabs, as skipped questions opened again can have, take rows inside the card, clear of the X.
        const eight = await card.locator('.qc-tabs').evaluate((strip) => {
          for (const tab of [...strip.children].slice(0, 3).concat(strip.children[0]!)) strip.append(tab.cloneNode(true));

          const boxes = [...strip.children].map((tab) => tab.getBoundingClientRect());
          const close = strip.parentElement!.querySelector('.qc-dismiss')!.getBoundingClientRect();

          return { tabs: boxes.length, smallest: Math.min(...boxes.map((box) => box.width)), clear: boxes.every((box) => box.right <= close.left) };
        });

        expect(eight).toMatchObject({ tabs: 8, clear: true });
        expect(eight.smallest).toBeGreaterThanOrEqual(44);
        if (process.env['SHOTS']) await card.screenshot({ path: `${process.env['SHOTS']}/phone-tabs-eight.png` });
      } else {
        expect(seen.rows, `${width}`).toBeLessThan(2.4);
      }

      // From the field, a wheel or a finger scrolls the conversation.
      const scrolled = () => card.evaluate((element) => element.closest('.scroll')!.scrollTop);
      const field = (await card.locator('textarea').boundingBox())!;
      const [x, y] = [field.x + 40, field.y + field.height / 2];
      const before = await scrolled();

      if (mobile) {
        const client = await page.context().newCDPSession(page);
        const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: number) => client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: at }] });

        await touch('touchStart', y);
        for (let moved = 10; moved <= 200; moved += 10) await touch('touchMove', y + moved);
        await touch('touchEnd', y);
      } else {
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, -200);
      }
      await expect.poll(scrolled, { message: `${width}` }).toBeLessThan(before);
      await page.context().close();
    }
  });

  it("shows a message's pictures side by side under its text, inside its bubble, and one opens in the viewer", async () => {
    for (const [width, mobile] of [[1280, false], [390, true]] as const) {
      const page = await open(width, 844, '?end=idle&files=1', mobile);
      const box = page.locator('.message .box:has(.sent-files)');

      await box.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.sent-picture')].every((one) => one.complete && one.naturalWidth > 0));

      const seen = await box.evaluate((element) => {
        const pictures = [...element.querySelectorAll('.sent-picture')].map((one) => one.getBoundingClientRect());

        return { heights: pictures.map((one) => one.height), over: element.scrollWidth - element.clientWidth, inside: pictures.every((one) => one.right <= element.getBoundingClientRect().right), text: element.textContent };
      });

      expect(seen, `${width}`).toEqual({ heights: [74, 74], over: 0, inside: true, text: 'Two pictures and a file.notes.pdf' });
      await box.locator('.sent-picture').first().click();
      expect(await page.locator('.lightbox').first().isVisible(), `${width}`).toBe(true);
      await page.context().close();
    }
  });
});

describe('the page while a reply streams', () => {
  it('restyles what the reply draws, never the page', async () => {
    const page = await open(1280, 900, '?end=working&updates=1&tail=8');
    const session = await page.context().newCDPSession(page);
    const events: Array<{ name: string; args?: { elementCount?: number } }> = [];

    session.on('Tracing.dataCollected', ({ value }) => events.push(...(value as unknown as typeof events)));
    await session.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'blink.debug'] } });
    await page.evaluate(async () => {
      const reply = { type: 'reply', id: 'streamed', sessionId: 's', at: Date.now(), ord: 9_000, provisional: true, kind: 'reply', answers: null, withdrawn: false, unread: false, primaryResponse: null, final: false };

      for (let words = 1; words <= 40; words++) {
        (window as unknown as { emit(type: string, event: unknown): void }).emit('reply', { reply: { ...reply, opening: 'some **bold** words and `code`\n\n'.repeat(words) } });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
    });

    const ended = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve));

    await session.send('Tracing.end');
    await ended;

    const restyled = events.filter((event) => event.name === 'UpdateLayoutTree').map((event) => event.args?.elementCount ?? 0);
    const all = await page.evaluate(() => document.querySelectorAll('*').length);

    expect(await page.locator('li[data-id="streamed"]').count()).toBe(1);
    // The reply was drawn as it grew, so the trace holds its passes.
    expect(restyled.filter((count) => count > 0).length).toBeGreaterThan(20);
    // One pass of the page at most, as the reply first shows.
    expect(restyled.filter((count) => count > all / 4).length, `passes over a quarter of ${all} elements: ${restyled.filter((count) => count > all / 4).join(' ')}`).toBeLessThanOrEqual(1);
    await page.context().close();
  });

  it('leaves the sash out of reach while a menu is open', async () => {
    const page = await open(1600, 900);
    const over = () =>
      page.evaluate(() => {
        const sash = [...document.querySelectorAll('.sash')].find((one) => one.checkVisibility())!.getBoundingClientRect();

        return document.elementFromPoint(sash.left + sash.width / 2, 600)?.closest('.sash') != null;
      });

    expect(await over()).toBe(true);
    await page.getByRole('button', { name: 'Attach files' }).click();
    expect(await over()).toBe(false);
    // A press there closes the menu and drags nothing.
    const place = await page.evaluate(() => {
      const sash = [...document.querySelectorAll('.sash')].find((one) => one.checkVisibility())!.getBoundingClientRect();

      return sash.left + sash.width / 2;
    });

    await page.mouse.move(place, 600);
    await page.mouse.down();
    expect(await page.evaluate(() => document.querySelector('.sash.dragging'))).toBeNull();
    await page.mouse.up();
    expect(await page.locator('[data-menu][data-open]').count()).toBe(0);
    await expect.poll(over).toBe(true);
    await page.context().close();
  });
});
