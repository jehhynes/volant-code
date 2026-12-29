// The row card: a list row's work item whole, beside the list, in place of the row's tooltips. It shows for the row the mouse or pen rests on
// (tip.ts's timing) or the keyboard focuses, never on touch or a phone, and stays while the pointer heads for it, so its links can be clicked.
import type { VNode } from 'preact';
import { render } from 'preact';
import type { PlainKey } from '@volant/shared/language/texts';
import { stateText } from '@volant/shared/language/stateTexts';
import { MARK_ICONS, MARK_KEYS, SPINNING_MARKS } from '@volant/shared/list/marks';
import { modelName } from '@volant/shared/models';
import type { LinkState, PageHeader, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { t, timeAgo, timeAt } from '../language/pageTexts.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { effortLabel } from '../models/pickerRows.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { restDelay } from '../shell/tip.js';
import { linkColor, RETURNED_GLYPH } from './list.js';
import { SourceLogo } from './listHeader.js';
import type { ListRow } from './listState.js';
import { ProjectTile } from './projectsMenu.js';
import { WorkTile } from './workIcon.js';

/** The key of a link's state on its host, in words. */
const LINK_STATES: Record<LinkState, PlainKey> = { open: 'list.card.open.status', draft: 'list.card.draft.status', queued: 'list.card.queued.status', merged: 'list.card.merged.status', closed: 'list.card.closed.status', completed: 'list.card.completed.status', 'not-planned': 'list.card.notPlanned.status' };
/** A work item's error or warning tone as a line of the card shows it. */
const ISSUE_TONES = { error: 'error', attention: 'warning', muted: 'dim' } as const;
/** The most links the card lists, so it never needs scrolling; the rest are counted. */
const MOST_LINKS = 6;
/** How far right of the list the card sits, and how far inside the window it stays. */
const GAP = 10;
const MARGIN = 8;

/** What the card reads besides its row: the source logos, harnesses and repositories of the environment that supplied the row, and the time. */
export interface RowCardContext {
  icons: Readonly<Record<string, SourceIcon>>;
  harnesses: readonly HarnessDescriptor[];
  repos: PageHeader['repos'];
  now: number;
}

/**
 * A detail's text in full, each fact once. Its title, written for a tooltip, may repeat the text: the title's lines that hold the text's words
 * (the whole, then without each ` · ` part from the end, such as an age, then before a cut) take the text's place, keeping what follows those
 * words unless they say it already, and the title's other lines follow; a title that holds none follows whole.
 */
export function detailLines(detail: ListRow['details'][number]): [string, string | null] {
  const { text, title } = detail;
  const cut = text.indexOf('…');

  if (title === null) return [text, null];
  const parts = text.split(' · ');
  const leads = [...parts.map((_, index) => ({ lead: parts.slice(0, parts.length - index).join(' · '), after: index === 0 ? '' : ` · ${parts.slice(parts.length - index).join(' · ')}` })), ...(cut === -1 ? [] : [{ lead: text.slice(0, cut).trimEnd(), after: text.slice(cut + 1) }])];

  for (const { lead, after } of leads) {
    const at = lead === '' ? -1 : title.indexOf(lead);
    const start = title.lastIndexOf('\n', at) + 1;

    if (at !== -1) {
      const end = title.indexOf('\n', at + lead.length);
      const said = title.slice(start, end === -1 ? undefined : end);
      const rest = [title.slice(0, Math.max(0, start - 1)), end === -1 ? '' : title.slice(end + 1)].filter((one) => one !== '').join('\n');

      return [said.includes(after.replace(/^\s*·\s*/, '').trim()) ? said : `${said}${after}`, rest === '' ? null : rest];
    }
  }
  return [text, title];
}

/** An address without its scheme. */
const bare = (url: string): string => url.replace(/^https?:\/\//, '');

/**
 * The card of `row`: the whole title, the status with its time, details, error and how many questions wait, then the ticket, repository, branch,
 * playbook, session and priority, the links in words, the comments with their times and Rework, where it runs and why only there, and an unstarted prompt or a
 * pool ticket's playbooks. Each part shows only with a value, capped so the card never scrolls. `open` opens the ticket (`ticket`) or a link by its
 * index, `external` outside the page.
 */
export function RowCard({ row, context, open }: { row: ListRow; context: RowCardContext; open?: ((which: string, external: boolean) => void) | undefined }): VNode {
  const { icons, harnesses, repos, now } = context;
  /** A link in the card: a click opens it as the row's link does; it is no Tab stop, as the row's own link is (see rowCards). */
  const anchor = (which: string, url: string, classes: string, body: VNode | VNode[] | string, style?: Record<string, string>): VNode => (
    <a class={classes} href={url} tabIndex={-1} style={style} onClick={(event) => {
      event.preventDefault();
      open?.(which, event.ctrlKey || event.metaKey);
    }}>
      {body}
    </a>
  );
  const kind = row.mark?.kind;
  const word = kind === undefined ? null : t(MARK_KEYS[kind]);
  const tone = kind === 'failed' || row.mark?.tone === 'error' ? 'error' : (row.mark?.tone ?? null);
  const time = row.time;
  const when =
    time?.label === undefined || time.at === undefined ? null : time.until === undefined ? `${time.label} ${timeAt(time.at, now)} (${timeAgo(time.at, now)})` : t('list.card.span.label', { what: time.label, from: timeAt(time.at, now), until: timeAt(time.until, now) });
  // Line 3 with nothing but the mark names it in words, which the status says already; a detail that says the error or warning takes its tone.
  const issueTone = row.issue === undefined ? null : ISSUE_TONES[row.issue.tone];
  const says = (lines: readonly (string | null)[]): boolean => row.issue !== undefined && lines.some((line) => line?.includes(row.issue!.text));
  const details = row.details.flatMap((detail) => {
    const lines = detailLines(detail);

    return kind !== undefined && detail.text === stateText(MARK_KEYS[kind]) ? [] : [{ tone: detail.tone ?? (says(lines) ? issueTone : null), lines }];
  });
  const issue = row.issue !== undefined && !details.some((one) => says(one.lines)) ? row.issue : null;
  const waiting = row.workItemId !== null && (row.questions ?? 0) > 0 ? row.questions! : 0;
  const repoFolder = row.repo === undefined ? null : (repos.find((one) => one.name === row.repo!.title)?.folder ?? null);
  const harness = row.harness === undefined ? undefined : harnesses.find((one) => one.id === row.harness!.id);
  const session = row.harness === undefined ? null : [harness?.label ?? row.harness.id, row.model === undefined ? null : modelName(row.model), row.effort === undefined ? null : effortLabel(row.effort)].filter((one) => one !== null).join(' · ');
  const workedIn = row.workedIn === undefined ? null : (row.startIn?.places.find((one) => one.id === row.workedIn)?.name ?? row.startIn?.refused.find((one) => one.id === row.workedIn)?.name ?? null);
  const onlyHere = row.startIn?.only ?? row.onlyHere ?? null;
  const linksShown = row.links.slice(0, MOST_LINKS);
  const fact = (name: string, value: VNode | string | null): VNode | null =>
    value === null ? null : (
      <>
        <dt>{name}</dt>
        <dd>{value}</dd>
      </>
    );
  const logo = icons[row.sourceKind];
  const tile = row.tile?.icon == null && row.tile?.letter == null ? (logo === undefined ? null : <SourceLogo enabled={true} icon={logo} />) : <WorkTile icon={row.tile.icon} letter={row.tile.letter} color={row.tile.color} class="row-tile" />;
  const place = [
    fact(t('common.environment.label'), row.environmentName === undefined ? null : <><MachineIcon icon={row.environmentIcon ?? 'monitor'} /> {row.environmentName}</>),
    fact(t('common.project.label'), row.shownProject === undefined ? null : <><ProjectTile project={row.shownProject} size="row" /> {row.shownProject.name}</>),
    fact(t('list.card.workedIn.label'), workedIn),
    fact(t('list.card.onlyHere.label'), onlyHere),
    fact(t('list.card.mayRun.label'), row.playbooks === undefined ? null : row.playbooks.join(', ')),
  ].filter((one) => one !== null);

  const ticketLink = row.url === '' ? null : anchor('ticket', row.url, 'rc-url rc-muted', bare(row.url)); // not UI text: class names

  return (
    <>
      <div class="rc-head">
        {tile === null ? null : <span class="rc-logo">{tile}</span>}
        <div>
          <div class="rc-title">{row.title}</div>
          {row.sourceTitle === undefined ? null : <div class="rc-sub">{t('list.row.ticketTitle.label', { title: row.sourceTitle })}</div>}
        </div>
      </div>
      {word === null && when === null && details.length === 0 && issue === null && waiting === 0 ? null : (
        <div class={`rc-status${tone === null ? '' : ` ${tone}`}`}>
          {kind === undefined ? null : <span class={`codicon codicon-${row.mark!.icon ?? MARK_ICONS[kind]}${row.mark!.icon === undefined && SPINNING_MARKS.has(kind) ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>}
          <div class="rc-status-text">
            <div>
              {word === null ? null : <b>{word}</b>}
              {when === null ? null : <span class="rc-when">{word === null ? when : ` · ${when}`}</span>}
            </div>
            {details.map(({ tone: lineTone, lines: [text, more] }) => (
              <div class={`rc-line${lineTone === null ? '' : ` ${lineTone}`}`}>
                {text}
                {more === null ? null : <div class="rc-muted">{more}</div>}
              </div>
            ))}
            {issue === null ? null : <div class={`rc-line ${issueTone}`}>{issue.text}</div>}
            {waiting === 0 ? null : (
              <div class="rc-question">
                <span class="rc-ask needs-you" aria-hidden="true">?</span>
                <div>
                  <b>{t('list.card.questions.status', { count: waiting })}</b>
                  {row.questionSession === undefined || row.questionsInCurrent === true ? null : <span class="rc-muted"> {t('list.card.earlierSession.note')}</span>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <dl class="rc-facts">
        {fact(t('list.card.ticket.label'), <><span>{row.ticket}</span>{ticketLink}</>)}
        {fact(t('list.card.repository.label'), row.repo === undefined ? null : <>{row.repo.title}{repoFolder === null || repoFolder === row.repo.title ? null : <span class="rc-muted"> {repoFolder}</span>}</>)}
        {fact(t('list.card.branch.label'), row.branch === undefined ? null : <><span class="codicon codicon-git-branch" aria-hidden="true"></span> {row.branch}</>)}
        {fact(t('list.card.playbook.label'), row.playbook === '' || row.standIn === true ? null : <i>{row.playbook}</i>)}
        {fact(t('list.card.session.label'), session === null ? null : <>{harness === undefined ? null : <HarnessMark harness={harness.id} mark={harness} tip={false} />} {session}<span class="rc-muted"> · {t(row.harness!.live ? 'list.card.running.status' : 'list.card.ended.status')}</span></>)}
        {fact(t('list.card.started.label'), row.startedAt === undefined ? null : timeAt(row.startedAt, now))}
        {fact(t('list.card.created.label'), row.createdAt === undefined ? null : timeAt(row.createdAt, now))}
        {fact(t('list.card.priority.label'), row.priority === null ? null : row.priority.replace(/\s{2,}/g, ' · '))}
      </dl>
      {row.links.length === 0 ? null : (
        <div class="rc-section">
          <div class="rc-section-title">{t('list.card.links.label')}</div>
          {linksShown.map((link, index) =>
            anchor(
              String(index),
              link.url,
              `rc-link${link.color === null ? '' : ' link-color'}${link.mentioned ? ' mentioned' : ''}`,
              [
                link.icon === undefined ? <span class="codicon rc-link-icon" aria-hidden="true">{link.glyph}</span> : <span class="rc-link-icon"><SourceLogo enabled={true} icon={link.icon} /></span>,
                <span class="rc-link-label">{link.label}</span>,
                ...(link.state === undefined ? [] : [<span class="rc-state">{t(LINK_STATES[link.state])}</span>]),
                ...(link.mentioned ? [<span class="rc-muted">{t('list.card.mentioned.note')}</span>] : []),
                ...(link.kind === 'url' ? [<span class="rc-muted">{bare(link.url)}</span>] : []),
              ],
              linkColor(link.color),
            ),
          )}
          {row.links.length > linksShown.length ? <div class="rc-muted">{t('list.card.moreLinks.note', { more: row.links.length - linksShown.length })}</div> : null}
        </div>
      )}
      {row.comment === null && row.returned === 0 ? null : (
        <div class="rc-section">
          {row.comment === null ? null : (
            <div class="rc-note">
              <span class="codicon codicon-comment" aria-hidden="true"></span>
              <div class="rc-comment">{row.comment.title}</div>
            </div>
          )}
          {row.returned === 0 ? null : (
            <div class="rc-note">
              <span class="codicon" aria-hidden="true">{RETURNED_GLYPH}</span>
              <div>{t('list.card.rework.note', { count: row.returned })}</div>
            </div>
          )}
        </div>
      )}
      {place.length === 0 ? null : <dl class="rc-facts rc-section">{place}</dl>}
      {row.adhocPrompt === undefined ? null : (
        <div class="rc-section">
          <div class="rc-section-title">{t('list.card.prompt.label')}</div>
          <div class="rc-prompt">{row.adhocPrompt}</div>
        </div>
      )}
    </>
  );
}

/** Where the card goes: `gap` right of the list, its top at the row's, kept `margin` inside the window; its notch at the row's middle. */
export function cardPlace(row: { top: number; height: number }, listRight: number, card: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number; notch: number } {
  const left = Math.max(MARGIN, Math.min(listRight + GAP, view.width - card.width - MARGIN));
  const top = Math.max(MARGIN, Math.min(row.top, view.height - card.height - MARGIN));
  const notch = Math.max(MARGIN * 2, Math.min(row.top + row.height / 2 - top, card.height - MARGIN * 2));

  return { left, top, notch };
}

/** How long the card waits for a pointer that left its row heading for it, from its last move toward it. */
export const AIM_MS = 350;

type Point = { x: number; y: number };

/** Whether `to` lies in the triangle from `from` to the card's left edge, that is whether a move from `from` to `to` heads for the card. */
export function towardCard(from: Point, to: Point, card: { left: number; top: number; bottom: number }): boolean {
  const top = { x: card.left, y: card.top };
  const bottom = { x: card.left, y: card.bottom };
  const side = (a: Point, b: Point): number => (b.x - a.x) * (to.y - a.y) - (b.y - a.y) * (to.x - a.x);
  const sides = [side(from, top), side(top, bottom), side(bottom, from)];

  return sides.every((one) => one >= 0) || sides.every((one) => one <= 0);
}

/** What the card reaches: the list's rows by key and what each needs, the list's column, the time, whether the page is a phone's, and the row's links. */
export interface RowCardPorts {
  /** The card's host, `#row-card`. */
  card: HTMLElement;
  /** The list's host, whose rows show the card. */
  list: HTMLElement;
  /** The list's column or drawer, whose right edge the card sits beside. */
  side: HTMLElement;
  rowOf(key: string): ListRow | null;
  context(row: ListRow): RowCardContext;
  phone(): boolean;
  /** Opens a row's ticket or link as the row's own link does (`ListActions.openLink`). */
  openLink(key: string, which: string, external: boolean): void;
  signal: AbortSignal;
}

/**
 * Shows each list row's card in `card`: after the pointer rests on the row (`restDelay`), at once for a row the keyboard focuses, and again as
 * the row changes (`refresh`). A pointer that leaves the row keeps the card while it heads for it (`towardCard`), moving again within `AIM_MS`,
 * and on it until it leaves for anywhere but its row; a row it crosses on the way takes no card. Any press outside the card, Escape, a scroll of
 * the list, a resize or the window losing focus hides it, as does a row menu or dialog open; the row names the card (`aria-describedby`) while it
 * shows. The card's links are no Tab stops: Tab leaves the row for the row's own links, which are the same.
 */
export function rowCards(ports: RowCardPorts) {
  const { card, list, side, signal } = ports;
  const rest = restDelay();
  let shown: { key: string; byFocus: boolean } | null = null;
  // The row the pointer is on, and the row last pressed, which shows no card until the pointer leaves it.
  let pointer: string | null = null;
  let quiet: string | null = null;
  // While the pointer heads from the shown row for the card: where it last moved toward it, and the wait that ends the heading; and where
  // the pointer last moved, which starts a heading where it was before it left the row.
  let aim: { at: Point; wait: ReturnType<typeof setTimeout> } | null = null;
  let last: Point | null = null;

  const rowElement = (key: string): HTMLElement | undefined => [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.dataset['row'] === key);
  const rowAt = (target: EventTarget | null): HTMLElement | null => (target instanceof Element && list.contains(target) ? target.closest<HTMLElement>('.work-list .row') : null);
  const onCard = (target: EventTarget | null): boolean => shown !== null && target instanceof Node && card.contains(target);
  const describe = (element: HTMLElement | undefined, on: boolean): void => {
    if (element === undefined) return;
    const ids = (element.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id !== '' && id !== card.id);
    const next = on ? [...ids, card.id] : ids;

    if (next.length === 0) element.removeAttribute('aria-describedby');
    else element.setAttribute('aria-describedby', next.join(' '));
  };
  const stopAim = (): void => {
    if (aim !== null) clearTimeout(aim.wait);
    aim = null;
  };
  const hide = (): void => {
    rest.cancel();
    stopAim();
    if (shown === null) return;
    describe(rowElement(shown.key), false);
    shown = null;
    card.hidden = true;
    render(null, card);
    rest.hid();
  };
  /** Draws the shown row's card and places it at its row; hides it where the row or its element is gone. */
  const draw = (): void => {
    if (shown === null) return;
    const { key } = shown;
    const row = ports.rowOf(key);
    const element = rowElement(key);

    if (row === null || element === undefined) {
      hide();
      return;
    }

    render(
      <div class="rc-body">
        <RowCard
          row={row}
          context={ports.context(row)}
          open={(which, external) => {
            hide();
            ports.openLink(key, which, external);
          }}
        />
      </div>,
      card,
    );
    card.hidden = false;
    describe(element, true);

    const box = element.getBoundingClientRect();
    const place = cardPlace(box, side.getBoundingClientRect().right, { width: card.offsetWidth, height: card.offsetHeight }, { width: document.documentElement.clientWidth, height: window.innerHeight });

    card.style.left = `${place.left}px`;
    card.style.top = `${place.top}px`;
    card.style.setProperty('--rc-notch', `${place.notch}px`);
  };
  const show = (key: string, byFocus: boolean): void => {
    // A row menu or a dialog open covers the list's rows.
    if (ports.phone() || document.querySelector('.row-menu, [aria-modal="true"]') !== null) return;
    if (shown !== null && shown.key !== key) describe(rowElement(shown.key), false);
    shown = { key, byFocus };
    draw();
  };
  /** The heading for the card ended short of it: the card goes to the row under the pointer, or hides without one. */
  const landed = (): void => {
    stopAim();
    if (pointer === null || pointer === quiet) hide();
    else if (pointer !== shown?.key) show(pointer, false);
  };
  const aimFrom = (at: Point): void => {
    stopAim();
    aim = { at, wait: setTimeout(landed, AIM_MS) };
  };
  const on = <K extends keyof WindowEventMap>(name: K, listener: (event: WindowEventMap[K]) => void): void => window.addEventListener(name, listener, { capture: true, signal });

  on('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    // The pointer on the card or its row owns a card the keyboard showed, so a focus moving into the card does not hide it.
    if (onCard(event.target)) {
      stopAim();
      shown!.byFocus = false;
      return;
    }
    const row = rowAt(event.target);

    if (row === null) return;
    const key = row.dataset['row']!;

    pointer = key;
    if (key === quiet) return;
    if (shown?.key === key) {
      stopAim();
      shown.byFocus = false;
      return;
    }
    // A row crossed on the way to the card takes no card.
    if (aim !== null) return;
    rest.wait(shown !== null, () => pointer === key && show(key, false));
  });
  on('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const to = { x: event.clientX, y: event.clientY };

    last = to;
    if (aim === null) return;
    if (towardCard(aim.at, to, card.getBoundingClientRect())) aimFrom(to);
    else landed();
  });
  on('pointerout', (event) => {
    if (event.pointerType === 'touch') return;
    const into = event.relatedTarget instanceof Node ? event.relatedTarget : null;

    // Leaving the card for anywhere but its row hides it.
    if (onCard(event.target)) {
      if (into === null || !(card.contains(into) || rowElement(shown!.key)?.contains(into) === true)) hide();
      return;
    }
    const row = rowAt(event.target);

    if (row === null || (into !== null && row.contains(into))) return;
    const key = row.dataset['row']!;

    if (quiet === key) quiet = null;
    if (pointer === key) {
      pointer = null;
      rest.cancel();
    }
    // The heading starts where the pointer last moved in the row: the move that leaves it is the first one judged.
    if (shown?.key === key && !shown.byFocus && !onCard(into)) aimFrom(last ?? { x: event.clientX, y: event.clientY });
  });
  on('pointerdown', (event) => {
    if (onCard(event.target)) return;
    hide();
    quiet = event.pointerType === 'touch' ? null : (rowAt(event.target)?.dataset['row'] ?? null);
  });
  on('focusin', (event) => {
    const row = rowAt(event.target);
    let keyboard = false;

    try {
      keyboard = row !== null && row === event.target && row.matches(':focus-visible');
    } catch {
      // A DOM without :focus-visible shows no card on focus.
    }
    if (keyboard) {
      rest.cancel();
      show(row!.dataset['row']!, true);
    }
  });
  on('focusout', (event) => {
    if (shown?.byFocus === true && rowAt(event.target)?.dataset['row'] === shown.key && event.target === rowElement(shown.key)) hide();
  });
  // Escape hides the card and goes no further, so the focus stays on its row; the arrows move the focus, and the card with it; any other key hides it.
  on('keydown', (event) => {
    if (shown === null || event.key === 'ArrowUp' || event.key === 'ArrowDown' || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    hide();
  });
  // A scroll of the list drops a wait and hides a card the pointer showed; one the keyboard showed follows its row while the row is in view.
  on('scroll', (event) => {
    if (!(event.target instanceof Node) || !(event.target === document || event.target.contains(list))) return;
    rest.cancel();
    if (shown === null) return;
    const row = shown.byFocus ? rowElement(shown.key)?.getBoundingClientRect() : undefined;
    const view = list.getBoundingClientRect();

    if (row !== undefined && row.bottom > view.top && row.top < view.bottom) draw();
    else hide();
  });
  on('resize', () => hide());
  on('blur', (event) => event.target === window && hide());
  signal.addEventListener('abort', hide);

  return {
    /** Draws the shown card again from its row as the list now holds it, after a draw of the list. */
    refresh: draw,
    hide,
  };
}
