// The row card: a list row's work item whole, beside the list, in place of the row's tooltips. It shows for the row the mouse or pen rests on
// (tip.ts's timing) or the keyboard focuses, never on touch or a phone, takes no pointer, and marks the part of the row under the pointer.
import type { VNode } from 'preact';
import { render } from 'preact';
import { MARK_ICONS, MARK_TITLES, SPINNING_MARKS } from '@volant/shared/list/marks';
import { modelName } from '@volant/shared/models';
import type { LinkState, PageHeader, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { timeAgo, timeAt } from '@volant/shared/time';
import { MachineIcon } from '../connection/machineIcon.js';
import { effortLabel } from '../models/pickerRows.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { restDelay } from '../shell/tip.js';
import { linkColor, RETURNED_GLYPH } from './list.js';
import { SourceLogo } from './listHeader.js';
import type { ListRow } from './listState.js';
import { ProjectTile } from './projectsMenu.js';
import { WorkTile } from './workIcon.js';

/** A link's state on its host, in words. */
const LINK_STATES: Record<LinkState, string> = { open: 'Open', draft: 'Draft', queued: 'In merge queue', merged: 'Merged', closed: 'Closed', completed: 'Completed', 'not-planned': 'Not planned' };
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

/** A detail's text in full: its whole where the server cut it, keeping its age; else its text, with what its tooltip explained after it. */
function detailLines(detail: ListRow['details'][number]): [string, string | null] {
  const cut = detail.text.indexOf('…');

  if (detail.title === null) return [detail.text, null];
  if (cut !== -1 && detail.title.startsWith(detail.text.slice(0, cut).trimEnd())) return [`${detail.title}${detail.text.slice(cut + 1)}`, null];
  return [detail.text, detail.title];
}

/** An address without its scheme. */
const bare = (url: string): string => url.replace(/^https?:\/\//, '');

/**
 * The card of `row`: the whole title, the status with its time, details, error and the waiting question, then the ticket, repository, branch,
 * playbook, session and priority, the links in words, the comments with their times and Rework, where it runs and why only there, and an unstarted prompt or a
 * pool ticket's playbooks. Each part shows only with a value, capped so the card never scrolls; `part` is the row's part under the pointer.
 */
export function RowCard({ row, part, context }: { row: ListRow; part: string | null; context: RowCardContext }): VNode {
  const { icons, harnesses, repos, now } = context;
  const hl = (one: string): string => (part === one ? ' rc-hl' : '');
  const kind = row.mark?.kind;
  const word = kind === undefined ? null : MARK_TITLES[kind];
  const tone = kind === 'failed' || row.mark?.tone === 'error' ? 'error' : (row.mark?.tone ?? null);
  const time = row.time;
  const when =
    time?.label === undefined || time.at === undefined ? null : time.until === undefined ? `${time.label} ${timeAt(time.at, now)} (${timeAgo(time.at, now)})` : `${time.label} ${timeAt(time.at, now)} to ${timeAt(time.until, now)}`;
  // Line 3 with nothing but the mark names it in words, which the status says already; a detail that says the error or warning takes its tone.
  const issueTone = row.issue === undefined ? null : ISSUE_TONES[row.issue.tone];
  const says = (lines: readonly (string | null)[]): boolean => row.issue !== undefined && lines.some((line) => line?.includes(row.issue!.text));
  const details = row.details.flatMap((detail, index) => {
    const lines = detailLines(detail);

    return detail.text === word ? [] : [{ index, tone: detail.tone ?? (says(lines) ? issueTone : null), lines }];
  });
  const issue = row.issue !== undefined && !details.some((one) => says(one.lines)) ? row.issue : null;
  const waiting = row.workItemId !== null && (row.questions ?? 0) > 0 ? row.questions! : 0;
  const repoFolder = row.repo === undefined ? null : (repos.find((one) => one.name === row.repo!.title)?.folder ?? null);
  const harness = row.harness === undefined ? undefined : harnesses.find((one) => one.id === row.harness!.id);
  const session = row.harness === undefined ? null : [harness?.label ?? row.harness.id, row.model === undefined ? null : modelName(row.model), row.effort === undefined ? null : effortLabel(row.effort)].filter((one) => one !== null).join(' · ');
  const workedIn = row.workedIn === undefined ? null : (row.startIn?.places.find((one) => one.id === row.workedIn)?.name ?? row.startIn?.refused.find((one) => one.id === row.workedIn)?.name ?? null);
  const onlyHere = row.startIn?.only ?? row.onlyHere ?? null;
  // The first links, with the one under the pointer in the last place when it is past them.
  const hovered = part?.startsWith('link:') === true ? Number(part.slice(5)) : -1;
  const linksShown = row.links.map((link, index) => ({ link, index })).filter(({ index }) => index < MOST_LINKS - (hovered >= MOST_LINKS ? 1 : 0) || index === hovered);
  const fact = (name: string, value: VNode | string | null, at: string | null = null): VNode | null =>
    value === null ? null : (
      <>
        <dt>{name}</dt>
        <dd class={at === null ? undefined : hl(at).trim() || undefined}>{value}</dd>
      </>
    );
  const tile = row.tile?.icon == null && row.tile?.letter == null ? <SourceLogo enabled={true} icon={icons[row.sourceKind]} /> : <WorkTile icon={row.tile.icon} letter={row.tile.letter} color={row.tile.color} class="row-tile" />;
  const place = [
    fact('Environment', row.environmentName === undefined ? null : <><MachineIcon icon={row.environmentIcon ?? 'vm'} /> {row.environmentName}</>, 'environment'),
    fact('Project', row.shownProject === undefined ? null : <><ProjectTile project={row.shownProject} size="row" /> {row.shownProject.name}</>, 'project'),
    fact('Last worked in', workedIn),
    fact('Starts only here', onlyHere),
    fact('May run', row.playbooks === undefined ? null : row.playbooks.join(', ')),
  ].filter((one) => one !== null);

  return (
    <>
      <div class={`rc-head${hl('title')}`}>
        <span class="rc-logo">{tile}</span>
        <div>
          <div class="rc-title">{row.title}</div>
          {row.sourceTitle === undefined ? null : <div class="rc-sub">Ticket title: {row.sourceTitle}</div>}
        </div>
      </div>
      {word === null && when === null && details.length === 0 && issue === null && waiting === 0 ? null : (
        <div class={`rc-status${tone === null ? '' : ` ${tone}`}${hl('mark')}`}>
          {kind === undefined ? null : <span class={`codicon codicon-${row.mark!.icon ?? MARK_ICONS[kind]}${row.mark!.icon === undefined && SPINNING_MARKS.has(kind) ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>}
          <div class="rc-status-text">
            <div>
              {word === null ? null : <b>{word}</b>}
              {when === null ? null : <span class={`rc-when${hl('time')}`}>{word === null ? when : ` · ${when}`}</span>}
            </div>
            {details.map(({ index, tone: lineTone, lines: [text, more] }) => (
              <div class={`rc-line${lineTone === null ? '' : ` ${lineTone}`}${hl(`detail:${index}`)}`}>
                {text}
                {more === null ? null : <div class="rc-muted">{more}</div>}
              </div>
            ))}
            {issue === null ? null : <div class={`rc-line ${issueTone}`}>{issue.text}</div>}
            {waiting === 0 ? null : (
              <div class={`rc-question${hl('questions')}`}>
                <span class="rc-ask needs-you" aria-hidden="true">?</span>
                <div>
                  <b>{waiting === 1 ? 'A question waits' : `${waiting} questions wait`}</b>
                  {row.questionSession === undefined ? null : <span class="rc-muted"> in an earlier session</span>}
                  {row.question === undefined ? null : <blockquote>{row.question}</blockquote>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <dl class="rc-facts">
        {fact('Ticket', <><span>{row.ticket}</span>{row.url === '' ? null : <span class="rc-url rc-muted">{bare(row.url)}</span>}</>, 'ticket')}
        {fact('Repository', row.repo === undefined ? null : <>{row.repo.title}{repoFolder === null || repoFolder === row.repo.title ? null : <span class="rc-muted"> {repoFolder}</span>}</>, 'repo')}
        {fact('Branch', row.branch === undefined ? null : <><span class="codicon codicon-git-branch" aria-hidden="true"></span> {row.branch}</>)}
        {fact('Playbook', row.playbook === '' || row.standIn === true ? null : <i>{row.playbook}</i>, 'playbook')}
        {fact('Session', session === null ? null : <>{harness === undefined ? null : <HarnessMark harness={harness.id} mark={harness} tip={false} />} {session}<span class="rc-muted"> · {row.harness!.live ? 'running' : 'ended'}</span></>, 'harness')}
        {fact('Started', row.startedAt === undefined ? null : timeAt(row.startedAt, now))}
        {fact('Created', row.createdAt === undefined ? null : timeAt(row.createdAt, now))}
        {fact('Priority', row.priority === null ? null : row.priority.replace(/\s{2,}/g, ' · '), 'priority')}
      </dl>
      {row.links.length === 0 ? null : (
        <div class="rc-section">
          <div class="rc-section-title">Links</div>
          {linksShown.map(({ link, index }) => (
            <div class={`rc-link${link.color === null ? '' : ' link-color'}${link.mentioned ? ' mentioned' : ''}${hl(`link:${index}`)}`} style={linkColor(link.color)}>
              {link.icon === undefined ? <span class="codicon rc-link-icon" aria-hidden="true">{link.glyph}</span> : <span class="rc-link-icon"><SourceLogo enabled={true} icon={link.icon} /></span>}
              <span class="rc-link-label">{link.label}</span>
              {link.state === undefined ? null : <span class="rc-state">{LINK_STATES[link.state]}</span>}
              {link.mentioned ? <span class="rc-muted">named in the ticket</span> : null}
              {link.kind === 'url' ? <span class="rc-muted">{bare(link.url)}</span> : null}
            </div>
          ))}
          {row.links.length > linksShown.length ? <div class="rc-muted">+{row.links.length - linksShown.length} more</div> : null}
        </div>
      )}
      {row.comment === null && row.returned === 0 ? null : (
        <div class="rc-section">
          {row.comment === null ? null : (
            <div class={`rc-note${hl('comment')}`}>
              <span class="codicon codicon-comment" aria-hidden="true"></span>
              <div class="rc-comment">{row.comment.title}</div>
            </div>
          )}
          {row.returned === 0 ? null : (
            <div class={`rc-note${hl('returned')}`}>
              <span class="codicon" aria-hidden="true">{RETURNED_GLYPH}</span>
              <div>Rework: {row.returned} earlier {row.returned === 1 ? 'work item' : 'work items'} for this ticket started a session using this playbook or a playbook listed in Rework of</div>
            </div>
          )}
        </div>
      )}
      {place.length === 0 ? null : <dl class="rc-facts rc-section">{place}</dl>}
      {row.adhocPrompt === undefined ? null : (
        <div class="rc-section">
          <div class="rc-section-title">Prompt</div>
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

/** What the card reaches: the list's rows by key and what each needs, the list's column, the time, and whether the page is a phone's. */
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
  signal: AbortSignal;
}

/** The part of a row an element is in (`data-part`), or null for none. */
const partOf = (target: EventTarget | null): string | null => (target instanceof Element ? (target.closest<HTMLElement>('[data-part]')?.dataset['part'] ?? null) : null);

/**
 * Shows each list row's card in `card`: after the pointer rests on the row (`restDelay`), at once for a row the keyboard focuses, and again as
 * the row changes (`refresh`). Leaving the row or the list, any press, Escape, a scroll of the list, a resize or the window losing focus hides it,
 * as does a row menu or dialog open; the row names the card (`aria-describedby`) while it shows.
 */
export function rowCards(ports: RowCardPorts) {
  const { card, list, side, signal } = ports;
  const rest = restDelay();
  let shown: { key: string; part: string | null; byFocus: boolean } | null = null;
  // The row the pointer is on, with its part, and the row last pressed, which shows no card until the pointer leaves it.
  let pointer: { key: string; part: string | null } | null = null;
  let quiet: string | null = null;

  const rowElement = (key: string): HTMLElement | undefined => [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.dataset['row'] === key);
  const rowAt = (target: EventTarget | null): HTMLElement | null => (target instanceof Element && list.contains(target) ? target.closest<HTMLElement>('.work-list .row') : null);
  const describe = (element: HTMLElement | undefined, on: boolean): void => {
    if (element === undefined) return;
    const ids = (element.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id !== '' && id !== card.id);
    const next = on ? [...ids, card.id] : ids;

    if (next.length === 0) element.removeAttribute('aria-describedby');
    else element.setAttribute('aria-describedby', next.join(' '));
  };
  const hide = (): void => {
    rest.cancel();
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
    const row = ports.rowOf(shown.key);
    const element = rowElement(shown.key);

    if (row === null || element === undefined) {
      hide();
      return;
    }

    render(
      <div class="rc-body">
        <RowCard row={row} part={shown.part} context={ports.context(row)} />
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
  const show = (key: string, part: string | null, byFocus: boolean): void => {
    // A row menu or a dialog open covers the list's rows.
    if (ports.phone() || document.querySelector('.row-menu, [aria-modal="true"]') !== null) return;
    if (shown !== null && shown.key !== key) describe(rowElement(shown.key), false);
    shown = { key, part, byFocus };
    draw();
  };
  const on = <K extends keyof WindowEventMap>(name: K, listener: (event: WindowEventMap[K]) => void): void => window.addEventListener(name, listener, { capture: true, signal });

  on('pointerover', (event) => {
    const row = rowAt(event.target);

    if (event.pointerType === 'touch' || row === null) return;
    const key = row.dataset['row']!;
    const part = partOf(event.target);

    pointer = { key, part };
    if (key === quiet) return;
    if (shown?.key === key) {
      if (shown.part !== part) {
        shown = { ...shown, part };
        draw();
      }
      return;
    }
    rest.wait(shown !== null, () => pointer?.key === key && show(key, pointer.part, false));
  });
  on('pointerout', (event) => {
    const row = rowAt(event.target);

    if (event.pointerType === 'touch' || row === null || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
    const key = row.dataset['row']!;

    if (quiet === key) quiet = null;
    if (pointer?.key === key) {
      pointer = null;
      rest.cancel();
    }
    if (shown?.key === key && !shown.byFocus) hide();
  });
  on('pointerdown', (event) => {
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
      show(row!.dataset['row']!, null, true);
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
