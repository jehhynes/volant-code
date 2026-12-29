// The conversation's pane: the timeline in the conversation's pane host, which scrolls it. It
// follows the conversation's end until the operator scrolls away or opens or closes a fold that leaves it short of its end, comes back where the operator left it when another tab or a pool ticket took
// its place, and, the first time a conversation shows in the page's life, as after a reload, where it was by the item first in view.
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useMemo } from 'preact/hooks';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import { usePanePlace } from '../shell/panes.js';
import { anchorFor, firstInView, keptOffset } from './scrollAnchor.js';
import { parseScrolls, SCROLL_KEY, withScroll } from '../shell/route.js';
import type { CardLinks } from './cardLinks.js';
import type { ReplyFades } from './replyFades.js';
import type { SessionSlice } from './sessionSlice.js';
import { soon } from '../shell/soon.js';

/**
 * What the conversation's pane reads: the session shown, whether the conversation's tab is chosen and whether a pool ticket covers it; and what
 * acts on its timeline once drawn: the card links and the reply fades.
 */
export interface ConversationPaneOwners {
  /** What the places' keys start with: the shown environment's ID, so equal IDs of two environments keep their own places. */
  readonly scope?: () => string;
  session: Pick<SessionSlice, 'scope' | 'session'>;
  tabs: { homeChosen(): boolean };
  pool: { shown(): string | null };
  /** The work item opened last, whose subscribers run as another opens (tabs.ts `opened`). */
  opened: { subscribe(listener: (item: number | null, left: number | null) => void): () => void };
  cards: Pick<CardLinks, 'drawn' | 'showWanted'>;
  fades: ReplyFades;
}

/** What the conversation's pane draws, and the reply folds the operator opens or closes there (timelineView.ts `onFold`). */
export interface PaneTimeline {
  tree(): ComponentChild;
  onFold(listener: () => void): () => void;
}

/** How long a send holds the conversation at its end against scrolls the operator did not make. */
const SEND_HOLD_MS = 1500;
/** The operator's own input in the pane, which ends a send's hold and a fold's. */
const HOLD_ENDS = ['touchstart', 'wheel', 'pointerdown', 'keydown'] as const;
/** How long a fold the operator opened or closed holds the conversation where it is, against following its end, for the draws and fits it causes. */
const FOLD_HOLD_MS = 1000;
/** A control in a fold's summary, whose click does its own thing and leaves the fold as it is. */
const SUMMARY_CONTROL = 'a, button, input, select, textarea, label'; // not UI text: a selector

/**
 * Whether a click opens or closes a native fold: on a details element's own summary, not on a control in it nor canceled, as the sender's
 * button in a session message's line is; or on a details element with no summary, whose summary the browser draws.
 */
export function foldClick(event: Event): boolean {
  const target = event.target;

  if (event.defaultPrevented || !(target instanceof Element)) {
    return false;
  }

  if (target instanceof HTMLDetailsElement) {
    return target.querySelector(':scope > summary') === null;
  }

  const summary = target.closest('summary');
  const control = target.closest(SUMMARY_CONTROL);

  return summary !== null && summary.parentElement instanceof HTMLDetailsElement && summary.parentElement.querySelector(':scope > summary') === summary && (control === null || !summary.contains(control));
}

/** The conversation's pane and the commands that scroll it. */
export interface ConversationPane {
  /** The conversation's pane for a work item: the timeline. */
  Pane(props: { workItemId: number | null }): VNode;
  /** While the conversation follows its end, it goes to its end, as when a live line changes the composer's height. */
  followEnd(): void;
  /** A send brings the conversation to its end, wherever the operator had scrolled, and keeps it there for the sent message, the turn row and the reply. */
  toEnd(): void;
}

/**
 * The conversation's pane in `panel`, the conversation's pane host, drawing `timeline`; its place for a reload is kept in this tab's `storage` by
 * `<work item> conversation <session>` (route.ts). Its listeners end with `signal`.
 */
export function conversationPane(panel: HTMLElement, storage: DeviceStorage, signal: AbortSignal, owners: ConversationPaneOwners, timeline: PaneTimeline): ConversationPane {
  const { session, tabs, pool } = owners;
  /** Whether the conversation follows its end, set by the operator's own scrolling, and where the page itself last scrolled it. */
  let pinned = true;
  let ownTop = 0;
  /**
   * Until when a send holds the conversation at its end against scrolls the operator did not make, as iOS makes when the keyboard, the
   * composer's height or a momentum scroll moves the pane as the sent message draws; the operator's own touch, wheel, pointer or key ends it.
   */
  let holdUntil = 0;
  /**
   * Until when a fold the operator opened or closed holds the conversation where it is: following the end would move what they clicked by
   * all the fold grew. Meanwhile the conversation follows its end only if it is still there, within 1 px. Their own input, a send, another
   * conversation, or the fold's change leaving the conversation at its end (`foldHeight` the timeline's height before) ends it.
   */
  let foldUntil = 0;
  let foldHeight = 0;
  /** Whether a conversation shows in the pane host now, put there and not yet ended. */
  let showing = false;
  /** Where the conversation was when another tab or a pool ticket took its place. */
  let left: { conversation: string; pinned: boolean; top: number } | null = null;
  /** The conversations that took their kept place in this page's life; later the page's own memory of them (`left`) serves. */
  const placed = new Set<string>();
  /** A conversation's place's key: by work item and session, so an earlier session shown keeps its own place and lends it to no other; none without a work item. */
  const placeKey = (w: number | null, sessionId: string): string | null => (w === null ? null : `${owners.scope?.() ?? ''}${w} conversation ${sessionId}`); // not UI text: the key a scroll place is kept by

  // The work item left takes its kept places when it is opened again.
  signal.addEventListener(
    'abort',
    owners.opened.subscribe((_item, before) => {
      for (const key of placed) {
        // A key starts with its environment's ID and a slash (`scrollScope`), then the work item.
        if (before !== null && key.replace(/^[^ ]*\//, '').startsWith(`${before} `)) placed.delete(key);
      }
    }),
  );

  const atEnd = (): boolean => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 24;
  const folding = (): boolean => Date.now() < foldUntil;
  /** The timeline's height as drawn, which a fold changes even while the conversation fits the pane and its scroll height does not. */
  const drawnHeight = (): number => panel.querySelector('.timeline')?.getBoundingClientRect().height ?? panel.scrollHeight;
  const followEnd = (): void => {
    if (folding()) {
      pinned = panel.scrollTop >= panel.scrollHeight - panel.clientHeight - 1;
      ownTop = panel.scrollTop;
      // A fold that changed the conversation and left it at its end, as one closed there does, holds nothing more, so what comes next is followed.
      if (pinned && drawnHeight() !== foldHeight) foldUntil = 0;
    } else if (showing && pinned && panel.scrollTop < panel.scrollHeight - panel.clientHeight - 1) {
      panel.scrollTop = panel.scrollHeight;
      ownTop = panel.scrollTop;
    }
  };

  /** Keeps where a conversation is for a reload: the first item in view and how far below the pane's top it starts. */
  const keep = (key: string | null): void => {
    if (key === null || !placed.has(key)) {
      return;
    }

    const top = panel.getBoundingClientRect().top;
    const first = firstInView(panel, top);

    // Not kept without session storage.
    storage.writeJson(SCROLL_KEY, withScroll(parseScrolls(storage.read(SCROLL_KEY)), key, { id: first?.dataset['id'] ?? null, offset: first === undefined ? 0 : first.getBoundingClientRect().top - top, pinned, top: panel.scrollTop }));
  };

  /** Brings a conversation put in the pane host to where it was left in this page, else to its kept place, else to its end. */
  const place = (w: number | null, sessionId: string): void => {
    const conversation = `${owners.scope?.() ?? ''}${w ?? ''} ${sessionId}`;
    const kept = left !== null && left.conversation === conversation ? left : null;
    const key = placeKey(w, sessionId);
    const stored = key === null || placed.has(key) ? undefined : parseScrolls(storage.read(SCROLL_KEY))[key];

    left = null;
    showing = true;
    foldUntil = 0;

    if (key !== null) {
      placed.add(key);
    }

    pinned = kept?.pinned ?? true;
    panel.scrollTop = kept !== null && !kept.pinned ? kept.top : panel.scrollHeight;

    const anchor = stored?.id == null ? null : anchorFor(panel, stored.id);

    if (stored !== undefined && kept === null && !stored.pinned && anchor !== null) {
      pinned = false;
      const box = anchor.getBoundingClientRect();

      panel.scrollTop += box.top - panel.getBoundingClientRect().top - keptOffset(stored.offset, box);
    }

    ownTop = panel.scrollTop;
  };

  /** The timeline of one session of a work item, placed anew for another session. */
  const Conversation = ({ workItemId, sessionId }: { workItemId: number | null; sessionId: string }): VNode => {
    const where = usePanePlace();
    // The pane host shrinks when the composer or a banner grows, and the timeline and the cards under it grow when a fold opens or a picture loads.
    const resized = useMemo(() => (typeof ResizeObserver === 'function' ? new ResizeObserver(() => followEnd()) : null), []);

    useLayoutEffect(() => {
      const key = placeKey(workItemId, sessionId);
      const { host } = where;
      const onScroll = (): void => {
        if (!showing) return;

        if (folding()) {
          followEnd();
        } else if (atEnd()) {
          pinned = true;
        } else if (Date.now() < holdUntil) {
          pinned = true;
          followEnd();
        } else if (Math.abs(panel.scrollTop - ownTop) > 1) {
          pinned = false;
        }
      };
      const hide = (): void => keep(key);
      const hidden = (): void => {
        if (document.visibilityState === 'hidden') keep(key);
      };
      // Once, as the pane is in its host with the timeline drawn.
      const stop = where.placed(() => showing || place(workItemId, sessionId));

      if (where.box.parentElement === host) {
        place(workItemId, sessionId);
      }

      const operator = (): void => {
        holdUntil = 0;
        foldUntil = 0;
      };
      const fold = (): void => {
        foldUntil = Date.now() + FOLD_HOLD_MS;
        foldHeight = drawnHeight();
      };
      // After the element's own handlers, so a canceled click starts no hold; before the browser opens or closes the fold.
      const nativeFold = (event: MouseEvent): void => {
        if (foldClick(event)) fold();
      };
      const stopFolds = timeline.onFold(fold);

      resized?.observe(host);
      host.addEventListener('scroll', onScroll);
      host.addEventListener('click', nativeFold);
      for (const type of HOLD_ENDS) host.addEventListener(type, operator, { passive: true });
      window.addEventListener('pagehide', hide);
      document.addEventListener('visibilitychange', hidden);

      return () => {
        // Another tab or a pool ticket took the conversation's place in the same work item: it comes back there.
        if (showing && session.scope()?.workItemId === workItemId && (!tabs.homeChosen() || pool.shown() !== null)) {
          left = { conversation: `${owners.scope?.() ?? ''}${workItemId ?? ''} ${sessionId}`, pinned, top: panel.scrollTop };
        }

        if (showing) keep(key);
        showing = false;
        stop();
        resized?.disconnect();
        host.removeEventListener('scroll', onScroll);
        host.removeEventListener('click', nativeFold);
        stopFolds();
        for (const type of HOLD_ENDS) host.removeEventListener(type, operator);
        window.removeEventListener('pagehide', hide);
        document.removeEventListener('visibilitychange', hidden);
        // Once its replies are out of the page, the fades no longer observe them.
        soon(owners.fades.watch);
      };
    }, []);

    // After each draw the conversation follows its end, the timeline and the cards under it drawn now observed as they grow; then what a card link showed comes into
    // view, the card wanted shows once drawn, and the reply fades fit the replies drawn.
    useLayoutEffect(() => {
      for (const one of where.box.querySelectorAll('.timeline, .request')) resized?.observe(one);
      followEnd();
      owners.cards.drawn();
      owners.cards.showWanted();
      owners.fades.watch();
    });

    return <>{timeline.tree()}</>;
  };

  return {
    Pane: ({ workItemId }) => {
      const sessionId = session.session()?.id ?? '';

      return <Conversation key={sessionId} workItemId={workItemId} sessionId={sessionId} />;
    },
    followEnd,
    toEnd: () => {
      pinned = true;
      foldUntil = 0;
      holdUntil = Date.now() + SEND_HOLD_MS;
      followEnd();
    },
  };
}
