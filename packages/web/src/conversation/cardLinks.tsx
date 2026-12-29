// Going to a question card: the chip over the composer while open questions are out of view, held in the questions chip slice, which
// only this module writes, and reaching the card a link or a row's waiting questions go to, reading earlier pages of the conversation while the
// page does not hold its reply, and to the message that answered one.
import { t } from '../language/pageTexts.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { useLayoutEffect } from 'preact/hooks';
import { useAfterDraw } from '../shell/frame.js';
import { showsSession } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { EarlierItems } from './earlierItems.js';
import type { SessionSlice } from './sessionSlice.js';

/** How long a press on a row's waiting questions waits for its work item's card to be drawn before it leaves the conversation where it opened. */
const CARD_WAIT_MS = 5_000;
/** At most this many earlier pages of the conversation are read to reach that card. */
const CARD_PAGES_MAX = 20;

/** The chip over the composer while the newest card that can be answered is not in view: how many questions wait; a click goes to the oldest. */
export function QuestionsChip({ count, hidden, go }: { count: number; hidden: boolean; go(): void }) {
  return (
    <button class="question-waiting" type="button" data-tip={t('conversation.questions.go.tip')} hidden={hidden} onClick={go}>
      {count === 0 ? null : (
        <>
          <span class="codicon codicon-question" aria-hidden="true"></span>
          {t('conversation.questions.waiting.label', { count })}
        </>
      )}
    </button>
  );
}

/** The chip over the composer: how many questions wait, the card it goes to, and whether it hides. */
interface Chip {
  readonly count: number;
  readonly key: string | null;
  readonly hidden: boolean;
}

/**
 * A card wanted in a work item's session, null for its current one, until it shows or `until` passes, which is set once that conversation has
 * come; `pages` read to reach it, `reading` while one is read.
 */
interface Wanted {
  workItemId: number;
  sessionId: string | null;
  until: number | null;
  pages: number;
  reading: boolean;
  card?: string;
}

const cardNamed = (key: string, selector = '.question-card'): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((card) => card.dataset['cardKey'] === key) ?? null;

/** A card, or the reply that asked its questions where it is not drawn. */
const cardPlace = (key: string): HTMLElement | null => cardNamed(key) ?? [...document.querySelectorAll<HTMLElement>('.timeline li.reply')].find((reply) => `reply:${reply.dataset['id']}` === key) ?? null;

/** Whether enough of an element shows in its scrolling area to be seen: all of it, or 40 px of a taller one. */
function inView(element: HTMLElement, area: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  const shown = area.getBoundingClientRect();

  return box.height > 0 && Math.min(box.bottom, shown.bottom) - Math.max(box.top, shown.top) >= Math.min(box.height, 40);
}

/** How long a card or a message an answer links to stays highlighted. */
const FLASH_MS = 1_600;

/** Highlights a card or a message an answer links to for a moment. */
function flash(element: HTMLElement): void {
  element.classList.remove('linked');
  void element.offsetWidth;
  element.classList.add('linked');
  setTimeout(() => element.classList.remove('linked'), FLASH_MS);
}

/**
 * The conversation's links to its question cards and to the messages that answered them, in the conversation's scrolling pane: they read
 * the session shown (session slice) and whether the page is connected, show the conversation's tab through the tab choice, and read earlier items.
 */
export function cardLinks(store: Store, panel: HTMLElement, session: Pick<SessionSlice, 'get'>, connection: Pick<ConnectionSlice, 'connected'>, tabs: Pick<TabCommands, 'homeChosen' | 'showHome'>, earlier: Pick<EarlierItems, 'read'>) {
  const chip = store.own<'questionsChip', Chip>('questionsChip', { count: 0, key: null, hidden: true });
  let wanted: Wanted | null = null;

  /** What a link showed on the conversation's tab, which the page's next draw brings into view (`drawn`). */
  let showing: { find(): HTMLElement | null; focus(): HTMLElement | null } | null = null;
  /** Brings what `find` finds into view, flashed, and focuses what `focus` finds. */
  const bring = (find: () => HTMLElement | null, focus: () => HTMLElement | null): void => {
    const target = find();

    if (target !== null) {
      target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      flash(target);
    }

    focus()?.focus({ preventScroll: true });
  };
  /** Shows what `find` finds, on the conversation's tab once drawn when no tab shown holds it, scrolled into view and flashed. */
  const show = (find: () => HTMLElement | null, focus: () => HTMLElement | null = () => null): void => {
    if (find() !== null) {
      bring(find, focus);
      return;
    }

    tabs.showHome();
    showing = { find, focus };
  };
  /** Shows a card a link or the chip found, giving it the focus; a card whose questions are all answered is not drawn, so its reply shows. */
  const reach = (key: string): void => show(() => cardPlace(key), () => cardNamed(key, '.question-card.qc'));
  /**
   * Shows the card wanted: the oldest open card of the work item whose row's waiting questions were pressed, once its session's questions
   * have come, or with none the first prompt of a session waiting beside it, or the card a link goes to, reading earlier pages while the page does not hold its reply.
   */
  const showWanted = (): void => {
    const state = session.get();

    // Its conversation has not come yet, its scope alone included, or an earlier page is being read, which refreshes the deadline when it comes.
    if (wanted === null || wanted.reading || !showsSession(state.scope, wanted) || state.session?.id !== state.scope?.sessionId) {
      return;
    }

    wanted.until ??= Date.now() + CARD_WAIT_MS;

    if (Date.now() > wanted.until) {
      wanted = null;
      return;
    }

    const key = wanted.card ?? (state.session !== null && state.questions?.sessionId === state.session.id ? state.questions.oldest : undefined);

    // Its questions have not come yet.
    if (key === undefined) {
      return;
    }

    if (key === null) {
      wanted = null;

      // No question of its own waits: the row's press was for a child's prompt, which this conversation has.
      if ((state.session?.waitingSessions?.length ?? 0) > 0) show(() => document.querySelector<HTMLElement>('.waiting-session'));
      return;
    }

    if (cardPlace(key) !== null) {
      wanted = null;
      reach(key);
      return;
    }

    // The conversation is shown first, then read back a page at a time while the card is older than the items the page holds.
    if (!tabs.homeChosen()) {
      tabs.showHome();
      return;
    }

    // Its reply is held but not drawn yet: the page's next draw, which runs this again, shows it.
    if (state.items.some((item) => `${item.type}:${item.id}` === key)) {
      return;
    }

    const wanting = wanted;

    if (!state.more || wanting.pages >= CARD_PAGES_MAX) {
      wanted = null;
      return;
    }

    wanting.reading = true;
    wanting.pages++;
    void earlier.read().then(
      (read) => read,
      () => false,
    ).then((read) => {
      wanting.reading = false;

      if (wanted !== wanting) {
        return;
      }

      if (!read) {
        wanted = null;
        showToast(t('conversation.questions.replyNotFound.error'));
        return;
      }

      wanting.until = Date.now() + CARD_WAIT_MS;
      showWanted();
    });
  };
  /** Shows a card a link goes to; one whose reply is older than the items the page holds is read back to, as a row's waiting questions are. */
  const goto = (key: string): void => {
    const state = session.get();
    const scope = state.scope;

    if (scope?.workItemId != null && state.more && cardPlace(key) === null) {
      wanted = { workItemId: scope.workItemId, sessionId: scope.earlier === true ? scope.sessionId : null, card: key, until: null, pages: 0, reading: false };
      showWanted();
      return;
    }

    reach(key);
  };

  /** Whether the conversation has open questions the page can answer: while the composer could not send, it can answer none, so they have no chip. */
  const open = (): boolean => {
    const { questions, session: shown } = session.get();

    return questions !== null && questions.oldest !== null && questions.open > 0 && connection.connected() && shown?.conversation === 'full';
  };
  /**
   * Shows the chip while the newest card that can be answered is not in view, as when the asides after it pushed it up or another tab is
   * shown; it changes only when one of its parts does.
   */
  const showWaiting = (): void => {
    const state = session.get();
    // Every open question of the conversation counts, from the server, which reads back past the items the page holds; the chip goes to the oldest.
    const count = state.questions?.open ?? 0;
    const key = state.questions?.oldest ?? null;
    const shown = open();
    const card = shown && key !== null ? cardNamed(key) : null;
    const before = chip.get();
    const next = shown ? { count, key, hidden: card !== null && inView(card, panel) } : { ...before, hidden: true };

    if (next.count !== before.count || next.key !== before.key || next.hidden !== before.hidden) {
      chip.set(next);
    }
  };

  return {
    goto,
    open,
    /** Shows the message that answered a card's question. */
    gotoMessage: (id: string): void => show(() => [...document.querySelectorAll<HTMLElement>('.timeline li.message')].find((one) => one.dataset['id'] === id) ?? null),
    /** The chip's parts, as the composer draws it. */
    chip: () => {
      const { count, hidden, key } = chip.get();

      return { count, hidden, go: () => key !== null && goto(key) };
    },
    /** Runs `listener` after each change of the chip. */
    subscribe: (listener: () => void): (() => void) => chip.subscribe(() => listener()),
    /**
     * In the page's tree, while it shows a work item: shows or hides the chip once each draw is done and on each scroll of the conversation's
     * pane or resize of the window, as the newest card's place may have changed (`useAfterDraw`). The chip is kept only while this is in the tree,
     * and hides once a view that shows no work item, as New session, replaces the work item's.
     */
    Waiting: (): null => {
      useAfterDraw(showWaiting);
      useLayoutEffect(() => {
        panel.addEventListener('scroll', showWaiting);
        window.addEventListener('resize', showWaiting);

        return () => {
          panel.removeEventListener('scroll', showWaiting);
          window.removeEventListener('resize', showWaiting);
          if (!chip.get().hidden) chip.set({ ...chip.get(), hidden: true });
        };
      }, []);
      return null;
    },
    showWanted,
    /**
     * In the page's tree, while it shows a work item: tries the card wanted again once each draw is done (`useAfterDraw`), whichever tab shows, so a card whose
     * questions come while another tab is chosen still shows the conversation's tab; the conversation then shows the card once it draws it.
     */
    Wanted: (): null => {
      useAfterDraw(showWanted);
      return null;
    },
    /** The page drew: what a link showed on the conversation's tab comes into view. */
    drawn: (): void => {
      const shown = showing;

      showing = null;

      if (shown !== null) bring(shown.find, shown.focus);
    },
    /**
     * A row's waiting questions were pressed and its work item chosen, in the session they wait in, null for its current one: its oldest open card
     * shows within a few seconds of that conversation coming, from the page's next draw (`Wanted`).
     */
    forRow: (workItemId: number, sessionId: string | null): void => {
      wanted = { workItemId, sessionId, until: null, pages: 0, reading: false };
    },
    /** A new selection drops the card wanted. */
    drop: (): void => {
      wanted = null;
    },
  };
}

export type CardLinks = ReturnType<typeof cardLinks>;
