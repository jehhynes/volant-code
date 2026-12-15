/**
 * The composer's context meter, drawn by the web page: a small ring that fills with the share of the model's context window the session uses,
 * with the numbers in its tooltip and a Compact action in its menu.
 */

import { modelName } from '@volant/shared/models';
import { timeAt } from '@volant/shared/time';
import type { ContextDetails, ContextView, UsageWindow } from '@volant/shared/routes/sessionRoutes';

/** The details' state in the dialog: not read, being read, shown, or failed with the reason. */
export type ContextDetailsState = { readonly state: 'none' } | { readonly state: 'loading' } | { readonly state: 'shown'; readonly details: ContextDetails } | { readonly state: 'failed'; readonly error: string };

/** How full the context window is, 0 to 1; null without a reading or a window. */
export function contextFill(view: ContextView | null | undefined): number | null {
  return view == null || view.window === null || view.window <= 0 ? null : Math.min(1, Math.max(0, view.used / view.window));
}

/** A token count as the meter shows it: 950, 12k, 124k, 1.2M, 1M. */
export function tokens(count: number): string {
  if (count < 1_000) {
    return String(Math.round(count));
  }

  if (count < 1_000_000) {
    return `${Math.round(count / 1_000)}k`;
  }

  return `${Number((count / 1_000_000).toFixed(1))}M`;
}

/** The ring's tooltip and accessible name: the share used and the space left, or what is known; `unreported` for a harness that reports none. */
export function contextTip(view: ContextView | null | undefined, unreported: string | null = null): string {
  const fill = contextFill(view);

  return unreported !== null ? 'Context use not reported' : view == null ? 'Context size unknown' : fill === null ? `Context window: ${tokens(view.used)} used` : `Context window: ${percent(fill)} used, ${tokens(left(view))} left`;
}

const percent = (fill: number): string => `${Math.round(fill * 100)}%`;
const left = (view: ContextView): number => Math.max(0, (view.window ?? 0) - view.used);

/** The ring's circumference: a circle of radius 6 in a 16 by 16 box. */
const RING = 2 * Math.PI * 6;

/** The menu's state: closed, open, or open asking to confirm Compact. */
export type ContextMenuState = 'closed' | 'open' | 'confirm';

/** A usage window's name by its length, as Codex's own panel names them: 5-hour, Weekly, else hours or days; with its limit when not the default. */
export function windowName(window: UsageWindow): string {
  const minutes = window.minutes;
  const length =
    minutes === null || minutes <= 0
      ? 'Usage'
      : minutes === 10_080
        ? 'Weekly'
        : minutes % 1_440 === 0
          ? `${minutes / 1_440}-day`
          : minutes % 60 === 0
            ? `${minutes / 60}-hour`
            : `${minutes}-minute`;

  return window.limit === null ? length : `${length} (${window.limit})`;
}

/** A time as the details show it (`timeAt`). */
export function clockTime(at: number, now: number): string {
  return timeAt(at, now);
}

/** What the meter's controls do, given by the composer that draws it. */
export interface ContextMeterActions {
  /** The ring: opens or closes the menu. */
  toggle(): void;
  /** Try again after the details failed to read. */
  retry(): void;
  /** Compact…, which asks to confirm, Cancel, which goes back, and Compact, which sends `/compact`. */
  compact(): void;
  cancel(): void;
  confirm(): void;
  /** Escape while the menu is open: back from Compact's question, else closed. */
  escape(): void;
}

/** A thin grey bar filled to `fill`, 0 to 1. */
const Bar = ({ fill, thin = false }: { fill: number; thin?: boolean }) => (
  <div class={`context-bar${thin ? ' thin' : ''}`}>
    <i style={{ width: `${(fill * 100).toFixed(1)}%` }} />
  </div>
);

/** The headline, drawn from the session's view at once: the share used, a bar and the tokens left; else the size, or why there is none. */
function Headline({ view, unreported }: { view: ContextView | null | undefined; unreported: string | null }) {
  const fill = contextFill(view);

  if (unreported !== null || view == null) {
    return <div class="context-line">{unreported !== null ? `${unreported} does not report how much of the context window this session uses.` : 'Context size unknown.'}</div>;
  }

  if (fill === null) {
    return (
      <>
        <div class="context-head">
          <b>{tokens(view.used)}</b> used
        </div>
        <div class="context-sub">{`${view.model === null ? "This model" : modelName(view.model)}'s window size is unknown.`}</div>
      </>
    );
  }

  return (
    <>
      <div class="context-head">
        <b>{percent(fill)}</b> of context used
      </div>
      <Bar fill={fill} />
      <div class="context-sub">{`${tokens(view.used)} of ${tokens(view.window!)} tokens · ${tokens(left(view))} left`}</div>
    </>
  );
}

/** The details below the headline: a shimmer while they load, the failure with Try again, else the last reply and plan usage, each left out without data. */
function Details({ details, now, retry }: { details: ContextDetailsState; now: number; retry: () => void }) {
  if (details.state === 'loading') {
    return (
      <div class="context-loading" role="status" aria-label="Loading details">
        <i />
        <i />
      </div>
    );
  }

  if (details.state === 'failed') {
    return (
      <div class="context-error" role="alert">
        <span>{details.error}</span>
        <button class="context-action" type="button" data-context="retry" onClick={retry}>
          Try again
        </button>
      </div>
    );
  }

  if (details.state === 'none') {
    return null;
  }

  const { parts, limit } = details.details;
  const windows = details.details.windows ?? [];

  return (
    <>
      {parts === null ? null : <div class="context-sub">{`Last reply: ${tokens(parts.cacheRead)} from cache, ${tokens(parts.input + (parts.cacheWrite ?? 0))} new, ${tokens(parts.output)} written`}</div>}
      {limit === null && windows.length === 0 ? null : (
        <div class="context-section">
          <div class="context-heading">Plan usage</div>
          {limit === null ? null : <div class="context-limit">{`${limit.kind === 'throttle' ? 'Rate limited.' : 'Usage limit reached.'} ${limit.resetsAt === null ? 'Reset time unknown.' : `Resets ${clockTime(limit.resetsAt, now)}.`}`}</div>}
          {windows.map((window) => (
            <div class="context-window">
              <span>{windowName(window)}</span>
              <span>{`${Math.round(window.usedPercent)}% used`}</span>
              <Bar fill={Math.min(1, Math.max(0, window.usedPercent / 100))} thin />
              {window.resetsAt === null ? null : <span class="context-reset">{`Resets ${clockTime(window.resetsAt, now)}`}</span>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The context meter: an icon button with a ring that fills, in the description colour at every level, with the share of the context window in
 * use, dashed while the size or the window is unknown; its tooltip and accessible name say the share and the space left. A click opens its
 * dialog: the headline from the session's view, the details the composer reads as it opens (none for a harness that reports no context,
 * `unreported`), and, for a session the composer can talk to (`compact`), Compact… at the foot, whose confirm replaces the foot before `/compact`
 * is sent. Each control names itself in `data-context`, so the composer can give it the focus.
 */
export function ContextMeter({ view, unreported = null, menu = 'closed', compact = false, details = { state: 'none' }, now = Date.now(), actions }: { view: ContextView | null | undefined; unreported?: string | null; menu?: ContextMenuState; compact?: boolean; details?: ContextDetailsState; now?: number; actions: ContextMeterActions }) {
  const fill = contextFill(view);
  const tip = contextTip(view, unreported);
  const escape = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && menu !== 'closed') {
      event.stopPropagation();
      actions.escape();
    }
  };
  const button = (
    <button class={`composer-tool context-ring${fill === null ? ' unknown' : ''}`} type="button" data-context="toggle" data-tip={tip} aria-label={tip} aria-haspopup="dialog" aria-expanded={menu !== 'closed' ? 'true' : 'false'} onClick={actions.toggle} onKeyDown={escape}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <circle class="context-track" cx="8" cy="8" r="6" fill="none" stroke-width="2" />
        {fill === null ? null : <circle class="context-arc" cx="8" cy="8" r="6" fill="none" stroke-width="2" stroke-linecap="round" stroke-dasharray={`${(RING * fill).toFixed(2)} ${RING.toFixed(2)}`} transform="rotate(-90 8 8)" />}
      </svg>
    </button>
  );

  if (menu === 'closed') {
    return button;
  }

  return (
    <>
      {button}
      <div class="glass context-menu" role="dialog" aria-label="Context window" tabIndex={-1} onKeyDown={escape}>
        <Headline view={view} unreported={unreported} />
        <Details details={details} now={now} retry={actions.retry} />
        {!compact ? null : menu === 'confirm' ? (
          <div class="context-section">
            <div class="context-confirm">Compact now? Only a summary of the conversation stays.</div>
            <div class="context-actions">
              <button class="context-action primary" type="button" data-context="compact-confirm" onClick={actions.confirm}>
                Compact
              </button>
              <button class="context-action" type="button" data-context="cancel" onClick={actions.cancel}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div class="context-actions foot">
            <button class="context-action" type="button" data-context="compact" onClick={actions.compact}>
              Compact…
            </button>
          </div>
        )}
      </div>
    </>
  );
}
