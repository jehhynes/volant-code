// The selection slice: opening a work item. One operation holds the page's latest choice,
// the select request that asks the server for it, and how the choice shows until the server shows it. Only this module writes the slice.
import type { Store } from './store.js';
import type { PageKey } from '../connection/environment.js';

/**
 * A work item and the session of it to show: an earlier one, read-only, or null for its current one; in the environment at `environment`, or
 * the page's own while null or left out.
 */
export interface Target {
  readonly workItemId: number;
  readonly sessionId: string | null;
  readonly environment?: string | null;
}

/** A work item opening under its own head and a placeholder, until its `hello`, or why it could not be opened (opening.tsx). */
export interface Placeholder {
  readonly workItemId: number;
  readonly error: string | null;
}

/**
 * How the latest choice shows until the server shows it: as what the page shows; under the shown head (a conversation of its group, the
 * shown one again or one of its sessions), until a scope comes while no select is outstanding, or a refusal; or opening under its own head
 * and a placeholder until its `hello`, or with why it could not be opened.
 */
type Shows = { readonly as: 'shown' } | { readonly as: 'under-head' } | { readonly as: 'opening'; readonly error: string | null };

/** The page's latest choice: what it asks the server to show, and how that shows meanwhile. */
interface Chosen {
  readonly target: Target;
  readonly shows: Shows;
}

interface Selection {
  /** The latest choice's identity; each choice takes the next, and a later one wins over an earlier one still waiting. */
  readonly choice: number;
  /** The latest choice; null before any. */
  readonly chosen: Chosen | null;
  /** What the server last took for this page key; null while unknown. */
  readonly bound: Target | null;
  /** The select on its way, with the page key and the binding it went on; one at a time, whatever the choice does meanwhile. */
  readonly request: { readonly target: Target; readonly key: PageKey; readonly binding: number } | null;
  /** Raised by each new stream and each change of environment, so an answer to a select sent before counts for nothing. */
  readonly binding: number;
}

const SHOWN: Shows = { as: 'shown' };

/**
 * How a select's answer ended: taken; refused, the placeholder showing why; the server refused the work item shown, asked again on a new
 * stream, the placeholder showing why in its place; refused under the shown head, which stays; or for an earlier choice.
 */
export type Answered = 'taken' | 'failed' | 'lost' | 'refused' | 'late';

export interface SelectionDeps {
  /** The page key of the stream; null before its `hello`. */
  key(): PageKey | null;
  /** What the server shows the page: its scope's work item and earlier session; null with none. */
  shown(): Target | null;
  /** Whether the work item shown is kept from an earlier stream's key while this stream is live, so no new stream selects it again. */
  kept(): boolean;
  /**
   * The saves of the question cards' drafts not answered yet, once each comment still waiting is sent; null with none. The server takes a draft
   * only from a page that shows its session, so the page moves on at once and its select waits.
   */
  saving(): Promise<unknown> | null;
  /** Sends `select` for the target, answering its status and the server's reason for a refusal. */
  send(target: Target): Promise<{ status: number; error: string }>;
  /** Runs after each answer for the current stream has changed the slice, before the next select is asked. */
  answered(target: Target, outcome: Answered, error: string): void;
}

/** The environment a target names, null for the page's own. */
const environmentOf = (target: Target | null): string | null => target?.environment ?? null;
const same = (a: Target | null, b: Target | null): boolean => a === b || (a !== null && b !== null && a.workItemId === b.workItemId && a.sessionId === b.sessionId && environmentOf(a) === environmentOf(b));

/** Adds the selection slice to the store and gives its operations and selectors. One select at a time; the latest target wins, whatever order answers and scopes come in. */
export function selection(store: Store, deps: SelectionDeps) {
  const slice = store.own<'selection', Selection>('selection', { choice: 0, chosen: null, bound: null, request: null, binding: 0 });
  const update = (change: Partial<Selection>): void => slice.set({ ...slice.get(), ...change });
  /** The latest choice's target; null before any. */
  const target = (): Target | null => slice.get().chosen?.target ?? null;
  /** What the server shows the page, as the page's choice shown with nothing pending; null with none. */
  const shownChoice = (shown: Target | null): Chosen | null => (shown === null ? null : { target: shown, shows: SHOWN });

  /**
   * The select on its way to each environment, by its address ('' for the page's own), even one the page left since: a server shows the last
   * select it takes, so a select to an environment waits for the one before to answer, and one left behind cannot overtake a newer one.
   */
  const flying = new Map<string, Promise<unknown>>();
  /**
   * Asks the server for the target, unless it took it already or a select is on its way; the answer asks again for a target chosen meanwhile.
   * After a wait it asks for the target of that moment, so a choice replaced meanwhile is never sent.
   */
  const ask = (): void => {
    const now = slice.get();
    const key = deps.key();
    const asked = target();

    if (asked === null || now.request !== null || key === null || same(now.bound, asked)) {
      return;
    }

    const at = environmentOf(asked) ?? '';
    // What the page shows, asked for again on a new stream, leaves nothing: its comments still being typed wait for their pause.
    const before = flying.get(at) ?? (same(deps.shown(), asked) ? null : deps.saving());

    if (before !== null) {
      void before.then(() => ask());
      return;
    }

    const binding = now.binding;
    const sent = deps.send(asked);

    flying.set(at, sent);
    void sent.then(
      () => flying.get(at) === sent && flying.delete(at),
      () => flying.get(at) === sent && flying.delete(at),
    );
    update({ request: { target: asked, key, binding } });
    void sent.then((answer) => {
      // An answer for a stream that has gone, or from an environment the page left since, even one it came back to, leaves the new select alone.
      if (key !== deps.key() || binding !== slice.get().binding) {
        return;
      }

      const current = slice.get().chosen;
      let outcome: Answered = 'late';

      if (answer.status === 200) {
        outcome = 'taken';
        update({ request: null, bound: asked });
      } else if (current !== null && same(current.target, asked) && (current.shows.as === 'opening' || deps.kept() || (current.shows.as === 'shown' && answer.status !== 0))) {
        // The refusal replaces the view, for the work item asked for, until Try again or Back to the list; it is not asked again meanwhile. The
        // work item shown, asked again on a new stream, is not the server's once refused; nor is a conversation kept from an earlier stream's
        // key once no answer came while the new stream stays live, since no later stream selects it again. With the stream closed, the next does.
        outcome = current.shows.as === 'opening' ? 'failed' : 'lost';
        update({ request: null, bound: asked, chosen: { target: current.target, shows: { as: 'opening', error: answer.error } } });
      } else if (current !== null && same(current.target, asked)) {
        // Another conversation or session of the shown work item's dropdown: the shown one stays.
        const shown = deps.shown();

        outcome = 'refused';
        update({ request: null, chosen: shownChoice(shown), bound: shown });
      } else {
        update({ request: null });
      }

      deps.answered(asked, outcome, answer.error);
      ask();
    });
  };

  return {
    // ---- Selectors ----
    /** The latest choice's identity. */
    choice: (): number => slice.get().choice,
    /** Whether `choice` is still the latest. */
    latest: (choice: number): boolean => slice.get().choice === choice,
    /** The work item the page asks to show; null before any choice. */
    wanted: (): number | null => target()?.workItemId ?? null,
    /** The work item and session the page asks to show, the session null for its current one; null before any choice. */
    target: (): { workItemId: number; sessionId: string | null } | null => {
      const asked = target();

      return asked === null ? null : { workItemId: asked.workItemId, sessionId: asked.sessionId };
    },
    /** The address of the environment whose work item the page asks to show: the shown environment; null for the page's own. */
    wantedEnvironment: (): string | null => environmentOf(target()),
    /** The work item opening under its own head, with why it could not be opened; null with none. */
    placeholder: (): Placeholder | null => {
      const chosen = slice.get().chosen;

      return chosen?.shows.as === 'opening' ? { workItemId: chosen.target.workItemId, error: chosen.shows.error } : null;
    },
    /** The work item the list draws selected while its choice is pending: the one opening, or the latest choice under the shown head. */
    pending: (): number | null => {
      const chosen = slice.get().chosen;

      return chosen === null || chosen.shows.as === 'shown' ? null : chosen.target.workItemId;
    },
    subscribe: slice.subscribe,

    // ---- Operations ----
    /** Chooses a work item and session; with `placeholder` it opens under its own head (opening.tsx), else under the shown head. */
    choose: (target: Target, placeholder: boolean): void => {
      const now = slice.get();

      // Another environment's work item: nothing the page asked of the one it leaves counts for it.
      if (environmentOf(target) !== environmentOf(now.chosen?.target ?? null)) {
        update({ choice: now.choice + 1, chosen: { target, shows: { as: 'opening', error: null } }, bound: null, request: null, binding: now.binding + 1 });
        return;
      }

      update({
        choice: now.choice + 1,
        chosen: { target, shows: placeholder ? { as: 'opening', error: null } : { as: 'under-head' } },
        // Asked again after its open failed.
        bound: now.bound?.workItemId === target.workItemId && !same(deps.shown(), target) ? null : now.bound,
      });
    },
    /** Chooses a session of the shown work item, under the shown head. */
    chooseSession: (target: Target): void => update({ choice: slice.get().choice + 1, chosen: { target, shows: { as: 'under-head' } } }),
    /**
     * Settles the choice: nothing is asked while the page shows what the server last took, or what it shows with nothing taken since; an answer
     * whose scope has not come yet is corrected by asking again. A conversation kept from an earlier stream is asked for, as this one shows none yet.
     */
    settle: (): void => {
      const now = slice.get();
      const asked = target();

      if (asked !== null && !deps.kept() && same(deps.shown(), asked) && now.request === null && (now.bound === null || same(now.bound, asked))) {
        // A choice of what the server shows needs no scope to show, so a later refusal of it reads as the shown one's.
        update({ bound: asked, ...(now.chosen?.shows.as === 'under-head' ? { chosen: { target: asked, shows: SHOWN } } : {}) });
      } else {
        ask();
      }
    },
    ask,
    /** The route's work item at the start, in its environment (null for the page's own), opening under its own head once the stream opens. */
    start: (workItemId: number, environment: string | null = null): void => update({ chosen: { target: { workItemId, sessionId: null, environment }, shows: { as: 'opening', error: null } } }),
    /** Try again: the failed open is asked once more; false with none failed. */
    retry: (): boolean => {
      const chosen = slice.get().chosen;

      if (chosen === null || chosen.shows.as !== 'opening' || chosen.shows.error === null) {
        return false;
      }

      update({ chosen: { target: chosen.target, shows: { as: 'opening', error: null } }, bound: null });
      ask();
      return true;
    },
    /** Back from an open that failed: the work item the server still shows is the page's again; answers it, null with none. */
    leave: (): number | null => {
      const shown = deps.shown();

      update({ chosen: shownChoice(shown), bound: shown });
      return shown?.workItemId ?? null;
    },
    /** The server shows the work item's new current session, so the page asks for no earlier one again. */
    followCurrent: (): void => {
      const now = slice.get();

      update({ chosen: now.chosen && { ...now.chosen, target: { ...now.chosen.target, sessionId: null } }, bound: now.bound && { ...now.bound, sessionId: null } });
    },
    /** A new scope came: a pending choice ends with one that comes while no select is outstanding, its own or one the server showed itself. */
    scoped: (): void => {
      const now = slice.get();

      if (now.chosen?.shows.as === 'under-head' && now.request === null && same(now.bound, now.chosen.target)) {
        update({ chosen: { target: now.chosen.target, shows: SHOWN } });
      }
    },
    /** A `hello` came: the work item being opened has come once it shows it. */
    hello: (workItemId: number | null): void => {
      const chosen = slice.get().chosen;

      if (chosen?.shows.as === 'opening' && chosen.shows.error === null && workItemId === chosen.target.workItemId) {
        update({ chosen: { target: chosen.target, shows: SHOWN } });
      }
    },
    /** The page leaves the work item shown for none, as when its project is no longer shown. */
    clear: (): void => update({ chosen: null, bound: null, request: null, binding: slice.get().binding + 1 }),
    /** The environment at `address` is no longer reached: a choice of its work item ends, the page showing none. */
    forget: (address: string): void => {
      const now = slice.get();

      if (environmentOf(now.chosen?.target ?? null) === address) {
        update({ chosen: null, bound: null, request: null, binding: now.binding + 1 });
      }
    },
    /** A new stream has a new key, unbound: nothing it took and no select on it yet; an open that failed is asked again on it, so its `hello` opens it. */
    rebind: (): void => {
      const { chosen, binding } = slice.get();
      const retried = chosen?.shows.as === 'opening' && chosen.shows.error !== null ? { chosen: { target: chosen.target, shows: { as: 'opening' as const, error: null } } } : {};

      update({ bound: null, request: null, binding: binding + 1, ...retried });
    },
  };
}

export type SelectionSlice = ReturnType<typeof selection>;
