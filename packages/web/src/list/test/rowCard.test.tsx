import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { timeAt } from '@volant/shared/time';
import { TIP_DELAY_MS, TIP_WARM_MS } from '../../shell/tip.js';
import { listRow } from '../../test/pageFixtures.js';
import { AIM_MS, cardPlace, detailLines, RowCard, rowCards, towardCard } from '../rowCard.js';
import type { ListRow } from '../listState.js';

const NOW = Date.UTC(2026, 11, 14, 15, 0);
const HARNESSES = [{ id: 'claude', label: 'Claude', icon: 'M0 0h24v24H0z' }];
const link = (index: number, patch: Partial<PageRow['links'][number]> = {}): PageRow['links'][number] => ({ label: `PR #${index}`, url: `https://github.com/acme/storefront/pull/${index}`, kind: 'pr', badge: String(index), glyph: '\u{ea64}', color: { dark: '#3fb950', light: '#1a7f37' }, mentioned: false, ...patch });

/** The card of `row` drawn alone. */
function card(row: ListRow, open?: (which: string, external: boolean) => void): HTMLElement {
  const host = document.createElement('div');

  render(<RowCard row={row} open={open} context={{ icons: {}, harnesses: HARNESSES, repos: [{ name: 'acme/storefront', folder: 'D:/git/storefront' }], now: NOW }} />, host);
  return host;
}
const facts = (host: HTMLElement): string[][] => [...host.querySelectorAll('dt')].map((name) => [name.textContent!, name.nextElementSibling!.textContent!]);

describe("a list row's card", () => {
  it('shows the whole title, the status in words with its time, each detail and the error in full, and the waiting question', () => {
    const row = listRow(1, {
      title: 'Coupon and gift card together round the order total twice',
      sourceTitle: 'Rounding bug',
      time: { text: '6m', label: 'Waiting since', at: NOW - 6 * 60_000 },
      mark: { kind: 'question', glyph: '', title: 'Answer a question' },
      details: [
        { text: 'Answer a question', title: null, tone: null },
        { text: 'Writing the coupon rounding…  · 2m', title: 'Writing the coupon rounding test for refunds', tone: null },
        { text: 'Waits to start · 2 of 2 sessions running', title: 'Volant Code starts at most 2 sessions at once.', tone: null },
      ],
      issue: { tone: 'attention', text: 'Ticket left the assigned state' },
      questions: 2,
      questionSession: 's1',
      question: 'Should refunds round half-even like the checkout does?',
    });
    const host = card(row);

    // A source without a logo (the card's icons are empty) leaves the logo out.
    expect(host.querySelector('.rc-logo, .source-logo')).toBeNull();
    expect([host.querySelector('.rc-title')!.textContent, host.querySelector('.rc-sub')!.textContent]).toEqual(['Coupon and gift card together round the order total twice', 'Ticket title: Rounding bug']);
    expect(host.querySelector('.rc-status b')!.textContent).toBe('Answer a question');
    expect(host.querySelector('.rc-when')!.textContent).toBe(` · Waiting since ${timeAt(NOW - 6 * 60_000, NOW)} (6 min ago)`);
    // The detail that names the mark is not said twice; a cut one shows whole with its age; one with an explanation shows it under it.
    expect([...host.querySelectorAll('.rc-status-text > .rc-line')].map((line) => line.textContent)).toEqual([
      'Writing the coupon rounding test for refunds  · 2m',
      'Waits to start · 2 of 2 sessions runningVolant Code starts at most 2 sessions at once.',
      'Ticket left the assigned state',
    ]);
    expect(host.querySelector('.rc-question')!.textContent).toBe('?2 questions wait in an earlier sessionShould refunds round half-even like the checkout does?');
  });

  it('names the ticket, repository with its folder, branch, playbook, session with its model and effort, times and priority, leaving out what has no value', () => {
    const row = listRow(1, {
      ticket: 'gh acme/storefront#18941',
      url: 'https://github.com/acme/storefront/issues/18941',
      repo: { text: 'storefront', title: 'acme/storefront' },
      branch: 'fix/coupon-rounding',
      playbook: 'dev:fix-bug',
      harness: { id: 'claude', live: true },
      model: 'claude-opus-5-5',
      effort: 'high',
      startedAt: NOW - 3_600_000,
      createdAt: NOW - 86_400_000,
      priority: 'Urgency: BLOCKING   Severity: HIGH',
    });

    expect(facts(card(row))).toEqual([
      ['Ticket', 'gh acme/storefront#18941github.com/acme/storefront/issues/18941'],
      ['Repository', 'acme/storefront D:/git/storefront'],
      ['Branch', ' fix/coupon-rounding'],
      ['Playbook', 'dev:fix-bug'],
      ['Session', ' Claude · Opus 5.5 · High · running'],
      ['Started', timeAt(NOW - 3_600_000, NOW)],
      ['Created', timeAt(NOW - 86_400_000, NOW)],
      ['Priority', 'Urgency: BLOCKING · Severity: HIGH'],
    ]);
    // A stand-in playbook, an ad-hoc ticket's empty address and an ended session.
    expect(facts(card(listRow(2, { ticket: 'ad-hoc 41', playbook: 'ad-hoc', standIn: true, harness: { id: 'codex', live: false } })))).toEqual([
      ['Ticket', 'ad-hoc 41'],
      ['Session', ' codex · ended'],
    ]);
  });

  it('says a detail its tooltip repeats once: the tooltip line holding its words takes its place with its age, the rest follow', () => {
    // An approval summary whose tooltip repeats it before the last state.
    expect(detailLines({ text: 'Post the review, approve · 2h', title: 'Post the review, approve\nLast state: 5 of 5 checked', tone: null })).toEqual(['Post the review, approve · 2h', 'Last state: 5 of 5 checked']);
    // An uncut approval summary, whose tooltip holds only the last state, even when the state holds the summary's words.
    expect(detailLines({ text: 'Post the review · 2h', title: 'Last state: 5 of 5 checked', tone: null })).toEqual(['Post the review · 2h', 'Last state: 5 of 5 checked']);
    expect(detailLines({ text: 'drafting · 2h', title: 'Last state: drafting tests', tone: null })).toEqual(['drafting · 2h', 'Last state: drafting tests']);
    // A cut one, and a state from an earlier session, which its tooltip names.
    expect(detailLines({ text: 'Writing the coupon…  · 2m', title: 'Writing the coupon rounding test\nLast state: drafting', tone: null })).toEqual(['Writing the coupon rounding test  · 2m', 'Last state: drafting']);
    expect(detailLines({ text: 'fixing tests · 1m', title: 'Last state: fixing tests', tone: 'dim' })).toEqual(['Last state: fixing tests · 1m', null]);
    // A tooltip that says the age already, a summary with an ellipsis of its own, and an error cut across its lines.
    expect(detailLines({ text: 'No state · 40m', title: 'No state for 40m', tone: 'warning' })).toEqual(['No state for 40m', null]);
    expect(detailLines({ text: 'Checking… waiting · 2h', title: 'Checking… waiting\nLast state: drafting', tone: null })).toEqual(['Checking… waiting · 2h', 'Last state: drafting']);
    expect(detailLines({ text: 'Setup failed\nnpm ci exited…', title: 'Setup failed\nnpm ci exited with code 1', tone: null })).toEqual(['Setup failed\nnpm ci exited with code 1', null]);
    // A tooltip that explains rather than repeats follows whole.
    expect(detailLines({ text: 'Waits to start · 2 of 2 sessions running', title: 'Volant Code starts at most 2 sessions at once.', tone: null })).toEqual(['Waits to start · 2 of 2 sessions running', 'Volant Code starts at most 2 sessions at once.']);
    const host = card(listRow(1, { mark: { kind: 'send', glyph: '', title: 'Approve to send' }, details: [{ text: 'Post the review, approve · 2h', title: 'Post the review, approve\nLast state: 5 of 5 checked', tone: null }] }));

    expect([...host.querySelectorAll('.rc-status-text > :not(:first-child)')].map((line) => line.textContent)).toEqual(['Post the review, approve · 2hLast state: 5 of 5 checked']);
  });

  it("lists six links with their state in words, whether the ticket names them and a web link's address, counts the rest, and opens the ticket or a link on a click", () => {
    const links = [link(1, { state: 'merged' }), link(2, { state: 'open' }), link(3, { state: 'draft' }), link(4, { kind: 'issue', label: '#4', state: 'not-planned', mentioned: true }), link(5, { kind: 'url', label: 'Rollout plan', color: null }), link(6, { state: 'queued' }), link(7), link(8)];
    const open = vi.fn();
    const host = card(listRow(1, { links, url: 'https://github.com/acme/storefront/issues/1' }), open);

    const words = (one: Element) => [...one.querySelectorAll(':scope > :not(.rc-link-icon)')].map((part) => part.textContent).join(' ');

    expect([...host.querySelectorAll('.rc-link')].map(words)).toEqual(['PR #1 Merged', 'PR #2 Open', 'PR #3 Draft', '#4 Not planned named in the ticket', 'Rollout plan github.com/acme/storefront/pull/5', 'PR #6 In merge queue']);
    expect(host.querySelector('.rc-section > .rc-muted')!.textContent).toBe('+2 more');
    // Each is a link to its address, no Tab stop; a click opens it as the row's does, Ctrl outside the page.
    expect([...host.querySelectorAll<HTMLAnchorElement>('a')].map((one) => [one.getAttribute('href'), one.tabIndex])[2]).toEqual(['https://github.com/acme/storefront/pull/2', -1]);
    host.querySelectorAll<HTMLElement>('.rc-link')[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    host.querySelector<HTMLElement>('a.rc-url')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(open.mock.calls).toEqual([['1', false], ['ticket', true]]);
    expect(host.querySelector('.rc-hl')).toBeNull();
  });

  it('shows the comments with their times, Rework, where the work runs and why only there, and an unstarted prompt', () => {
    const row: ListRow = { ...listRow(1, { comment: { glyph: '\u{ea6b}', title: 'Mon, Dec 14, 9:00 AM\nNote 1\n\nMon, Dec 14, 10:00 AM\nNote 2' }, returned: 2, workedIn: 'env-b', onlyHere: 'It is snoozed', adhocPrompt: 'Explain why the nightly import skips archived customers' }), environmentName: 'laptop', shownProject: { key: 'acme', name: 'ACME Storefront' } };
    const host = card(row);

    expect([...host.querySelectorAll('.rc-note')].map((one) => one.textContent)).toEqual([
      'Mon, Dec 14, 9:00 AM\nNote 1\n\nMon, Dec 14, 10:00 AM\nNote 2',
      '\u{eae2}Rework: 2 earlier work items for this ticket started a session using this playbook or a playbook listed in Rework of',
    ]);
    // The environment it was last worked in is named only where the page knows it.
    expect(facts(host).slice(-3)).toEqual([['Environment', ' laptop'], ['Project', 'AS ACME Storefront'], ['Starts only here', 'It is snoozed']]);
    expect(host.querySelector('.rc-prompt')!.textContent).toBe('Explain why the nightly import skips archived customers');
  });

  it('sits 10 px right of the list with its top at the row, kept 8 px inside the window, its notch at the row', () => {
    const view = { width: 1200, height: 700 };

    expect(cardPlace({ top: 100, height: 60 }, 340, { width: 360, height: 300 }, view)).toEqual({ left: 350, top: 100, notch: 30 });
    // Near the window's bottom it rises; the notch stays at the row's middle.
    expect(cardPlace({ top: 600, height: 60 }, 340, { width: 360, height: 300 }, view)).toEqual({ left: 350, top: 392, notch: 238 });
    // A window too narrow for it beside the list keeps it inside.
    expect(cardPlace({ top: 0, height: 60 }, 900, { width: 360, height: 300 }, view)).toMatchObject({ left: 832, top: 8 });
  });
});

describe('the row card beside the list', () => {
  let list: HTMLElement;
  let host: HTMLElement;
  let listening: AbortController;
  let rows: Map<string, ListRow>;
  let phone = false;
  let opened: unknown[][];

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <aside class="side"><div id="list"><nav class="work-list">
        <div class="row" data-row="item:1" tabindex="0"><span class="row-title">One</span><span class="row-link"></span></div>
        <div class="row" data-row="item:2" tabindex="-1"><span class="row-title">Two</span></div>
        <div class="row" data-row="item:3" tabindex="-1"><span class="row-title">Three</span></div>
      </nav></div></aside>
      <button class="away">Away</button>
      <div id="row-card" class="glass" role="tooltip" hidden></div>`;
    list = document.getElementById('list')!;
    host = document.getElementById('row-card')!;
    rows = new Map([
      ['item:1', listRow(1, { title: 'One', links: [link(5, { state: 'open' })] })],
      ['item:2', listRow(2, { title: 'Two' })],
      ['item:3', listRow(3, { title: 'Three' })],
    ]);
    opened = [];
    phone = false;
    listening = new AbortController();
  });

  afterEach(() => {
    listening.abort();
    vi.useRealTimers();
  });

  const start = () => rowCards({ card: host, list, side: document.querySelector('.side')!, rowOf: (key) => rows.get(key) ?? null, context: () => ({ icons: {}, harnesses: [], repos: [], now: NOW }), phone: () => phone, openLink: (...args) => opened.push(args), signal: listening.signal });
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const pointer = (target: EventTarget, type: string, init: { pointerType?: string; related?: Element | null; x?: number; y?: number } = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true });

    Object.defineProperties(event, { pointerType: { value: init.pointerType ?? 'mouse' }, relatedTarget: { value: init.related ?? null }, clientX: { value: init.x ?? 0 }, clientY: { value: init.y ?? 0 } });
    target.dispatchEvent(event);
  };
  const shown = () => (host.hidden ? null : (host.querySelector('.rc-title')?.textContent ?? null));

  it('shows after the mouse rests 500 ms on a row, at once on the next row, naming itself on the row, and hides as the pointer leaves the list', () => {
    start();
    pointer($('[data-row="item:1"] .row-title'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS - 1);
    expect(shown()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(shown()).toBe('One');
    expect($('[data-row="item:1"]').getAttribute('aria-describedby')).toBe('row-card');

    // The row is one target: another of its parts under the pointer changes nothing.
    const drawn = host.innerHTML;

    pointer($('[data-row="item:1"] .row-link'), 'pointerover');
    expect(host.innerHTML).toBe(drawn);

    // Straight down, away from the card, the next row takes it at its first move.
    pointer($('[data-row="item:1"]'), 'pointerout', { related: $('[data-row="item:2"]'), x: 100, y: 40 });
    pointer($('[data-row="item:2"] .row-title'), 'pointerover', { x: 100, y: 41 });
    pointer($('[data-row="item:2"] .row-title'), 'pointermove', { x: 100, y: 41 });
    expect(shown()).toBe('Two');
    expect($('[data-row="item:1"]').hasAttribute('aria-describedby')).toBe(false);

    pointer($('[data-row="item:2"]'), 'pointerout', { related: $('.away'), x: 100, y: 80 });
    pointer($('.away'), 'pointermove', { x: 100, y: 81 });
    expect(shown()).toBeNull();
    vi.advanceTimersByTime(TIP_WARM_MS);
    pointer($('[data-row="item:1"]'), 'pointerover');
    expect(shown()).toBeNull();
  });

  it('follows its row as the list changes, and hides once the row goes', () => {
    const cards = start();

    pointer($('[data-row="item:1"]'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS);
    rows.set('item:1', listRow(1, { title: 'One, renamed' }));
    cards.refresh();
    expect(shown()).toBe('One, renamed');
    rows.delete('item:1');
    cards.refresh();
    expect(shown()).toBeNull();
  });

  it('hides on a press, which keeps that row quiet until the pointer leaves it, and on a scroll of the list, a resize or Escape', () => {
    start();
    const showOne = () => {
      pointer($('[data-row="item:1"]'), 'pointerover');
      vi.advanceTimersByTime(TIP_DELAY_MS);
    };

    showOne();
    pointer($('[data-row="item:1"]'), 'pointerdown');
    expect(shown()).toBeNull();
    pointer($('[data-row="item:1"] .row-title'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
    pointer($('[data-row="item:1"]'), 'pointerout', { related: $('.away') });
    vi.advanceTimersByTime(TIP_WARM_MS);

    showOne();
    list.dispatchEvent(new Event('scroll'));
    expect(shown()).toBeNull();
    pointer($('[data-row="item:1"]'), 'pointerout', { related: $('.away') });
    vi.advanceTimersByTime(TIP_WARM_MS);
    // A scroll while the pointer rests drops the wait.
    pointer($('[data-row="item:1"]'), 'pointerover');
    list.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
    pointer($('[data-row="item:1"]'), 'pointerout', { related: $('.away') });
    vi.advanceTimersByTime(TIP_WARM_MS);

    showOne();
    window.dispatchEvent(new Event('resize'));
    expect(shown()).toBeNull();
    pointer($('[data-row="item:1"]'), 'pointerout', { related: $('.away') });
    vi.advanceTimersByTime(TIP_WARM_MS);

    // Escape hides it and goes no further.
    showOne();
    const outer = vi.fn();

    document.addEventListener('keydown', outer);
    $('[data-row="item:1"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    document.removeEventListener('keydown', outer);
    expect([shown(), outer.mock.calls.length]).toEqual([null, 0]);
  });

  it('shows nothing for a touch, on a phone, or while a row menu is open', () => {
    start();
    pointer($('[data-row="item:1"]'), 'pointerover', { pointerType: 'touch' });
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();

    phone = true;
    pointer($('[data-row="item:1"]'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
    pointer($('[data-row="item:1"]'), 'pointerout', { related: $('.away') });

    phone = false;
    document.body.insertAdjacentHTML('beforeend', '<div class="row-menu" role="menu"></div>');
    pointer($('[data-row="item:2"]'), 'pointerover');
    vi.advanceTimersByTime(TIP_DELAY_MS);
    expect(shown()).toBeNull();
  });

  it('shows at once for a row the keyboard focuses, moves with the focus, and Escape hides it, keeping the focus', () => {
    start();
    const focusVisible = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? this === document.activeElement : Element.prototype.closest.call(this, selector) === this;
    });

    $('[data-row="item:1"]').focus();
    expect(shown()).toBe('One');
    $('[data-row="item:2"]').focus();
    expect(shown()).toBe('Two');
    expect($('[data-row="item:2"]').getAttribute('aria-describedby')).toBe('row-card');
    $('[data-row="item:2"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect([shown(), document.activeElement]).toEqual([null, $('[data-row="item:2"]')]);
    focusVisible.mockRestore();
  });

  describe('as the pointer leaves its row', () => {
    // Rows 40 px tall from the top, 300 px wide; the card at 310 to 670 across, 0 to 400 down.
    const at = (key: string) => ({ y: (Number(key.slice(5)) - 1) * 40 + 20 });
    const showOne = () => {
      pointer($('[data-row="item:1"]'), 'pointerover', { x: 200, y: 20 });
      vi.advanceTimersByTime(TIP_DELAY_MS);
      host.getBoundingClientRect = () => ({ left: 310, right: 670, top: 0, bottom: 400, width: 360, height: 400, x: 310, y: 0, toJSON: () => ({}) });
    };
    /** The pointer leaves row 1 at (`x`, 40) for row `to` below it, or for `.away`. */
    const leave = (x: number, to: string | null) => pointer($('[data-row="item:1"]'), 'pointerout', { related: to === null ? $('.away') : $(`[data-row="${to}"]`), x, y: 40 });
    const move = (target: Element, x: number, y: number) => {
      pointer(target, 'pointerover', { x, y });
      pointer(target, 'pointermove', { x, y });
    };

    it('heads for the card across another row: the card stays, and on the card it stays until the pointer leaves it', () => {
      start();
      showOne();
      leave(250, 'item:2');
      move($('[data-row="item:2"]'), 270, 50);
      move($('[data-row="item:3"]'), 295, 85);
      vi.advanceTimersByTime(AIM_MS - 1);
      expect(shown()).toBe('One');
      pointer($('[data-row="item:3"]'), 'pointerout', { related: host, x: 310, y: 95 });
      pointer(host, 'pointerover', { x: 312, y: 96 });
      vi.advanceTimersByTime(AIM_MS * 4);
      expect(shown()).toBe('One');

      // A press in the card keeps it; a click on its link opens the link as the row's own does, and hides it.
      pointer(host.querySelector('.rc-link')!, 'pointerdown');
      expect(shown()).toBe('One');
      host.querySelector<HTMLElement>('.rc-link')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect([opened, shown()]).toEqual([[['item:1', '0', false]], null]);
    });

    it('leaves the card for its row and keeps it, or for anywhere else and hides it', () => {
      start();
      showOne();
      leave(300, null);
      pointer(host, 'pointerover', { x: 311, y: 20 });
      pointer(host, 'pointerout', { related: $('[data-row="item:1"] .row-title') });
      pointer($('[data-row="item:1"] .row-title'), 'pointerover');
      vi.advanceTimersByTime(AIM_MS);
      expect(shown()).toBe('One');
      leave(300, null);
      pointer(host, 'pointerover', { x: 311, y: 20 });
      pointer(host, 'pointerout', { related: $('.away') });
      expect(shown()).toBeNull();
    });

    it('moving away from the card switches to the row under the pointer at once, or hides it off the rows', () => {
      start();
      showOne();
      leave(100, 'item:2');
      move($('[data-row="item:2"]'), 100, 60);
      expect(shown()).toBe('Two');

      pointer($('[data-row="item:2"]'), 'pointerout', { related: $('.away'), x: 100, y: 80 });
      pointer($('.away'), 'pointermove', { x: 80, y: 120 });
      expect(shown()).toBeNull();
    });

    it('judges the move that leaves the row from where the pointer was in it, so a move straight down switches at once at the boundary', () => {
      start();
      showOne();
      pointer($('[data-row="item:1"]'), 'pointermove', { x: 100, y: 38 });
      leave(100, 'item:2');
      move($('[data-row="item:2"]'), 100, 40);
      expect(shown()).toBe('Two');
    });

    it('a card the keyboard showed passes to the pointer on the card, so a link taking the focus keeps it until the click', () => {
      start();
      const focusVisible = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        return selector === ':focus-visible' ? this === document.activeElement : Element.prototype.closest.call(this, selector) === this;
      });

      $('[data-row="item:1"]').focus();
      focusVisible.mockRestore();
      expect(shown()).toBe('One');
      pointer(host, 'pointerover', { x: 320, y: 20 });
      host.querySelector<HTMLElement>('.rc-link')!.focus();
      expect(shown()).toBe('One');
      host.querySelector<HTMLElement>('.rc-link')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(opened).toEqual([['item:1', '0', false]]);
    });

    it('a pointer that stops short of the card ends the heading after the wait: the row under it takes the card', () => {
      start();
      showOne();
      leave(250, 'item:2');
      move($('[data-row="item:2"]'), 270, 50);
      vi.advanceTimersByTime(AIM_MS);
      expect(shown()).toBe('Two');
    });

    it('takes a move as toward the card inside the triangle from the pointer to its left edge', () => {
      const box = { left: 310, top: 0, bottom: 400 };

      expect([towardCard({ x: 250, y: 40 }, { x: 290, y: 100 }, box), towardCard({ x: 250, y: 40 }, { x: 300, y: 30 }, box), towardCard({ x: 250, y: 40 }, { x: 250, y: 80 }, box), towardCard({ x: 250, y: 40 }, { x: 200, y: 40 }, box)]).toEqual([true, true, false, false]);
    });
  });
});
