import { shownTitle } from '@volant/domain/model';
import { DEFAULT_TILE_COLOR } from '@volant/shared/list/workLook';
import { workIconShapes } from './workIcons.js';
import type { BoardTicket } from '@volant/shared/routes/extensionRoutes';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { LinkState } from '@volant/domain/contract/linkKind';
import type { InfoNotice, PageNotice, PageProject, PageRow as WirePageRow, PageRowIssue, ProjectEntry, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { autoStartOf } from '@volant/domain/settings/settings';
import type { ProjectSettings, Settings } from '@volant/domain/settings/settings';
import { stateStale } from '@volant/domain/conversation/conversation';
import { markOf, ownPrompt, turnOf } from '@volant/domain/list/group';
import { STOPPED } from '@volant/domain/transitions/sessionStop';
import { AUTO_START_OFF, NOTHING_NEW } from '@volant/domain/transitions/triage';
import { MARK_GLYPHS, MARK_TITLES } from '@volant/shared/list/marks';
import type { IconTone, Mark } from '@volant/shared/list/marks';
import { wakeText } from '@volant/shared/list/snooze';
import { linkKey, linkView, type LinkKinds } from '@volant/domain/links/linkKinds';
import { heldTexts } from '../sessions/held.js';
import { offersOn } from '../work-item-actions/workActions.js';
import type { ActionRow, WorkActions } from '../work-item-actions/workActions.js';
import { pageActions } from '../work-item-actions/pageActions.js';
import { pageOpens } from '../work-item-actions/pageOpens.js';
import type { HeldSession } from '@volant/shared/routes/controlRoutes';
import { boardTicketsOf } from './boardTickets.js';
import { noticesOf } from './notices.js';
import type { Notice } from './notices.js';
import { windowOf } from '../access/workspaces.js';
import type { RowTarget } from './rowTarget.js';
import { age, CAPS, clip, CONTROL_GLYPHS, doneBand, GROUP_EMPTY, GROUP_TITLES, linkContext, listGroups, externalRef, rowOrder, playbookText, priorityTitle, realPlaybook, rowRepo, queuedTime, rowTime, searchDescription, staleSince, startPromptText, stripeOf, ticketKey, shownKey, waitTexts, limitTexts, blockerTexts } from './rows.js';
import type { KeyLabels, RepoKeys, RowGroup } from './rows.js';
import { SESSION_ENDED_MESSAGE } from '../transitions/statusStore.js';
import type { PoolView, Snapshot, WorkItemView } from './snapshot.js';

/**
 * A row of the held sessions window: the work item's key or `No work item`, the session IDs, folder, state, idle time, memory and
 * attached terminals; an orphan is one no session of the store names.
 */
export interface HeldRow {
  session: string;
  item: string;
  workItemId: number | null;
  nativeSessionId: string;
  cwd: string;
  state: string;
  idle: string;
  memory: string;
  clients: number;
  orphan: boolean;
  /** The process has exited, whatever state the store still holds; Stop is then refused. */
  exited: boolean;
}

/** A row of the page's list (shared's `PageRow`) as this server builds it, which always carries its waiting questions and its order. */
export interface PageRow extends WirePageRow {
  questions: number;
  order: number[];
  project: string;
}

/** A piece of a row's third line. */
type RowText = PageRow['details'][number];
/** A link of a row, drawn as a badge on line 2 (`linksOf`). */
type RowLink = PageRow['links'][number];

/** A group of the page's list, with its codicon glyph. */
export interface PageListGroup {
  key: RowGroup;
  title: string;
  glyph: string;
  /** What the group says when it has no rows, or null. */
  empty: string | null;
  rows: PageRow[];
}

/**
 * One header icon: the sources of one kind. The icon is on while any of them is polled. A kind with one source toggles it on click; a kind with
 * several opens a menu with a check box per source.
 */
export interface SourceGroup {
  kind: string;
  /** The plugin's name for the kind, such as `GitHub`. */
  label: string;
  icon?: SourceIcon;
  enabled: boolean;
  /** The icon's tooltip: each source and whether it is polled, then what a click does. */
  title: string;
  sources: { name: string; enabled: boolean; project: string }[];
}

/** What the page's list header shows besides the list: the bell's notices, the source icons and what More Actions offers. */
export interface PageHeader {
  /** The bell's notices not dismissed, oldest first. */
  notices: PageNotice[];
  /** The configured sources but ad-hoc, by kind in order of first appearance, as the header's icons show them. */
  sources: SourceGroup[];
  /** The repositories in settings, in the order New session offers them, each with its project's key. */
  repos: Array<{ name: string; folder: string; project?: string }>;
  /** The schedules the New session form can run now, each with its project's key. */
  schedules: { name: string; playbook: string; project: string }[];
  /** The project's `autoStart` (`autoStartOf`), which the header's switch shows and sets. */
  autoStart: boolean;
  /** This environment's `sessions.autoStart`: off, nothing here starts by itself, and the page hides the switch unless another environment allows it. */
  autoStartAllowed: boolean;
  /** The registered harnesses, in display order, whose marks the conversation picker draws. */
  harnesses: HarnessDescriptor[];
  /** The project the page shows here, null when this environment runs none of the page's projects or settings name none. */
  project: PageProject | null;
}

/** What the server's pages and the extension read of the list, built whole from one snapshot on each change. */
export interface ReadModel extends Omit<PageHeader, 'notices' | 'project' | 'autoStartAllowed'> {
  groups: PageListGroup[];
  /**
   * The bell's notices: settings, playbook, hook and source errors, what an unconfigured Volant Code
   * folder lacks, held sessions without a work item, and the terminal holder's.
   */
  notices: Notice[];
  /** One-time notices, which go to the pages as a toast: a holder restart that went well. */
  info: InfoNotice[];
  /** The snapshot's held sessions, orphans first; absent when the holder holds none. */
  held?: HeldRow[];
  /** The extension's board cards. */
  cards: BoardTicket[];
}

/** The read model of `snapshot`: rows by group in list order, links named by `linkKinds`, each row offering those of `actions` that apply to it. */
export function readModel(snapshot: Snapshot, now: number, windows: string, linkKinds: LinkKinds, actions: WorkActions): ReadModel {
  const groups = listGroups(snapshot);
  const keys: RowGroup[] = [
    'review',
    ...(groups.blocked.length === 0 ? [] : (['blocked'] as const)),
    'progress',
    'unstarted',
    ...(groups.snoozed.length === 0 ? [] : (['snoozed'] as const)),
    'done',
  ];
  // Done is sorted newest first, so each band's rows are consecutive.
  const row = (group: RowGroup) => (entry: WorkItemView | PoolView) =>
    pageRow(snapshot, entry, group, now, windows, group === 'done' && 'status' in entry ? doneBand(entry.doneAt ?? entry.createdAt, now) : null, linkKinds, actions);

  return {
    ...noticesOf(snapshot, now),
    groups: keys.map((key) => ({ key, title: GROUP_TITLES[key], glyph: GROUP_GLYPHS[key], empty: GROUP_EMPTY[key] ?? null, rows: groups[key].map(row(key)) })),
    sources: sourceGroups(snapshot.sourceStates),
    repos: snapshot.repos,
    schedules: snapshot.schedules,
    autoStart: snapshot.autoStart,
    harnesses: snapshot.harnesses,
    ...(snapshot.held === undefined ? {} : { held: snapshot.held.map((one) => heldRow(snapshot, one, now)) }),
    cards: boardTicketsOf(snapshot),
  };
}

/**
 * The page's list: the read model's groups, each work item's row with its waiting questions as `questions` counts them (`Questions.waiting`),
 * the background session they wait in, which the row's questions open, and the first one's text, cut to `CAPS.question` characters.
 */
export function pageList(model: Pick<ReadModel, 'groups'>, snapshot: Pick<Snapshot, 'workItems'>, questions: (item: WorkItemView) => { count: number; session: string | null; text?: string | null } = () => ({ count: 0, session: null })): PageListGroup[] {
  const items = new Map(snapshot.workItems.map((item) => [item.id, item]));

  return model.groups.map((group) => ({
    ...group,
    rows: group.rows.map((row) => {
      if (row.workItemId === null) {
        return row;
      }

      const waiting = questions(items.get(row.workItemId)!);

      return { ...row, questions: waiting.count, ...(waiting.session === null ? {} : { questionSession: waiting.session }), ...(waiting.text == null ? {} : { question: clip(waiting.text, CAPS.question).text }) };
    }),
  }));
}

/**
 * The list header of a page that shows the projects `shown`, from the snapshot the read model was built from, so the header and the list agree:
 * those projects' sources, repositories and schedules, the auto-start of the first, and the project it names; the New session form asks
 * `page-folders` for its folders. The bell's notices are the environment's.
 */
export function pageHeader(
  model: Pick<PageHeader, 'harnesses'>,
  snapshot: Pick<Snapshot, 'sourceStates' | 'repos' | 'schedules'>,
  notices: PageNotice[],
  settings: Pick<Settings, 'projects' | 'sessions'>,
  shown: readonly string[],
): PageHeader {
  const first = shown[0] ?? null;

  return {
    notices,
    sources: sourceGroups(snapshot.sourceStates.filter((source) => shown.includes(source.project))),
    // A repository settings did not stamp, as one built by hand, shows in every project.
    repos: snapshot.repos.filter((repo) => repo.project === undefined || shown.includes(repo.project)).map(({ name, folder, project }) => ({ name, folder, ...(project === undefined ? {} : { project }) })),
    schedules: snapshot.schedules.filter((schedule) => shown.includes(schedule.project)),
    autoStart: autoStartOf(settings, first),
    autoStartAllowed: settings.sessions.autoStart,
    harnesses: model.harnesses,
    project: first === null ? null : pageProject(settings.projects, first),
  };
}

/**
 * Project `key` as the page names it: its key, its name, the ID of its managing environment, null when left out, and its tile's color and
 * abbreviation where set; null for a key settings do not name.
 */
export function pageProject(projects: Readonly<Record<string, ProjectSettings>>, key: string): PageProject | null {
  const project = projects[key];

  return project === undefined
    ? null
    : { key, name: project.name, managedBy: project.managedBy?.id ?? null, ...(project.color === undefined ? {} : { color: project.color }), ...(project.abbreviation === undefined ? {} : { abbreviation: project.abbreviation }) };
}

/**
 * The projects this environment runs, as every page's menu lists them: each with whether a row of it is the operator's turn, which its stripe
 * says, as a needs-you alert does (the selector's amber dot shows it for a project the page does not show), and its auto-start, which the
 * header's switch shows for several projects.
 */
export function projectCatalog(settings: Pick<Settings, 'projects' | 'sessions'>, groups: readonly PageListGroup[]): ProjectEntry[] {
  const waiting = new Set(groups.flatMap((group) => group.rows.filter((row) => row.stripe !== null).map((row) => row.project)));

  return Object.keys(settings.projects).map((key) => ({ ...pageProject(settings.projects, key)!, waiting: waiting.has(key), autoStart: autoStartOf(settings, key) }));
}

/** The groups of `groups` with only the rows of the projects `shown`. */
export function rowsOf(groups: readonly PageListGroup[], shown: readonly string[]): PageListGroup[] {
  return groups.map((group) => ({ ...group, rows: group.rows.filter((row) => shown.includes(row.project)) }));
}

/** The row listed for `target`, or null when no group lists it. */
export function listedRow(model: Pick<ReadModel, 'groups'>, target: RowTarget): PageRow | null {
  return model.groups.flatMap((group) => group.rows).find((row) => ('workItemId' in target ? row.workItemId === target.workItemId : row.workItemId === null && row.ticketId === target.ticketId)) ?? null;
}

/** The row listed for `target` as its actions see it, from the snapshot the read model was built from; null when no group lists it. */
export function actionRowOf(model: Pick<ReadModel, 'groups'>, snapshot: Pick<Snapshot, 'workItems' | 'pool' | 'repoKeys'>, target: RowTarget): ActionRow | null {
  const group = model.groups.find((one) => listedRow({ groups: [one] }, target) !== null);
  const ticket = group === undefined ? null : listedRow({ groups: [group] }, target)!.ticket;
  const item = 'workItemId' in target ? snapshot.workItems.find((one) => one.id === target.workItemId) : undefined;
  const pool = 'ticketId' in target ? snapshot.pool.find((one) => one.ticket.id === target.ticketId) : undefined;

  if (group === undefined || ticket === null) {
    return null;
  }

  return item !== undefined ? { item, ticket, labels: snapshot.repoKeys.labels } : pool === undefined ? null : { pool, ticket };
}

/** What the search box matches in a row: the work item's name, the ticket's title, key, linked pull requests and issues, playbook, group and branch. */
export function searchText(entry: Pick<WorkItemView, 'name' | 'ticket' | 'links' | 'status' | 'playbook' | 'moved' | 'worktrees'> | PoolView, group: RowGroup, snapshot: Pick<Snapshot, 'namespaces' | 'repoKeys'>, linkKinds: LinkKinds): string {
  return ['status' in entry ? (entry.name ?? '') : '', entry.ticket.title, searchDescription(entry as WorkItemView | PoolView, group, snapshot.namespaces, linkKinds, snapshot.repoKeys), 'status' in entry ? entry.worktrees.flatMap((worktree) => (worktree.branch === null ? [] : [worktree.branch])).join(' ') : ''].filter((part) => part !== '').join(' · ');
}

/** A work item row's tile and pin (`PageRow`), each left out when the work item has none. */
function lookOf(item: Pick<WorkItemView, 'icon' | 'letter' | 'color' | 'pinnedAt'>): Pick<PageRow, 'tile' | 'pinnedAt'> {
  const icon = item.icon == null ? null : workIconShapes(item.icon);
  const letter = icon === null ? (item.letter ?? null) : null;

  return {
    ...(icon === null && letter === null && item.color == null ? {} : { tile: { icon, letter, color: item.color ?? DEFAULT_TILE_COLOR } }),
    ...(item.pinnedAt == null ? {} : { pinnedAt: item.pinnedAt }),
  };
}

/** A row of `group` with the `actions` it offers. */
export function pageRow(snapshot: Snapshot, entry: WorkItemView | PoolView, group: RowGroup, now: number, windows: string, band: string | null, linkKinds: LinkKinds, actions: WorkActions): PageRow {
  const kind = snapshot.sourceStates.find((source) => source.name === entry.ticket.source)?.kind;
  const ticket = shownKey(entry.ticket, snapshot.repoKeys);
  const offered = pageActions(offersOn(actions, 'status' in entry ? { item: entry, ticket, labels: snapshot.repoKeys.labels } : { pool: entry, ticket }));
  const lines = 'status' in entry ? itemLines(entry, now, group === 'review', snapshot.repoKeys) : poolLines(entry, now);
  const report = 'status' in entry && entry.status === 'in-review' ? (entry.approval?.draft ?? null) : null;
  const playbook = playbookText(entry, snapshot.namespaces);
  const repo = rowRepo(entry, snapshot);
  const ref = externalRef(entry.ticket);
  const latest = 'status' in entry ? entry.sessions.at(-1) : undefined;

  return {
    workItemId: 'status' in entry ? entry.id : null,
    ticketId: 'status' in entry ? null : entry.ticket.id,
    project: entry.ticket.project,
    title: 'status' in entry ? shownTitle(entry, entry.ticket) : entry.ticket.title,
    ...('status' in entry && entry.name != null ? { sourceTitle: entry.ticket.title } : {}),
    ...('status' in entry ? lookOf(entry) : {}),
    priority: priorityTitle(entry.triage),
    time: lines.time,
    ticket,
    sourceKind: kind ?? entry.ticket.source,
    url: entry.ticket.url,
    ...(repo === null ? {} : { repo }),
    ...(ref === null ? {} : { ref }),
    playbook,
    ...(playbook !== '' && realPlaybook(entry) === null ? { standIn: true as const } : {}),
    links: linksOf(entry, linkKinds, snapshot.repoKeys, snapshot.linkStates ?? {}),
    returned: entry.returned,
    comment: 'status' in entry ? commentOf(entry) : null,
    mark: lines.mark,
    details: lines.details,
    ...(lines.issue === undefined ? {} : { issue: lines.issue }),
    stripe: 'status' in entry ? stripeOf(entry) : null,
    dim: lines.dim,
    actions: offered,
    main: offered.find((one) => one.group === 'main')?.label ?? null,
    opens: pageOpens('status' in entry ? windowOf(entry, windows, snapshot.repoKeys.labels) : null, report, ('status' in entry ? entry.draftFile : undefined) ?? null),
    search: searchText(entry, group, snapshot, linkKinds),
    band,
    questions: 0,
    history: { ticketId: entry.ticket.id, key: ticketKey(entry.ticket, snapshot.repoKeys.labels) },
    ...(latest === undefined ? {} : { harness: { id: latest.harness, live: latest.state !== 'ended' && latest.state !== 'failed' } }),
    order: rowOrder(entry, group),
    ...('status' in entry && entry.startElsewhere !== undefined ? { startElsewhere: entry.startElsewhere } : {}),
    ...('status' in entry && entry.onlyHere !== undefined ? { onlyHere: entry.onlyHere } : {}),
    ...('status' in entry && entry.workedIn !== undefined ? { workedIn: entry.workedIn } : {}),
    ...('status' in entry && entry.status === 'unstarted' && ownPrompt(entry) !== null ? { adhocPrompt: ownPrompt(entry)! } : {}),
    ...(!('status' in entry) && entry.playbookChoices.length > 0 ? { playbooks: entry.playbookChoices } : {}),
    ...('status' in entry ? itemFacts(entry) : {}),
  };
}

/** What a work item's row card adds: its newest worktree's branch, its latest session's model and effort, and when it started and was made. */
function itemFacts(item: WorkItemView): Pick<PageRow, 'branch' | 'model' | 'effort' | 'startedAt' | 'createdAt'> {
  const branch = item.worktrees[0]?.branch ?? null;
  const latest = item.sessions.at(-1);
  const requested = latest?.requested;
  const model = latest?.launched ?? (typeof requested === 'object' && requested !== null && 'id' in requested ? requested.id : null);
  const effort = latest?.effort ?? null;

  return {
    ...(branch === null ? {} : { branch }),
    ...(model == null ? {} : { model }),
    ...(effort === null ? {} : { effort }),
    ...(item.runStartedAt === null ? {} : { startedAt: item.runStartedAt }),
    createdAt: item.createdAt,
  };
}

function heldRow(snapshot: Snapshot, one: HeldSession, now: number): HeldRow {
  const { item, nativeSessionId, idle, memory } = heldTexts(one, now);
  const owner = one.workItemId === null ? undefined : snapshot.workItems.find((entry) => entry.id === one.workItemId);
  const parentId = owner?.sessions.find((session) => session.id === one.session)?.parentId ?? null;
  const parent = parentId === null ? undefined : owner?.sessions.find((session) => session.id === parentId);

  // The page names the work item by its key and title; `server.js holder list` keeps the key alone.
  return { session: one.session, item: owner === undefined ? item : `${item} · ${shownTitle(owner, owner.ticket)}`, workItemId: one.workItemId, nativeSessionId, cwd: one.cwd, state: one.state, idle, memory, clients: one.clients, orphan: one.orphan, exited: one.exitedAt !== null, ...(parent === undefined ? {} : { parent: { id: parent.id, name: `session ${parent.shortId ?? parent.id}` } }) };
}

export function sourceGroups(states: Snapshot['sourceStates']): SourceGroup[] {
  const kinds = [...new Set(states.map((state) => state.kind))];

  return kinds.map((kind) => {
    const sources = states.filter((state) => state.kind === kind).map(({ name, enabled, lookup, project }) => ({ name, enabled, ...(lookup === true ? { lookup } : {}), project }));
    const first = states.find((state) => state.kind === kind)!;
    const title = sources.map((source) => `${source.name}: ${source.enabled ? 'on' : 'off'}`).join('\n');

    return { kind, label: first.label, ...(first.icon === undefined ? {} : { icon: first.icon }), enabled: sources.some((source) => source.enabled), title, sources };
  });
}

type RowLines = Pick<PageRow, 'time' | 'mark' | 'details' | 'issue' | 'dim'>;

/** The codicon glyph for `warning`, shown on blocked work items that need the operator's attention. */
const WARNING_GLYPH = '\u{ea6c}';

/** Routine stop reasons that pause a work item calmly rather than alerting with a warning icon. */
const ROUTINE_STOPS: ReadonlySet<string> = new Set([SESSION_ENDED_MESSAGE, STOPPED, NOTHING_NEW, AUTO_START_OFF]);

/** The work item's active error or warning and its severity tier, or null when it has neither. */
function itemIssue(item: WorkItemView): PageRowIssue | null {
  // Done preserves an earlier error in the store, so only an intentional done warning remains active.
  const notes = (item.status === 'done' ? [item.warning] : [item.error, item.warning]).filter((note): note is string => note !== null);

  if (notes.length === 0) {
    return null;
  }

  const tone: IconTone = item.status === 'failed' ? 'error' : item.warning === null && item.error !== null && ROUTINE_STOPS.has(item.error) ? 'muted' : 'attention';

  return { tone, text: notes.join('\n') };
}

/** Line 3's mark with its severity icon, tone and full tooltip when the work item has an error or warning. */
export function itemMark(item: WorkItemView): PageRow['mark'] {
  const kind = markOf(item);
  const issue = itemIssue(item);

  if (kind === null) {
    return null;
  }

  if (kind === 'failed' || issue?.tone === 'error') {
    return {
      kind,
      glyph: MARK_GLYPHS.failed,
      ...(kind === 'failed' ? {} : { icon: 'error', tone: 'error' as const }),
      title: issue?.text ?? MARK_TITLES.failed,
    };
  }

  if (kind === 'blocked') {
    // A turn that ended without a done report, or a session work item whose session ended while its question card waited, blocks with neither
    // error nor warning, a routine stop.
    if (issue === null || issue.tone === 'muted') {
      return { kind, glyph: MARK_GLYPHS.blocked, title: issue?.text ?? MARK_TITLES.blocked, tone: 'muted' };
    }

    return { kind, glyph: WARNING_GLYPH, icon: 'warning', title: issue.text, tone: 'attention' };
  }

  if (issue?.tone === 'attention') {
    return { kind, glyph: WARNING_GLYPH, icon: 'warning', title: `${MARK_TITLES[kind]}\n${issue.text}`, tone: 'attention' };
  }

  return { kind, glyph: MARK_GLYPHS[kind], title: issue === null ? MARK_TITLES[kind] : `${MARK_TITLES[kind]}\n${issue.text}` };
}

/** A work item's line 1 time and line 3; a row in Ready for review, `review`, is dimmed on the agent's turn. */
function itemLines(item: WorkItemView, now: number, review: boolean, keys: RepoKeys): RowLines {
  const kind = markOf(item);
  const turn = item.ticket.snoozed ? null : turnOf(item);
  const issue = itemIssue(item);
  const details: RowText[] =
    item.status === 'failed'
      ? orMarkTitle(kind, issue === null ? [] : [clipped(issue.text, CAPS.note, null)])
      : kind === null
        ? [
            ...blockerTexts(item.ticket, item.status).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
            ...wake(item.ticket),
            ...(issue === null ? [] : [clipped(issue.text, CAPS.note, null)]),
          ]
        : orMarkTitle(kind, [
            ...[...startPromptText(item), ...limitTexts(item, now), ...waitTexts(item)].map(({ text, title }) => ({ text, title, tone: null })),
            ...blockerTexts(item.ticket, item.status).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
            ...wake(item.ticket),
            ...(kind === 'question' || kind === 'permission' ? [] : progress(item, now)),
          ]);

  return {
    time: rowTime(item, now),
    mark: itemMark(item),
    details,
    ...(issue === null ? {} : { issue }),
    dim: review && turn === 'agent',
  };
}

/** Line 3 with nothing but the mark names the mark in words, so the icon is never alone. */
function orMarkTitle(kind: Mark | null, details: RowText[]): RowText[] {
  return kind !== null && details.length === 0 ? [{ text: MARK_TITLES[kind], title: null, tone: null }] : details;
}

function poolLines(entry: PoolView, now: number): RowLines {
  const { ticket, triage } = entry;
  const triaging = triage !== null && triage.endedAt === null;
  const error = !triaging && triage?.error != null ? triage.error : null;
  const mark: PageRow['mark'] = triaging
    ? { kind: 'triaging', glyph: MARK_GLYPHS.triaging, title: MARK_TITLES.triaging }
    : error === null
      ? null
      : { kind: 'failed', glyph: MARK_GLYPHS.failed, title: error };

  return {
    time: queuedTime(ticket.arrivedAt === null ? null : { since: ticket.arrivedAt, label: 'In the pool since' }, null, now),
    mark,
    details: orMarkTitle(mark?.kind ?? null, [
      ...blockerTexts(ticket, null).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
      ...wake(ticket),
      ...(error === null ? [] : [clipped(error, CAPS.note, null)]),
    ]),
    dim: false,
  };
}

/**
 * The ticket's links in the order reported, mentioned ones last, each once by its link kind's canonical key, named by its pull request or issue
 * number when it has one.
 */
function linksOf(entry: WorkItemView | PoolView, kinds: LinkKinds, keys: RepoKeys, states: Readonly<Record<string, LinkState>>): RowLink[] {
  const seen = new Set<string>([linkKey(kinds, entry.ticket.url)]);
  const ordered = [...entry.links.filter((link) => !link.mentioned), ...entry.links.filter((link) => link.mentioned)];

  return ordered.flatMap((link): RowLink[] => {
    const key = linkKey(kinds, link.target);

    if (seen.has(key)) {
      return [];
    }

    seen.add(key);

    const state = states[key];
    const view = linkView(kinds, link.target, { ...linkContext(entry.ticket, keys, link.label), ...(state === undefined ? {} : { state }) });

    return [{ label: view.rowLabel, url: link.target, kind: view.kind, badge: view.badge, glyph: view.glyph, ...(view.icon === undefined ? {} : { icon: view.icon }), color: view.color, ...(state === undefined ? {} : { state }), mentioned: link.mentioned }];
  });
}

function clipped(text: string, max: number, tone: RowText['tone'] = null): RowText {
  const { text: shown, full } = clip(text, max);

  return { text: shown, title: full, tone };
}

/** A snoozed row's wake time, unless the snooze is indefinite. */
function wake(ticket: { snoozed: boolean; snoozedUntil: number | null }): RowText[] {
  return ticket.snoozed && ticket.snoozedUntil !== null ? [{ text: `Snoozed until ${wakeText(ticket.snoozedUntil)}`, title: null, tone: null }] : [];
}

/** Line 2's comment icon: each comment under its time, oldest first. */
function commentOf(item: WorkItemView): PageRow['comment'] {
  return item.comments.length === 0 ? null : { glyph: CONTROL_GLYPHS.comment, title: item.comments.map((comment) => `${wakeText(comment.at)}\n${comment.text}`).join('\n\n') };
}

/**
 * The approval summary, else the state's headline, each with its age, for line 3. A state from a session before the work item's latest
 * is dimmed, and its tooltip names it the last state.
 */
function progress(item: WorkItemView, now: number): RowText[] {
  const summary = item.status === 'in-review' ? (item.approval?.summary ?? null) : null;
  const state = item.state;

  if (summary !== null) {
    const whole = summary.charAt(0).toUpperCase() + summary.slice(1);
    const { text, full } = clip(whole, CAPS.approval);

    // The summary only when it was cut, so the tooltip never repeats it.
    const lines = [full, state === null ? null : `Last state: ${state.headline}`].filter((line) => line !== null);

    return [{ text: `${text} · ${age(item.statusAt, now)}`, title: lines.length === 0 ? null : lines.join('\n'), tone: null }];
  }

  const stale = staleSince(item, now);
  const staleTitle = stale === null ? null : `No state for ${age(stale, now)}`;

  if (state === null) {
    return stale === null ? [] : [{ text: `No state · ${age(stale, now)}`, title: staleTitle, tone: 'warning' }];
  }

  const old = stateStale(state, item.sessions.at(-1)?.id ?? null);
  const { text, full } = clip(state.headline, CAPS.state);
  const title = staleTitle ?? (old === 'session' ? `Last state: ${state.headline}` : full);

  return [{ text: `${text} · ${age(state.at, now)}`, title, tone: stale !== null ? 'warning' : old === null ? null : 'dim' }];
}

/** Each group's glyph: bell, eye, play-circle, inbox, pass and clockface. */
const GROUP_GLYPHS: Record<RowGroup, string> = { blocked: '\u{eaa2}', review: '\u{ea70}', progress: '\u{eba6}', unstarted: '\u{eb09}', done: '\u{eba4}', snoozed: '\u{ec75}' };
