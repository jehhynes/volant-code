// The web page's History tab: the ticket's head, the session's state pinned at the head of one timeline, and the
// ticket's activity with every state a session wrote, from the views the server builds, drawn by the page's own code.
import { EmptyPane } from '../shell/emptyState.js';
import { inTabWindow } from '../shell/tabWindow.js';
import type { VNode } from 'preact';
import type { SourceIcon, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { StateView } from '@volant/shared/routes/conversationRoutes';
import type { HistoryCategory, HistoryEntry, HistoryLink, HistorySection, HistoryView } from '@volant/shared/routes/historyRoutes';
import { fullTime } from '../shell/formatTime.js';
import type { PlainKey } from '@volant/shared/language/texts';
import { t, timeAt, timeAgo as ago } from '../language/pageTexts.js';
import { SourceLogo } from '../list/listHeader.js';
import { dayLabel } from '../conversation/timelineText.js';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { handlersContext } from '../shell/handlersContext.js';
import { filtersLook, MenuButton, MenuRow, PopupButton } from '../shell/menu.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';
import { ChildSessionMark } from '../shell/childSessionMark.js';
import { showWorking } from '../shell/working.js';

/** What the operator set in a ticket's History while the page is open: hidden chips, the filter, opened or closed groups, and expanded runs. */
export interface HistoryUi {
  readonly hidden: readonly string[];
  readonly query: string;
  /** Groups the operator opened or closed; the rest follow the default, which opens only the open work item's, else the first. */
  readonly sections: Readonly<Record<string, boolean>>;
  /** Runs of state changes the operator expanded, by their newest entry's key. */
  readonly runs: readonly string[];
  /** Whether the phone's filter sheet is open. */
  readonly chips: boolean;
}

export const EMPTY_HISTORY_UI: HistoryUi = { hidden: [], query: '', sections: {}, runs: [], chips: false };

/** The History the page shows: its ticket, the server's view and chips once read, why the last read failed, and the operator's settings. */
export interface HistoryOpen {
  readonly ticketId: number;
  readonly key: string;
  readonly view: HistoryView | null;
  readonly categories: readonly HistoryCategory[];
  readonly error: string | null;
  readonly ui: HistoryUi;
}

/** What a link opens on the page: an http or https URL in a link tab, a file in a file tab, the work item's folder in VS Code, or a session in the conversation. */
export type HistoryTarget =
  | { readonly kind: 'url'; readonly url: string; readonly label: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'folder' }
  | { readonly kind: 'session'; readonly workItemId: number; readonly sessionId: string };

/** What History's controls do (historyFeature.ts). */
export interface HistoryActions {
  /** Hides a chip's category, or shows it again. */
  chip(category: string): void;
  /** Opens or closes the phone's filter sheet. */
  chips(): void;
  /** Shows every chip's category again. */
  resetChips(): void;
  /** Opens or closes a group. */
  section(key: string, open: boolean): void;
  /** Expand all opens the groups and the runs; Collapse all closes them. */
  all(open: boolean): void;
  filter(query: string): void;
  /** A run of state changes the operator opened or closed. */
  run(key: string, open: boolean): void;
  open(target: HistoryTarget): Promise<void> | void;
}

/** Each filter's name, by its category's ID. */
const CATEGORY_LABELS: Readonly<Record<string, PlainKey>> = {
  state: 'history.states.label',
  you: 'history.you.label',
  session: 'history.sessions.label',
  report: 'history.reports.label',
  triage: 'history.triage.label',
  ticket: 'history.ticket.label',
};

/** A filter's name: the server's own for a category this page does not know. */
function categoryLabel({ key, label }: HistoryCategory): string {
  const known = CATEGORY_LABELS[key];

  return known === undefined ? label : t(known);
}

export const HistoryActionsContext = handlersContext<HistoryActions>('History');

/**
 * What the page knows of the open work item before History loads, so the head shows at once: the key, title, source and playbook from its row
 * and scope, its mark as the status, whether it waits on the operator (`needsYou`), and the scoped work item.
 */
export interface HistoryHead {
  key: string;
  title: string;
  sourceKind: string | null;
  /** The source kind's declared logo, undefined where it declares none. */
  sourceIcon: SourceIcon | undefined;
  playbook: string | null;
  status: string | null;
  needsYou: string | null;
  workItemId: number | null;
}

/** More consecutive session state changes than this collapse into one row. */
export const RUN_LIMIT = 5;

/** A time of day such as `9:05 AM`, under a heading that names its day. */
const clock = (time: number): string => timeAt(time, time, 'time');

function dayKey(time: number): string {
  const date = new Date(time);

  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Whether an entry passes the chips and the filter text. */
export function entryShown(entry: HistoryEntry, ui: HistoryUi): boolean {
  if (ui.hidden.includes(entry.category)) {
    return false;
  }

  const query = ui.query.trim().toLowerCase();

  return (
    query === '' ||
    [entry.text, entry.detail ?? '', entry.refused ?? '', entry.shortId ?? '', ...entry.lines, ...entry.links.map((link) => link.label)].some(
      (text) => text.toLowerCase().includes(query),
    )
  );
}

/**
 * What the row says the operator must do, for the head's pill: a question or permission prompt the session waits on, an approval, a review,
 * or waiting questions; null otherwise, so the pill shows the work item's status and never asserts that the session is working.
 */
export function needsYou(row: Pick<PageRow, 'mark' | 'questions'> | null): string | null {
  const kind = row?.mark?.kind;
  const questions = row?.questions ?? 0;

  return kind === 'question'
    ? t('history.waitsForQuestion.status')
    : kind === 'permission'
      ? t('history.waitsForPermission.status')
      : kind === 'send'
        ? t('history.waitsForApproval.status')
        : kind === 'review'
          ? t('history.waitsForReview.status')
          : questions > 0
            ? t('history.waitsForQuestions.status', { count: questions })
            : null;
}

/** The URL a link opens on the page: an http or https `openUrl`; null for anything else. */
export function historyUrl(link: HistoryLink): string | null {
  return link.open.type === 'openUrl' && typeof link.open.url === 'string' && /^https?:\/\//i.test(link.open.url) ? link.open.url : null;
}

/**
 * What a link opens on the page: an http or https URL in a browser tab, another `openUrl` in a file tab, a folder with Open in VS Code on this
 * computer's page (`local`) only, since VS Code starts on this computer, and a session in the conversation by its work item and Volant Code
 * session ID; null for a link the page cannot open.
 */
export function historyTarget(link: HistoryLink, local = true): HistoryTarget | null {
  const url = historyUrl(link);
  const { open } = link;

  if (url !== null) {
    return { kind: 'url', url, label: link.label };
  }

  if (open.type === 'openUrl' && typeof open.url === 'string' && open.url !== '') {
    return { kind: 'file', path: open.url };
  }

  if (open.type === 'openFolder' && local) {
    return { kind: 'folder' };
  }

  // A tab window has no conversation to show a session in.
  if (!inTabWindow() && open.type === 'open' && Number.isInteger(open['workItemId']) && typeof open['session'] === 'string' && open['session'] !== '') {
    return { kind: 'session', workItemId: open['workItemId'] as number, sessionId: open['session'] };
  }

  return null;
}

/** What a link's button carries, as its `data-` attributes, which name what it opens (`historyTarget`); null for a link the page cannot open. */
export function historyAction(link: HistoryLink, local = true): Record<string, string> | null {
  const target = historyTarget(link, local);

  switch (target?.kind) {
    case 'url':
      return { 'data-action': 'history-open', 'data-url': target.url, 'data-label': target.label };
    case 'file':
      return { 'data-action': 'history-file', 'data-path': target.path };
    case 'folder':
      return { 'data-action': 'history-folder' };
    case 'session':
      return { 'data-action': 'history-session', 'data-work-item': String(target.workItemId), 'data-session': target.sessionId };
    default:
      return null;
  }
}

/** A link: a button that opens it on the page, or, for one the page cannot open, its label with its target in the tooltip. */
function Link({ link, local }: { link: HistoryLink; local: boolean }) {
  const actions = HistoryActionsContext.use();
  const target = historyTarget(link, local);
  const action = historyAction(link, local);
  // A session shows in the conversation here, not in the terminal or the panel the server's label names.
  const label = target?.kind === 'session' ? t('history.showSession.label') : link.label;
  const title =
    target?.kind === 'folder'
      ? `${link.title}\n${t('history.openFolder.tip')}`
      : target?.kind === 'session'
        ? `${link.title}\n${t('history.showSession.tip')}`
        : link.title;

  return target === null ? (
    <span class="hist-link off" data-tip={link.title}>
      <span class={`codicon codicon-${link.icon}`} aria-hidden="true"></span>
      {link.label}
    </span>
  ) : (
    <button type="button" class="hist-link" {...action} data-tip={title} onClick={(event) => showWorking(event.currentTarget, () => actions.open(target))}>
      <span class={`codicon codicon-${link.icon}`} aria-hidden="true"></span>
      {label}
    </button>
  );
}

/** A shown item of a group's timeline: a day heading, an entry, or a run of state changes. */
type Item =
  | { kind: 'day'; key: string; text: string }
  | { kind: 'entry'; entry: HistoryEntry }
  | { kind: 'run'; key: string; entries: HistoryEntry[] };

interface Group {
  section: HistorySection;
  /** The open work item's group, which holds the pinned state. */
  own: boolean;
  open: boolean;
  shown: number;
  total: number;
  items: Item[];
  /** The newest state's headline, for a closed group's summary. */
  lastState: string | null;
}

/**
 * The timeline's groups as the page draws them, newest first: each group's entries that pass the filter, less the pinned state's reply entry,
 * with day headings and runs of more than `RUN_LIMIT` state changes.
 */
export function historyGroups(view: HistoryView, ui: HistoryUi, head: HistoryHead, pinned: string | null, now: number): Group[] {
  const hasOwn = view.sections.some((section) => section.workItemId !== null && section.workItemId === head.workItemId);

  // The open work item's group comes first, so the pinned state heads the timeline whichever work item is open.
  const sections = hasOwn ? [...view.sections].sort((a, b) => Number(b.workItemId === head.workItemId) - Number(a.workItemId === head.workItemId)) : view.sections;

  return sections.map((section, index) => {
    const own = hasOwn ? section.workItemId === head.workItemId : false;
    const open = ui.sections[section.key] ?? (hasOwn ? own : index === 0);
    const all = section.entries.filter((entry) => !(entry.stateId !== null && entry.stateId === pinned && !entry.stage));
    const entries = all.filter((entry) => entryShown(entry, ui)).reverse();
    const items: Item[] = [];
    let lastDay = '';

    for (let index = 0; index < entries.length;) {
      const entry = entries[index]!;
      let end = index;

      while (end < entries.length && entries[end]!.stateChange) {
        end++;
      }

      if (dayKey(entry.at) !== lastDay) {
        lastDay = dayKey(entry.at);
        items.push({
          kind: 'day',
          key: `day:${lastDay}`,
          text: dayLabel(entry.at, now),
        });
      }

      if (end - index > RUN_LIMIT) {
        items.push({
          kind: 'run',
          key: entry.key,
          entries: entries.slice(index, end),
        });
        index = end;
        continue;
      }

      items.push({ kind: 'entry', entry });
      index++;
    }

    const newest = [...section.entries].reverse().find((entry) => entry.category === 'state');

    return {
      section,
      own,
      open,
      shown: entries.length,
      total: all.length,
      items,
      lastState: newest?.text ?? null,
    };
  });
}

/** What Expand all opens: every group and run, whatever the chips and filter hide now, so clearing them later shows every run as Expand all left it. */
export function expandable(view: HistoryView, ui: HistoryUi, head: HistoryHead, pinned: string | null, now: number): HistoryUi {
  const sections = Object.fromEntries(view.sections.map((section) => [section.key, true]));
  const items = [...historyGroups(view, { ...ui, sections }, head, pinned, now), ...historyGroups(view, { ...ui, sections, hidden: [], query: '' }, head, pinned, now)].flatMap((group) => group.items);

  return {
    ...ui,
    sections,
    runs: [...new Set(items.flatMap((item) => (item.kind === 'run' ? [item.key] : [])))],
  };
}

/**
 * The phone's filter sheet while open (`ui.chips`): a chip for each type of entry, which shows or hides it at once, and Expand all and
 * Collapse all, which close the sheet; Reset shows every type and Done closes the sheet.
 */
export function renderFiltersSheet(open: HistoryOpen | null, phone: boolean): VNode | null {
  return !phone || open?.view == null || !open.ui.chips ? null : <FiltersSheet ui={open.ui} categories={open.categories} />;
}

function FiltersSheet({ ui, categories }: { ui: HistoryUi; categories: readonly HistoryCategory[] }) {
  const actions = HistoryActionsContext.use();
  const close = (): void => actions.chips();
  const all = (expand: boolean): void => {
    actions.all(expand);
    actions.chips();
  };

  return (
    <ModalFrame
      title={t('history.filters.label')}
      titleId="hist-filters-title"
      dismiss={close}
      escape={close}
      wide="hist-filters-sheet"
      buttons={
        <>
          <button type="button" class="dialog-button" disabled={ui.hidden.length === 0} onClick={() => actions.resetChips()}>
            {t('common.reset.label')}
          </button>
          <button type="button" class="dialog-button primary" onClick={close}>
            {t('common.done.label')}
          </button>
        </>
      }
    >
      <fieldset class="dialog-field">
        <legend>{t('history.show.label')}</legend>
        <div class="hist-sheet-chips">
          {categories.map((shown) => {
            const { key: category, icon } = shown;
            const on = !ui.hidden.includes(category);

            return (
              <button type="button" class="chip hist-chip" data-action="history-chip" data-category={category} aria-pressed={on} onClick={() => actions.chip(category)}>
                <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
                <span>{categoryLabel(shown)}</span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset class="dialog-field">
        <legend>{t('history.groups.label')}</legend>
        <div class="dialog-buttons hist-sheet-all">
          <button type="button" class="dialog-button" data-action="history-all" data-all="open" onClick={() => all(true)}>
            <span class="codicon codicon-expand-all" aria-hidden="true"></span>
            <span>{t('history.expandAll.label')}</span>
          </button>
          <button type="button" class="dialog-button" data-action="history-all" data-all="close" onClick={() => all(false)}>
            <span class="codicon codicon-collapse-all" aria-hidden="true"></span>
            <span>{t('history.collapseAll.label')}</span>
          </button>
        </div>
      </fieldset>
    </ModalFrame>
  );
}

function Entry({ entry, pinned, local }: { entry: HistoryEntry; pinned: boolean; local: boolean }) {
  const classes = [
    'hist-entry',
    `cat-${entry.category}`,
    entry.tone === null ? '' : `tone-${entry.tone}`,
    entry.refused === null ? '' : 'refused',
    pinned ? 'pinned-stage' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const details = [entry.refused, entry.detail].filter((text): text is string => text !== null && text !== '');
  // The pinned state's stage entry keeps its attribution and details, named as the report it was: its headline shows in the pinned state.
  const text = pinned ? t('history.stateReport.label') : entry.text;

  return (
    <li class={classes} data-entry={entry.key}>
      <time dateTime={new Date(entry.at).toISOString()} data-tip={fullTime(entry.at)}>
        {clock(entry.at)}
      </time>
      <span class="hist-dot">
        {/* A child session's entries come as the codicon the server names for a child; the page draws its own child mark for it. */}
        {entry.icon === 'type-hierarchy-sub' ? <ChildSessionMark /> : <span class={`codicon codicon-${entry.icon}`} aria-hidden="true"></span>}
      </span>
      <div class="hist-entry-body">
        <div class="hist-text">
          <span class="hist-words">{text}</span>
          {entry.stage && !pinned ? <span class="hist-tag">{t('history.stateReport.status')}</span> : null}
          {entry.shortId === null || text.includes(entry.shortId) ? null : (
            <span class="hist-sid">
              {entry.shortId}
            </span>
          )}
          {entry.refused === null ? null : <span class="hist-mark refused-mark">{t('history.refused.status')}</span>}
        </div>
        {details.map((one) => (
          <div class="hist-detail">{one}</div>
        ))}
        {entry.lines.length === 0 ? null : (
          <ul class="hist-lines">
            {entry.lines.map((line) => (
              <li>{line}</li>
            ))}
          </ul>
        )}
        {entry.links.length === 0 ? null : (
          <div class="hist-entry-links">
            {entry.links.map((link) => (
              <Link link={link} local={local} />
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

/** A group's items. */
function Items({ items, ui, pinned, local }: { items: Item[]; ui: HistoryUi; pinned: string | null; local: boolean }) {
  const actions = HistoryActionsContext.use();

  return (
    <>
      {items.map((item) =>
        item.kind === 'day' ? (
          <li class="hist-day" key={item.key}>
            {item.text}
          </li>
        ) : item.kind === 'run' ? (
          <li class="hist-run" key={`run:${item.key}`}>
            <details data-run={item.key} open={ui.runs.includes(item.key)} onToggle={(event) => event.currentTarget.isConnected && actions.run(item.key, event.currentTarget.open)}>
              <summary>
                <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
                {t('history.stateChanges.label', { count: item.entries.length, from: clock(item.entries.at(-1)!.at), to: clock(item.entries[0]!.at) })}
              </summary>
              <ol class="hist-timeline">
                {item.entries.map((entry) => (
                  <Entry key={`entry:${entry.key}`} entry={entry} pinned={false} local={local} />
                ))}
              </ol>
            </details>
          </li>
        ) : (
          <Entry
            key={`entry:${item.entry.key}`}
            entry={item.entry}
            pinned={item.entry.stage && item.entry.stateId !== null && item.entry.stateId === pinned}
            local={local}
          />
        ),
      )}
    </>
  );
}

/**
 * The pinned state, the head of the timeline's rail: the work item's, whichever session the page shows. Now while its session is the work
 * item's latest, Last state once a newer session started or with none. Its box spans the timeline, its time and dot on the rail.
 */
function Pinned({ state, now }: { state: StateView | null; now: number }) {
  if (state === null) {
    return (
      <li class="hist-now empty" key="now">
        <div class="hist-now-card">
          <div class="hist-now-top">
            <span></span>
            <span class="hist-dot">
              <span class="codicon codicon-pulse" aria-hidden="true"></span>
            </span>
            <p class="hist-now-none">{t('history.noState.empty')}</p>
          </div>
        </div>
      </li>
    );
  }

  const label = t(state.stale === 'session' ? 'history.lastState.label' : 'history.now.label');
  const short = state.shortId ?? '';
  const age = ago(state.at, now);
  const sub =
    state.sessionId === null
      ? t('history.stateAge.status', { age })
      : state.stale === 'session' && state.endedAt != null
        ? short === ''
          ? t('history.sessionEnded.status', { time: timeAt(state.endedAt, now), age })
          : t('history.namedSessionEnded.status', { session: short, time: timeAt(state.endedAt, now), age })
        : short === ''
          ? t('history.sessionState.status', { age })
          : t('history.namedSessionState.status', { session: short, age });

  return (
    <li
      class={`hist-now${state.stale === null ? '' : ' stale'}`}
      key="now"
      data-state={state.id}
    >
      <div class="hist-now-card">
        <div class="hist-now-top">
          <time dateTime={new Date(state.at).toISOString()} data-tip={fullTime(state.at)}>
            {clock(state.at)}
          </time>
          <span class="hist-dot">
            <span class="codicon codicon-pulse" aria-hidden="true"></span>
          </span>
          <div class="hist-now-head">
            <span class="hist-now-label">{label}</span>
            <span class="hist-now-sub">{sub}</span>
          </div>
        </div>
        <h3 class="hist-now-headline">{state.headline}</h3>
      </div>
    </li>
  );
}

function GroupHead({ group }: { group: Group }) {
  const actions = HistoryActionsContext.use();
  const { section } = group;
  const filtering = group.shown < group.total;
  const facts: (string | VNode)[] = [...section.facts];

  // A closed group's last state shows bare; its tooltip names it.
  if (!group.open && group.lastState !== null) {
    facts.push(<span data-tip={t('history.lastState.label')}>{group.lastState}</span>);
  }

  if (filtering) {
    facts.push(t('history.matches.status', { shown: group.shown, total: group.total }));
  } else if (!group.open) {
    facts.push(t('history.entries.status', { count: group.total }));
  }

  return (
    <div class="hist-group-head">
      <h2>
        <button type="button" class="hist-group-toggle" data-action="history-section" data-section={section.key} aria-expanded={group.open} onClick={() => actions.section(section.key, !group.open)}>
          <span class={`codicon codicon-chevron-${group.open ? 'down' : 'right'}`} aria-hidden="true"></span>
          {section.workItemId === null ? null : <WorkItemIcon />}
          <span class="hist-group-title">{section.title}</span>
          {group.own || section.status === '' ? null : <span class={`hist-pill${section.tone === null ? '' : ` tone-${section.tone}`}`}>{section.status}</span>}
        </button>
      </h2>
      {facts.length === 0 ? null : <p class="hist-group-facts">{facts.flatMap((fact, at) => (at === 0 ? [fact] : [' · ', fact]))}</p>}
    </div>
  );
}

/** The timeline's filter box. */
function FilterBox({ ui }: { ui: HistoryUi }) {
  const actions = HistoryActionsContext.use();

  return (
    <label class="hist-filter-box">
      <span class="codicon codicon-search" aria-hidden="true"></span>
      <input
        type="search"
        class="hist-filter"
        placeholder={t('history.filter.placeholder')}
        aria-label={t('history.filter.label')}
        value={ui.query}
        autocomplete="off"
        spellcheck={false}
        onInput={(event) => actions.filter(event.currentTarget.value)}
      />
    </label>
  );
}

/**
 * The timeline's toolbar: its title, then the filter and Filters on one row at every width (the operator's decision, 2026-12-12, which
 * replaced the chips under the filter). Filters counts the types of entry hidden; on a phone (`phone`) it opens the filter sheet
 * (`renderFiltersSheet`), elsewhere a menu under it, as the Changes bar's View options opens, each with the types, Expand all and Collapse all.
 */
function Toolbar({ ui, categories, phone }: { ui: HistoryUi; categories: readonly HistoryCategory[]; phone: boolean }) {
  const actions = HistoryActionsContext.use();
  const hidden = ui.hidden.length;
  const filters = { ...filtersLook('filters-button', hidden, { label: t('common.filters.label'), name: hidden === 0 ? t('common.filters.label') : t('history.filtersHidden.label', { count: hidden }) }), action: 'history-chips', title: hidden === 0 ? t('history.filters.tip') : t('history.typesHidden.tip', { count: hidden }) };

  return (
    <div class="hist-toolbar">
      <h2 class="hist-tl-title">
        {t('history.timeline.label')}
      </h2>
      <div class="hist-filter-row">
        <FilterBox ui={ui} />
        {phone ? (
          <PopupButton {...filters} popup="dialog" open={ui.chips} onClick={() => actions.chips()} />
        ) : (
          <MenuButton as="span" anchor="hist-filters-anchor" {...filters}>
            {(close) => <FiltersMenu ui={ui} categories={categories} close={close} />}
          </MenuButton>
        )}
      </div>
    </div>
  );
}

/** Filters' menu outside the phone: a row for each type of entry, which shows or hides it at once, then Expand all, Collapse all and Reset filters, which close it. */
function FiltersMenu({ ui, categories, close }: { ui: HistoryUi; categories: readonly HistoryCategory[]; close: (refocus?: boolean) => void }) {
  const actions = HistoryActionsContext.use();
  const then = (act: () => void) => () => {
    act();
    close(true);
  };

  return (
    <div class="menu glass hist-filters-menu aligns-right" role="menu" aria-label={t('history.filters.label')}>
      <p class="menu-head">{t('history.show.menuHead')}</p>
      {categories.map((shown) => (
        <MenuRow check="box" checked={!ui.hidden.includes(shown.key)} action="history-chip" data={{ 'data-category': shown.key }} lead={<span class={`codicon codicon-${shown.icon}`} aria-hidden="true"></span>} label={categoryLabel(shown)} onClick={() => actions.chip(shown.key)} />
      ))}
      <div class="menu-separator" role="separator"></div>
      <MenuRow action="history-all" data={{ 'data-all': 'open' }} icon="expand-all" label={t('history.expandAll.label')} onClick={then(() => actions.all(true))} />
      <MenuRow action="history-all" data={{ 'data-all': 'close' }} icon="collapse-all" label={t('history.collapseAll.label')} onClick={then(() => actions.all(false))} />
      <div class="menu-separator" role="separator"></div>
      <MenuRow action="history-reset" disabled={ui.hidden.length === 0} icon="discard" label={t('common.resetFilters.label')} onClick={then(actions.resetChips)} />
    </div>
  );
}

/** What an open group with no entry shown says; Reset filters clears the filter and the chips that hide its entries. */
function GroupEmpty({ total }: { total: number }): VNode {
  const actions = HistoryActionsContext.use();

  return <p class="hist-empty">{total === 0 ? t('history.nothingRecorded.empty') : <>{t('history.noMatches.empty')} <button type="button" class="dialog-button" data-action="history-reset-all" onClick={() => (actions.filter(''), actions.resetChips())}>{t('common.resetFilters.label')}</button></>}</p>;
}

/**
 * The page's History tab: the head (key, repository, links, the title as the page's `h1`, and one line with the status or
 * waiting-on-you pill, the playbook and the summary), the timeline's toolbar (the filter and Filters), then the work items as
 * groups of one timeline, newest first, the open work item's first with the pinned state at the head of its rail. The head shows from what the
 * page holds before History loads, after a failed read and for a row with no ticket History. A folder link opens VS Code only on this computer's
 * page (`local`).
 */
export function renderHistory(open: HistoryOpen | null, state: StateView | null, now: number, head: HistoryHead, local = true, phone = false): VNode {
  const view = open?.view ?? null;
  const ui = open?.ui ?? EMPTY_HISTORY_UI;
  const pinnedId = state?.id ?? null;
  const groups = view === null ? [] : historyGroups(view, ui, head, pinnedId, now);
  const own = groups.find((group) => group.own);
  const status = own?.section.status ?? view?.status ?? head.status;
  const tone = own?.section.tone ?? view?.tone ?? null;
  const playbook = own?.section.title ?? head.playbook ?? view?.playbook ?? null;
  const key = view?.key ?? open?.key ?? head.key;
  const title = view?.title ?? head.title;
  // A pool ticket has no work item, so no state.
  const pinned = head.workItemId === null ? null : <Pinned state={state} now={now} />;
  const pill =
    head.needsYou !== null ? (
      <span class="hist-pill tone-warning hist-needs-you">
        <span class="codicon codicon-debug-pause" aria-hidden="true"></span>
        {head.needsYou}
      </span>
    ) : status === null || status === '' ? null : (
      <span class={`hist-pill${tone === null ? '' : ` tone-${tone}`}`}>
        <span class="codicon codicon-circle-filled" aria-hidden="true"></span>
        {status}
      </span>
    );

  return (
    <section class="history-view hist-body" aria-label={t('history.page.label', { ticket: key })}>
      <header class="hist-head">
        <div class="hist-head-top">
          <span class="hist-key">
            {head.sourceKind === null || head.sourceIcon === undefined ? null : <SourceLogo icon={head.sourceIcon} enabled={true} />}
            {key}
          </span>
          {view?.repo == null ? null : <span class="hist-repo">{view.repo}</span>}
          {view === null || view.links.length === 0 ? null : (
            <span class="hist-head-links">
              {view.links.map((link) => (
                <Link link={link} local={local} />
              ))}
            </span>
          )}
        </div>
        <h1>{title}</h1>
        <div class="hist-meta">
          {pill}
          {playbook === null ? null : <span class="hist-playbook">{playbook}</span>}
          {(view?.facts ?? []).map((fact) => (
            <span>{fact}</span>
          ))}
        </div>
      </header>
      {open?.error == null ? null : (
        <p class="hist-error" role="alert">
          <span class="codicon codicon-error" aria-hidden="true"></span>
          {open.error}
        </p>
      )}
      {view === null ? (
        <>
          {pinned === null ? null : <ol class="hist-timeline hist-pinned">{pinned}</ol>}
          {open === null ? (
            <EmptyPane>
              <p class="empty">{t('history.noTicket.empty')}</p>
            </EmptyPane>
          ) : open.error === null ? (
            <p class="hist-empty">{t('common.loading.status')}</p>
          ) : null}
        </>
      ) : (
        <>
          <Toolbar ui={ui} categories={open!.categories} phone={phone} />
          {own === undefined && pinned !== null ? <ol class="hist-timeline hist-pinned">{pinned}</ol> : null}
          {groups.map((group) => (
            <section class={`hist-group${group.own ? ' own' : ''}${group.open ? ' open' : ''}`} key={group.section.key} data-section={group.section.key}>
              <GroupHead group={group} />
              {group.open && group.section.prompt !== null ? (
                <div class="hist-prompt">
                  <div class="hist-prompt-label">{t('history.prompt.label')}</div>
                  <div class="hist-prompt-text">{group.section.prompt}</div>
                </div>
              ) : null}
              {group.own || group.open ? (
                <ol class="hist-timeline">
                  {group.own ? pinned : null}
                  {group.open ? <Items items={group.items} ui={ui} pinned={pinnedId} local={local} /> : null}
                </ol>
              ) : null}
              {!group.open || group.shown > 0 ? null : group.total === 0 && groups.length === 1 ? (
                <EmptyPane>
                  <p class="empty">{t('history.nothingRecorded.empty')}</p>
                </EmptyPane>
              ) : (
                <GroupEmpty total={group.total} />
              )}
            </section>
          ))}
        </>
      )}
    </section>
  );
}
