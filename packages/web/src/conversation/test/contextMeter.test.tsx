import { describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { clockTime, ContextMeter, contextFill, contextTip, tokens, windowName } from '../contextMeter.js';
import type { ContextDetailsState, ContextMenuState, ContextMeterActions } from '../contextMeter.js';
import type { ContextDetails, ContextView } from '@volant/shared/routes/sessionRoutes';
import { html } from '../../test/html.js';

const noActions = (): ContextMeterActions => ({ toggle: vi.fn(), retry: vi.fn(), compact: vi.fn(), cancel: vi.fn(), confirm: vi.fn(), escape: vi.fn() });

/** The meter's markup for a view, menu, Compact offer, details and time, with controls that do nothing. */
const renderContextMeter = (view: ContextView | null, menu?: ContextMenuState, compact?: boolean, details?: ContextDetailsState, now?: number, unreported?: string): string =>
  html(<ContextMeter view={view} {...(unreported === undefined ? {} : { unreported })} {...(menu === undefined ? {} : { menu })} {...(compact === undefined ? {} : { compact })} {...(details === undefined ? {} : { details })} {...(now === undefined ? {} : { now })} actions={noActions()} />);

/** A Claude Sonnet 4.6 session's context: a 200k window. */
const sonnet = (used: number): ContextView => ({ used, window: 200_000, model: 'claude-sonnet-4-6' });
/** A context with a window and no model, as Codex reports. */
const windowOnly = (used: number, window: number | null): ContextView => ({ used, window, model: null });
/** A context of a model whose window is not known. */
const unknownModel = (used: number, model: string): ContextView => ({ used, window: null, model });

describe('contextFill and contextTip', () => {
  it('fills with the share of the window in use, full at the window and unknown without one', () => {
    expect(contextFill(sonnet(50_000))).toBe(0.25);
    expect(contextFill(sonnet(190_000))).toBe(0.95);
    expect(contextFill(sonnet(250_000))).toBe(1);
    expect(contextFill(windowOnly(210_000, null))).toBeNull();
    expect(contextFill(windowOnly(210_000, 0))).toBeNull();
    expect(contextFill(null)).toBeNull();
  });

  it('says the share used and the space left, the size alone without a window, and when the harness reports none', () => {
    expect(contextTip(sonnet(124_000))).toBe('Context window: 62% used, 76k left');
    expect(contextTip(sonnet(250_000))).toBe('Context window: 100% used, 0 left');
    expect(contextTip(windowOnly(214_000, 1_000_000))).toBe('Context window: 21% used, 786k left');
    expect(contextTip(unknownModel(5_000, 'claude-next-9'))).toBe('Context window: 5k used');
    expect(contextTip(null)).toBe('Context size unknown');
    expect(contextTip(null, 'Antigravity')).toBe('Context use not reported');
    expect([tokens(950), tokens(1_499), tokens(967_000), tokens(1_000_000), tokens(1_250_000)]).toEqual(['950', '1k', '967k', '1M', '1.3M']);
  });
});

describe('ContextMeter', () => {
  const attr = (html: string, name: string): string | null => new RegExp(`<button[^>]*\\s${name}="([^"]*)"`).exec(html)?.[1] ?? null;
  const actions = (html: string): string[] => [...html.matchAll(/data-context="([^"]+)"/g)].map((match) => match[1]!);
  /** The dialog's text, one entry per line or cell. */
  const text = (html: string): string[] => {
    const host = document.createElement('div');

    host.innerHTML = html;
    return [...host.querySelectorAll('.context-menu :is(.context-head, .context-sub, .context-line, .context-heading, .context-limit, .context-window > span, .context-error > span)')].map((one) => one.textContent!);
  };

  it('draws only the ring, its details in its tooltip and accessible name, and its arc as long as the share of the window', () => {
    const html = renderContextMeter(sonnet(190_000));

    expect(html).toMatch(/^<button[^>]*><svg[^>]*>.*<\/svg><\/button>$/);
    expect(html.replace(/<[^>]*>/g, '')).toBe('');
    // Nearly full is drawn as any other size: no warning or error class.
    expect(attr(html, 'class')).toBe('composer-tool context-ring');
    expect(attr(html, 'data-tip')).toBe('Context window: 95% used, 10k left');
    expect(attr(html, 'aria-label')).toBe('Context window: 95% used, 10k left');
    expect(attr(html, 'aria-expanded')).toBe('false');
    expect(Number(/class="context-arc"[^>]*stroke-dasharray="([\d.]+) /.exec(html)![1])).toBeCloseTo(2 * Math.PI * 6 * 0.95, 1);
  });

  it('draws an unknown size as the track alone', () => {
    const html = renderContextMeter(null);

    expect(attr(html, 'class')).toBe('composer-tool context-ring unknown');
    expect(html).not.toContain('context-arc');
    expect(html).toContain('context-track');
  });

  it('opens to the share used, a grey bar and the tokens left, with Compact… at the foot, whose confirm replaces it', () => {
    const view = sonnet(171_000);
    const open = renderContextMeter(view, 'open', true);

    expect(attr(open, 'aria-expanded')).toBe('true');
    expect(text(open)).toEqual(['86% of context used', '171k of 200k tokens · 29k left']);
    expect(open).toContain('<div class="context-bar"><i style="width: 85.5%;"></i></div>');
    // Nearly full draws no warning: no note, no status colour.
    expect(open).not.toMatch(/warn|full|compacts/);
    expect(actions(open)).toEqual(['toggle', 'compact']);
    expect(actions(renderContextMeter(view, 'confirm', true))).toEqual(['toggle', 'compact-confirm', 'cancel']);
    expect(actions(renderContextMeter(view, 'open', false))).toEqual(['toggle']);
    expect(text(renderContextMeter(unknownModel(5_000, 'claude-next-9'), 'open'))).toEqual(['5k used', "Next 9's window size is unknown."]);
    expect(text(renderContextMeter(null, 'open', false, { state: 'none' }, undefined, 'Antigravity'))).toEqual(['Antigravity does not report how much of the context window this session uses.']);
  });

  describe('details', () => {
    const now = new Date(2026, 10, 26, 18, 0).getTime();
    const claude: ContextDetails = {
      harness: 'claude',
      parts: { cacheRead: 598_000, cacheWrite: 14_000, input: 2_000, output: 4_000, reasoning: null },
      windows: [
        { minutes: 300, limit: null, usedPercent: 79, resetsAt: new Date(2026, 10, 26, 21, 50).getTime() },
        { minutes: 10_080, limit: 'Fable', usedPercent: 0.4, resetsAt: null },
      ],
      limit: null,
    };

    it('shimmers while they load, and shows a failure with Try again in place, the headline kept', () => {
      const view = sonnet(124_000);
      const loading = renderContextMeter(view, 'open', true, { state: 'loading' }, now);

      expect(loading).toContain('<div class="context-loading" role="status" aria-label="Loading details"><i></i><i></i></div>');
      expect(actions(loading)).toEqual(['toggle', 'compact']);
      const failed = renderContextMeter(view, 'open', true, { state: 'failed', error: 'Claude Code did not answer <b>' }, now);

      expect(failed).toContain('<div class="context-error" role="alert"><span>Claude Code did not answer &lt;b&gt;</span>');
      expect(actions(failed)).toEqual(['toggle', 'retry', 'compact']);
      expect(text(failed)[0]).toBe('62% of context used');
      // Closed, the meter is the ring alone whatever the details hold.
      expect(renderContextMeter(view, 'closed', true, { state: 'shown', details: claude }, now)).not.toContain('context-menu');
    });

    it('shows the last reply on one line and each plan usage window with its share and reset', () => {
      expect(text(renderContextMeter(sonnet(124_000), 'open', false, { state: 'shown', details: claude }, now)).slice(2)).toEqual([
        'Last reply: 598k from cache, 16k new, 4k written',
        'Plan usage',
        '5-hour',
        '79% used',
        'Resets 9:50 PM',
        'Weekly (Fable)',
        '0% used',
      ]);
    });

    it('leaves out each part without data, and leads Plan usage with the limit the session is stopped at', () => {
      const none = { ...claude, parts: null, windows: null };

      // No parts (as after a compaction) and no plan usage read: nothing below the headline.
      for (const windows of [null, []]) {
        expect(text(renderContextMeter(sonnet(18_000), 'open', false, { state: 'shown', details: { ...none, windows } }, now))).toEqual(['9% of context used', '18k of 200k tokens · 182k left']);
      }
      const stopped = { ...none, limit: { kind: 'usage' as const, resetsAt: new Date(2026, 10, 26, 16, 20).getTime() } };

      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: stopped }, now)).slice(1)).toEqual(['Plan usage', 'Usage limit reached. Resets 4:20 PM.']);
      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: { ...stopped, limit: { kind: 'throttle', resetsAt: null } } }, now)).at(-1)).toBe('Rate limited. Reset time unknown.');
    });

    it('names a window by its length, and says a time briefly', () => {
      expect([300, 60, 10_080, 2_880, 90, null, 0].map((minutes) => windowName({ minutes, limit: null, usedPercent: 0, resetsAt: null }))).toEqual(['5-hour', '1-hour', 'Weekly', '2-day', '90-minute', 'Usage', 'Usage']);
      expect(clockTime(new Date(2026, 10, 26, 9, 5).getTime(), now)).toBe('9:05 AM');
      expect(clockTime(new Date(2026, 10, 27, 9, 5).getTime(), now)).toBe('Fri, Nov 27, 9:05 AM');
    });
  });

  it('calls the action each control names, and Escape in the open menu closes it without reaching the page', () => {
    const host = document.createElement('div');
    const outer = vi.fn();
    const press = (menu: ContextMenuState, control: string): string[] => {
      const actions = noActions();

      render(<ContextMeter view={sonnet(124_000)} menu={menu} compact details={{ state: 'failed', error: 'No answer.' }} actions={actions} />, host);
      host.querySelector<HTMLButtonElement>(`[data-context="${control}"]`)!.click();
      return Object.entries(actions).filter(([, action]) => vi.mocked(action).mock.calls.length > 0).map(([name]) => name);
    };

    host.addEventListener('keydown', outer);
    expect([press('closed', 'toggle'), press('open', 'retry'), press('open', 'compact'), press('confirm', 'compact-confirm'), press('confirm', 'cancel')]).toEqual([['toggle'], ['retry'], ['compact'], ['confirm'], ['cancel']]);
    const actions = noActions();

    render(<ContextMeter view={sonnet(124_000)} menu="open" compact actions={actions} />, host);
    host.querySelector('.context-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(vi.mocked(actions.escape)).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('escapes a model name in its details', () => {
    const host = document.createElement('div');

    host.innerHTML = renderContextMeter(unknownModel(1, '<img src=x>'), 'open');
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.context-sub')!.textContent).toContain('<img src=x>');
  });
});
