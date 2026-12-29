import { t } from '@volant/shared/language/serverTexts';
import { shownTitle } from '@volant/domain/model';
import type { PageStateQueries } from '../db/pageState.js';
import type { Snapshot } from './snapshot.js';
import type { HeldSession } from '@volant/shared/routes/controlRoutes';
import type { InfoNotice, NoticeAction, PageNotice } from '@volant/shared/routes/listHeaderRoutes';
import { isClientTerminal } from '../sessions/held.js';
import { errorNotices, setupNotices } from './rows.js';

/**
 * The list header's notices: one list the server sends every page, each notice by a stable ID, with the
 * dismissals kept here, so a × applies on every device and outlives a reload; and one-time notices, which go to the pages open as a toast.
 */

/**
 * A notice as the read model builds it: `action` asks the operator to act, `transient` is a state that ends by itself. `dismiss` says
 * whether × dismisses it, and where the dismissal is kept: `kept` in the store, for a notice whose cause outlives a server restart, `memory` for one
 * that ends with the server, null for an error, which clears only when fixed.
 */
export interface Notice {
  id: string;
  class: 'action' | 'transient';
  text: string;
  title?: string;
  dismiss: 'kept' | 'memory' | null;
  action?: NoticeAction;
}

/** How long after it a one-time notice still goes to a page that opens. */
export const INFO_SHOWN_MS = 120_000;
/** How many kept dismissals the store holds, the newest; an older one's notice shows again if it comes back. */
export const DISMISSALS_KEPT = 50;
/** The `pagePrefs` entry that keeps the dismissals that outlive a server restart. */
export const DISMISSED_PREF = 'dismissedNotices';

export interface NoticesDeps {
  now(): number;
  /** The kept dismissals, newest last. */
  load(): string[];
  save(ids: string[]): void;
  /** The open pages' keys. */
  pages(): string[];
  /** The sign-in a page key's stream was opened with; null once it closed. */
  signIn(key: string): string | null;
  send(key: string, notice: InfoNotice): void;
}

export class Notices {
  readonly #deps: NoticesDeps;
  /** When each notice shown now first showed. */
  readonly #since = new Map<string, number>();
  readonly #dismissed = new Set<string>();
  #kept: string[];
  /** The one-time notices of the last `INFO_SHOWN_MS`, with the sign-ins each went to. */
  #recent: Array<{ notice: InfoNotice; to: Set<string> }> = [];
  readonly #announced = new Set<string>();

  constructor(deps: NoticesDeps) {
    this.#deps = deps;
    this.#kept = deps.load().filter((id) => typeof id === 'string');
  }

  /**
   * Notes the notices there now, so each keeps when it first showed and one that goes and comes back counts from its return; the server calls it on
   * each built view, whether or not a page is open.
   */
  observe(notices: readonly Notice[]): void {
    const now = this.#deps.now();
    const ids = new Set(notices.map((one) => one.id));

    for (const id of [...this.#since.keys()]) {
      if (!ids.has(id)) {
        this.#since.delete(id);
      }
    }

    for (const one of notices) {
      if (!this.#since.has(one.id)) {
        this.#since.set(one.id, now);
      }
    }
  }

  /** The page's notices: each not dismissed, with when it first showed, oldest first. */
  header(notices: readonly Notice[]): PageNotice[] {
    this.observe(notices);

    return notices
      .filter((one) => !this.#isDismissed(one.id))
      .map((one) => ({ id: one.id, class: one.class, text: one.text, ...(one.title === undefined ? {} : { title: one.title }), at: this.#since.get(one.id)!, dismissible: one.dismiss !== null, ...(one.action === undefined ? {} : { action: one.action }) }))
      .sort((a, b) => a.at - b.at);
  }

  /**
   * `page-notice-dismiss`: dismisses the notice `id` among `notices`, the ones shown now, or with null every dismissible one shown; returns why
   * not, or null.
   */
  dismiss(notices: readonly Notice[], id: string | null): string | null {
    const shown = notices.filter((one) => !this.#isDismissed(one.id));

    if (id === null) {
      const dismissible = shown.filter((one) => one.dismiss !== null);

      if (dismissible.length === 0) {
        return t('notice.none.error');
      }

      dismissible.forEach((one) => this.#dismiss(one));
      return null;
    }

    const notice = shown.find((one) => one.id === id);

    if (notice === undefined) {
      return t('notice.gone.error');
    }

    if (notice.dismiss === null) {
      return t('notice.staysUntilFixed.error');
    }

    this.#dismiss(notice);
    return null;
  }

  /** Sends each one-time notice not sent before to every open page, and keeps it for pages that open within `INFO_SHOWN_MS` of its time. */
  announce(info: readonly InfoNotice[]): void {
    this.#prune();

    for (const notice of info) {
      if (this.#announced.has(notice.id)) {
        continue;
      }

      this.#announced.add(notice.id);

      if (this.#deps.now() - notice.at >= INFO_SHOWN_MS) {
        continue;
      }

      const entry = { notice, to: new Set<string>() };

      this.#recent.push(entry);

      // Every page open now gets it, two tabs of one sign-in included; their sign-ins keep it from a later reload. A key with no sign-in has closed.
      for (const key of this.#deps.pages()) {
        const to = this.#deps.signIn(key);

        if (to !== null) {
          entry.to.add(to);
          this.#deps.send(key, notice);
        }
      }
    }
  }

  /** A page opened: it gets each recent one-time notice its sign-in has not had, so a reload never shows one again. */
  pageOpened(key: string): void {
    this.#prune();
    this.#recent.forEach((entry) => this.#deliver(entry, key));
  }

  #deliver(entry: { notice: InfoNotice; to: Set<string> }, key: string): void {
    const to = this.#deps.signIn(key);

    if (to !== null && !entry.to.has(to)) {
      entry.to.add(to);
      this.#deps.send(key, entry.notice);
    }
  }

  #prune(): void {
    const now = this.#deps.now();

    this.#recent = this.#recent.filter((entry) => now - entry.notice.at < INFO_SHOWN_MS);
  }

  #isDismissed(id: string): boolean {
    return this.#dismissed.has(id) || this.#kept.includes(id);
  }

  #dismiss(notice: Notice): void {
    if (notice.dismiss === 'kept') {
      this.#kept = [...this.#kept.filter((one) => one !== notice.id), notice.id].slice(-DISMISSALS_KEPT);
      this.#deps.save(this.#kept);
    } else {
      this.#dismissed.add(notice.id);
    }
  }
}

/** Where the kept dismissals live: a web page choice in the store's page state, as a JSON array; anything else there reads as none. */
export function keptDismissals(store: Pick<PageStateQueries, 'pagePref' | 'setPagePref'>): Pick<NoticesDeps, 'load' | 'save'> {
  return {
    load: () => {
      try {
        const kept = JSON.parse(store.pagePref(DISMISSED_PREF) ?? '[]') as unknown;

        return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : [];
      } catch {
        return [];
      }
    },
    save: (ids) => store.setPagePref(DISMISSED_PREF, JSON.stringify(ids)),
  };
}

/** A short, stable hash of `text`, for a notice ID that changes with what it counts (FNV-1a, 32 bits). */
export function noticeHash(text: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }

  return hash.toString(36);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The bell's notices and one-time notices the snapshot holds. */
export function noticesOf(snapshot: Snapshot, now: number): { notices: Notice[]; info: InfoNotice[] } {
  const holder = holderNotices(snapshot);

  return { notices: [...errorNotices(snapshot), ...setupNotices(snapshot), ...linkNotices(snapshot, now), ...orphanNotices(snapshot.held ?? []), ...holder.notices, ...updateNotices(snapshot), ...pluginNotices(snapshot)], info: holder.info };
}

/** The update to install, dismissed until the next version, since its ID names it; or the one installed, until the server restarts onto it. */
function updateNotices({ update }: Pick<Snapshot, 'update'>): Notice[] {
  if (update === undefined) return [];

  return update.installed
    ? [{ id: `update-installed:${update.version}`, class: 'transient', text: t('notice.updateInstalled.note', { version: update.version }), dismiss: 'memory' }]
    : [{ id: `update:${update.version}`, class: 'action', text: t('notice.updateAvailable.note', { version: update.version }), dismiss: 'kept', action: { kind: 'update', label: t('notice.update.label'), version: update.version } }];
}

/** Each plugin's notice under its name; a dismissal lasts until the text changes, since the ID names it. */
export function pluginNotices({ pluginNotices: shown = [] }: Pick<Snapshot, 'pluginNotices'>): Notice[] {
  return shown.map(({ id, name, text }) => ({ id: `plugin:${id}:${noticeHash(text)}`, class: 'action', text: `${name}: ${text}`, dismiss: 'memory' }));
}

/** How long a notice waits unanswered before the bell says so. */
export const NOTICE_LATE_MS = 10 * 60_000;

/**
 * The link's notices, one per environment that manages a project this one runs: not paired with it, so work started here is not reported to
 * it; or its oldest notice got no answer for `NOTICE_LATE_MS`, with how long and why.
 */
export function linkNotices(snapshot: Pick<Snapshot, 'link'>, now: number): Notice[] {
  return (snapshot.link ?? []).flatMap((one): Notice[] => {
    const machine = one.machine ?? t('notice.environmentId.label', { environment: one.manager });
    const title = t('notice.environment.tip', { environment: one.manager });

    if (!one.paired) {
      return [{ id: `link:unpaired:${one.manager}`, class: 'action', text: t('notice.notPaired.note', { environment: machine }), title, dismiss: null, action: { kind: 'settings', label: t('notice.pair.label'), page: `project:${one.project}` } }];
    }

    const minutes = one.waitingSince === null ? 0 : Math.floor((now - one.waitingSince) / 60_000);

    return one.waitingSince !== null && now - one.waitingSince >= NOTICE_LATE_MS
      ? [{ id: `link:waiting:${one.manager}`, class: 'transient', text: one.lastError === null ? t('notice.lateNotices.note', { count: one.waiting, minutes, environment: machine }) : t('notice.lateNoticesWhy.note', { count: one.waiting, minutes, environment: machine, why: one.lastError }), title, dismiss: 'memory' }]
      : [];
  });
}

/**
 * The holder's notices. The sessions a restart resumes are the live held ones whose session the
 * store holds active; one that is starting, running or waiting is in a turn, which the restart interrupts, so the confirmation names it. Out
 * of date is dismissed until the next install, since its ID names the installed build; a restart that went well is a one-time notice, and one
 * that failed stays until dismissed or the server restarts.
 */
export function holderNotices(snapshot: Pick<Snapshot, 'holder' | 'held' | 'workItems'>): { notices: Notice[]; info: InfoNotice[] } {
  const holder = snapshot.holder;
  const notices: Notice[] = [];
  const info: InfoNotice[] = [];

  if (holder === undefined) {
    return { notices, info };
  }

  const restart = holder.restart;

  if (restart?.state === 'running') {
    notices.push({ id: 'holder-restarting', class: 'transient', text: t('notice.restarting.status'), dismiss: null });
  } else if (holder.older) {
    // A client terminal, such as a Console terminal, ends without its session, which the restart neither stops nor resumes.
    const live = (snapshot.held ?? []).filter((one) => one.exitedAt === null && !isClientTerminal(one));
    const clients = (snapshot.held ?? []).filter((one) => one.exitedAt === null && isClientTerminal(one)).length;
    const sessionOf = (id: string) => snapshot.workItems.flatMap((item) => item.sessions.map((session) => ({ item, session }))).find((entry) => entry.session.id === id);
    const resumed = live.filter((one) => !one.orphan && (sessionOf(one.session)?.session.state ?? 'ended') !== 'ended');
    const busy = resumed.filter((one) => ['starting', 'running', 'waiting'].includes(sessionOf(one.session)!.session.state));
    const others = live.length - resumed.length;
    const name = (one: HeldSession) => {
      const { item } = sessionOf(one.session)!;
      const title = shownTitle(item, item.ticket);

      return one.key === null ? title : `${title} (${one.key})`;
    };
    const parts = [
      live.length === 0 && clients === 0 ? t('notice.holder.noneRunning.help') : '',
      resumed.length === 0 ? '' : t('notice.holder.resumes.help', { count: resumed.length }),
      busy.length === 0 ? '' : t('notice.holder.busy.help', { count: busy.length, sessions: busy.map(name).join(', ') }),
      others === 0 ? '' : t(resumed.length === 0 ? 'notice.holder.ends.help' : 'notice.holder.othersEnd.help', { count: others }),
      clients === 0 ? '' : t('notice.holder.consoles.help', { count: clients }),
    ];

    notices.push({
      id: `holder-older:${holder.installed ?? ''}`,
      class: 'action',
      text: t('notice.holder.older.note'),
      dismiss: 'kept',
      action: { kind: 'holder-restart', label: t('notice.holder.restart.label'), confirm: { question: t('notice.holder.restart.question'), detail: parts.filter((part) => part !== '').join(' '), action: t('notice.holder.restart.label') } },
    });
  }

  if (restart?.state === 'done') {
    const failed = restart.failed.length === 0 ? '' : ` ${t('notice.holder.notResumed.error', { count: restart.failed.length, why: restart.failed.map((one) => `${one.key ?? one.session}: ${one.error}`).join(' ') })}`;
    const text =
      restart.error !== null
        ? `${t('notice.holder.restartFailed.error', { why: restart.error })}${restart.resumed === 0 ? '' : ` ${t('notice.holder.resumedToo.note', { count: restart.resumed })}`}`
        : restart.resumed === 0
          ? t('notice.holder.restarted.note')
          : t('notice.holder.restartedResumed.note', { count: restart.resumed });

    if (restart.error === null && restart.failed.length === 0) {
      info.push({ id: `holder-restarted:${restart.at}`, text, at: restart.at, icon: 'debug-restart' });
    } else {
      notices.push({ id: `holder-result:${restart.at}`, class: 'action', text: `${text}${failed}`, dismiss: 'memory' });
    }
  }

  return { notices, info };
}

/** Held sessions without a work item, with Review; a dismissal lasts until the set of them changes, since the ID names it. */
function orphanNotices(held: HeldSession[]): Notice[] {
  const orphans = held.filter((one) => one.orphan).map((one) => one.session).sort();

  return orphans.length === 0
    ? []
    : [{ id: `orphans:${noticeHash(orphans.join(' '))}`, class: 'action', text: t('notice.orphans.note', { count: orphans.length }), dismiss: 'kept', action: { kind: 'held', label: t('notice.review.label') } }];
}
