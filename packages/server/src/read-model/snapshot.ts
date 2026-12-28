import { openReview } from '@volant/domain/list/group';
import type { LinkReport } from '../link/linkSender.js';
import type { HarnessDeclarations, HarnessSessionView } from '@volant/domain/contract/harness';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import type { Approval, Comment, Link, Harness, QueueWait, Session, Ticket, Triage, WorkItem, Worktree } from '@volant/domain/model';
import type { ConversationState } from '@volant/domain/conversation/conversation';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { RepoEntry, Settings } from '@volant/domain/settings/settings';
import { autoStartOf, manages as managesProject, soleProject } from '@volant/domain/settings/settings';
import type { Store } from '../db/store.js';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { LinkState, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
/**
 * The snapshot every window and the read model are built from: a pure projection of the store and the runtime's
 * inputs, so the server can build it in a worker thread with its own read-only connection and keep its main thread free.
 */
import { builtInSource, isSession } from '@volant/domain/sources/builtInSources';
import { effectiveFocus } from '@volant/domain/transitions/focus';
import { defaultRepository, ticketRepository } from '@volant/domain/git/repo';
import type { TicketRepository } from '@volant/domain/git/repo';
import { itemHarness, queueWaits } from '@volant/domain/transitions/starts';
import { playbookChoices, taskPlaybook } from '@volant/domain/settings/playbook';
import { runAs } from '@volant/domain/transitions/sessionStart';
import type { ModelPreference } from '@volant/shared/models';
import { queueRecords } from '../transitions/startsStore.js';
import { draftFile } from '../work-item-actions/pageOpens.js';
import { reopenRefusal } from '@volant/domain/transitions/workItemCommands';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import type { HeldSession } from '@volant/shared/routes/controlRoutes';
import type { HolderState } from '../sessions/held.js';
import type { UpdateNotice } from '../updates/updates.js';
import type { PluginNotice } from '../plugins/pluginHost.js';
import { doneSince } from './rows.js';
import type { KeyLabels, RepoKeys } from './rows.js';

/** What the runtime holds in memory that a snapshot shows; structured-cloneable, so a worker can take it as one message. */
export interface SnapshotInputs {
  settings: Settings;
  /** The projects this environment runs and another environment manages, with their pairings and waiting notices. */
  link?: LinkReport[];
  playbooks: Array<[string, Playbook]>;
  settingsError: string | null;
  playbookErrors: Array<{ name: string; error: string }>;
  /** Sources the operator turned on. */
  enabled: string[];
  /** Sources being polled. */
  sources: string[];
  /** The sources being read that look up one ticket, so another environment's page may start their tickets here. */
  lookups?: string[];
  /** This environment's ID; left out, it manages the project. */
  environment?: string;
  held: HeldSession[];
  /** The terminal holder's build and restart; null with no holder connected and no restart. */
  holder: HolderState | null;
  /** The pids the resume guard last found per session. */
  guarded: Array<[string, number[]]>;
  /** The ended sessions the server is resuming now, which Stop ends. */
  resuming: string[];
  nodeError: string | null;
  hookErrors: Record<string, string | null>;
  sourceErrors: Record<string, string>;
  /** Each `repos` entry's real folder by name, for the entries whose folder exists (`ticketRepository`). */
  repoFolders?: Record<string, string>;
  /** Each source kind's plugin label. */
  kinds: Record<string, { label: string; icon?: SourceIcon }>;
  /** The registered source kinds' key labels (`keyLabelsOf`). */
  keyLabels: KeyLabels;
  /** The registered harnesses, in display order. */
  harnesses: HarnessDescriptor[];
  /** Why a queued start in each harness that is not Ready waits, by harness ID. */
  harnessWaits: Record<string, string>;
  /** Each registered harness's status by ID. */
  harnessStatuses: Record<string, HarnessStatus>;
  now: number;
  configDir: string;
  /** Each shown pull request's and issue's state on its host, by its link's canonical key, as last read; absent where none is read. */
  linkStates?: Array<[string, LinkState]>;
  /** The newer version of Volant Code to install or restart onto; null with none. */
  update?: UpdateNotice | null;
  /** The plugins' notices in the bell. */
  pluginNotices?: PluginNotice[];
}

/** A session as rows and the read model show it, with its harness's view of it. */
export type ShownSession = Session & { view: HarnessSessionView };

/** What another environment needs to start a work item's ticket: the source by name and kind, the ticket, and the playbook its row shows. */
export interface StartElsewhere {
  source: string;
  kind: string;
  sourceKey: string;
  url: string;
  shown: string | null;
}

export interface WorkItemView extends WorkItem {
  ticket: Ticket;
  /** The approval its session reported, or null. */
  approval: Approval | null;
  /** The file of an awaiting approval's draft that names an artifact (`draftFile`), which Open report opens when the artifact is gone. */
  draftFile?: string;
  /** The work item's newest state, which line 3 of its row shows; null with none. */
  state: ConversationState | null;
  /** The latest triage, which may still be running. */
  triage: Triage | null;
  /** The URL an item window opens: the latest successful triage's focus, else the ticket's URL. */
  focus: string | null;
  sessions: ShownSession[];
  /** Its ticket's worktrees, newest link first, whether or not their folders exist. */
  worktrees: Worktree[];
  links: Link[];
  /** The operator's comments, oldest first. */
  comments: Comment[];
  /** Earlier started work items for the same ticket with the same playbook or one it is a return of; above 0 the list marks the work item Returned. */
  returned: number;
  /** The ad-hoc work item an earlier server moved onto this ticket: its first work item, because an ad-hoc ticket has one. */
  moved: boolean;
  /** It is a session work item (`isSession`). */
  session: boolean;
  /** The playbook's `approvalSends`: Approve sends the work. */
  approvalSends: boolean;
  /** A session's first message to another environment waits for the operator's Allow (`messageApprovals`); absent otherwise. */
  asksApproval?: true;
  /** What keeps a queued work item from starting; empty for every other status. */
  waits: QueueWait[];
  /** The operator can reopen it. */
  reopenable: boolean;
  /** The playbooks a start of an `unstarted` work item may choose, its own among them; empty otherwise. */
  playbookChoices: string[];
  /** What another environment needs to start it (`PageRow.startElsewhere`); left out where it cannot start elsewhere. */
  startElsewhere?: StartElsewhere;
  /** Why its ticket starts only here (`PageRow.onlyHere`); left out otherwise. */
  onlyHere?: string;
  /** The environment its ticket was last worked in, by ID, when that is another one; left out otherwise. */
  workedIn?: string;
  /** Each registered harness's label by ID, for the texts that name a harness. */
  harnessLabels: Readonly<Record<string, string>>;
  /** Each registered harness's status by ID, which decides the harnesses its actions offer. */
  harnessStatuses: Readonly<Record<string, HarnessStatus>>;
  /** The latest session's harness, else the one its next session starts in. */
  latestHarness: Harness;
  /** Who continues its latest session after a usage limit that session's CLI waits for itself (`HarnessSessionView.limitContinues`). */
  limitContinues: string | null;
  /** The pids that last kept the latest session, an ended Code Mode session, from resuming, which Stop ends; absent otherwise. */
  leftovers?: number[];
  /** The server is resuming the latest session, an ended one, which Stop ends; absent otherwise. */
  resuming?: true;
  /** The repository its work is in (`ticketRepository`), which line 2 names; null when not known. */
  repository: TicketRepository | null;
}

/** A pool ticket the operator may pick, with its pool triage. */
export interface PoolView {
  ticket: Ticket;
  triage: Triage | null;
  /** The URL a click on its row opens. */
  focus: string | null;
  /** The ticket's links, such as a GitHub issue its thread names. */
  links: Link[];
  /** Started done work items for the ticket with the latest triage's playbook or one it is a return of; above 0 the list marks it Returned. */
  returned: number;
  /** The playbooks a pick may choose, the triage's among them. */
  playbookChoices: string[];
  /** What each of `playbookChoices` runs with (`runAs`), by name. */
  runAs?: Record<string, ModelPreference>;
  /** The repository its work would be in (`ticketRepository`), which line 2 names; null when not known. */
  repository: TicketRepository | null;
}

/** Everything a window and the read model show, sent whole on each change. */
export interface Snapshot {
  workItems: WorkItemView[];
  /** Oldest first by the source's sort time; the list orders it with the unstarted work items. */
  pool: PoolView[];
  playbooks: { name: string; description: string }[];
  /** The repositories in settings, which New session offers in this order. */
  repos: RepoEntry[];
  /** The schedules Run now offers, in settings order. */
  schedules: { name: string; playbook: string; project: string }[];
  /** Whether the project's work from triage or a schedule queues by itself (`autoStartOf`). */
  autoStart: boolean;
  /** Sources being polled. */
  sources: string[];
  /** The registered harnesses, in display order. */
  harnesses: HarnessDescriptor[];
  /** Every configured source but ad-hoc with its plugin, for the operator's source filter. */
  sourceStates: { name: string; project: string; kind: string; label: string; icon?: SourceIcon; enabled: boolean; lookup?: boolean }[];
  /** Each configured source's playbook namespace, which names a triage in progress, such as `dev:triage`. */
  namespaces: Record<string, string>;
  /** The folder holding settings.json. */
  configDir: string;
  /** The projects this environment runs and another environment manages, with their pairings and waiting notices; absent with none. */
  link?: LinkReport[];
  errors: { settings: string | null; playbooks: string[]; hooks: string | null; sources: Record<string, string> };
  /** How rows shorten other repositories' keys. */
  repoKeys: RepoKeys;
  /** Each repository Volant Code knows, `owner/name`, by the name rows show for it (`repoNamesOf`). */
  repoNames: Record<string, string>;
  /** The terminal holder's sessions joined with the store, orphans first; absent when it holds none. */
  held?: HeldSession[];
  /** The terminal holder's build against the installed one, and its last restart; absent with no holder connected and no restart. */
  holder?: HolderState;
  /** Linked pull requests' and issues' states by their link's canonical key; absent with none read. */
  linkStates?: Record<string, LinkState>;
  /** The newer version of Volant Code to install or restart onto; absent with none. */
  update?: UpdateNotice;
  /** The plugins' notices in the bell; absent with none. */
  pluginNotices?: PluginNotice[];
}


/**
 * Each source's key label and default repository and label, and each other repository's short name: its label, else its name when no other
 * owner shares it.
 */
export function repoKeysOf(settings: Settings, stored: Readonly<Record<string, readonly string[]>>, keyLabels: KeyLabels): RepoKeys {
  const labels: Record<string, string> = {};

  for (const source of Object.values(settings.sources)) {
    for (const { repository, label } of source.identity?.labels ?? []) {
      labels[repository] = label;
    }
  }

  const repos = [...new Set([...Object.keys(labels), ...Object.values(stored).flat()])];
  const nameOf = (repo: string) => repo.slice(repo.indexOf('/') + 1);
  const count = (name: string) => repos.filter((repo) => nameOf(repo) === name).length;
  const prefixes = Object.fromEntries(repos.flatMap((repo) => (labels[repo] !== undefined ? [[repo, labels[repo]]] : count(nameOf(repo)) === 1 ? [[repo, nameOf(repo)]] : [])));

  return { labels: keyLabels, defaultRepositories: Object.fromEntries(Object.entries(settings.sources).map(([name, source]) => [name, defaultRepository(source)])), prefixes };
}


/**
 * Each repository Volant Code knows, by the name rows show for it: its name without its owner, or `owner/name` where another known repository
 * has the same name. It knows the `repos` entries, the stored tickets' repositories, and each source's default and labeled repositories.
 */
export function repoNamesOf(settings: Pick<Settings, 'repos' | 'sources'>, stored: Readonly<Record<string, readonly string[]>>): Record<string, string> {
  const declared = Object.values(settings.sources).flatMap((source) => [defaultRepository(source), ...(source.identity?.labels ?? []).map((label) => label.repository)]);
  const repos = [...new Set([...settings.repos.map((entry) => entry.name), ...Object.values(stored).flat(), ...declared])].filter((repo) => repo !== '');
  const nameOf = (repo: string) => repo.slice(repo.lastIndexOf('/') + 1);
  const count = new Map<string, number>();

  for (const repo of repos) {
    count.set(nameOf(repo), (count.get(nameOf(repo)) ?? 0) + 1);
  }

  return Object.fromEntries(repos.map((repo) => [repo, count.get(nameOf(repo))! > 1 ? repo : nameOf(repo)]));
}

/** A session as the page gets it: without its last process tree or its harness's record, which only the server and its harness read. */
function shown({ lastTree: _lastTree, harnessRecord: _record, ...session }: Session): Omit<Session, 'lastTree' | 'harnessRecord'> {
  return session;
}

/**
 * The views of `items` and the pool entries of `pool` as the snapshot shows them, each record they read loaded once for all of them;
 * the list's search further back builds older Done rows with it too.
 */
export function workItemViews(store: Store, inputs: SnapshotInputs, harnesses: HarnessDeclarations, items: readonly WorkItem[], pool: readonly Ticket[] = [], defect?: (reason: string) => void): { views: WorkItemView[]; pool: PoolView[] } {
  const { settings } = inputs;
  const own = inputs.environment;
  /** Whether this environment manages the ticket's project. */
  const manages = (ticket: Ticket): boolean => own === undefined || managesProject(settings.projects, ticket.project, own);
  const lookups = new Set(inputs.lookups ?? []);
  /**
   * Only the managing environment's work item that never had a session, waiting for Start, of a ticket assigned with an assignment key and not
   * snoozed, whose source looks up one ticket, can start in another environment (docs/multi-environment.md § Starting a ticket in another environment).
   */
  const startElsewhere = (item: WorkItem, ticket: Ticket, sessionCount: number): StartElsewhere | null =>
    manages(ticket) && item.status === 'unstarted' && sessionCount === 0 && ticket.assigned && !ticket.snoozed && ticket.keyed === true && lookups.has(ticket.source) && settings.sources[ticket.source] !== undefined
      ? { source: ticket.source, kind: settings.sources[ticket.source]!.kind, sourceKey: ticket.sourceKey, url: ticket.url, shown: item.playbook }
      : null;
  /** Whether this environment is named as the ticket's project's manager, so a second environment may run it and a row says why it starts only here. */
  const namedManager = (ticket: Ticket): boolean => own !== undefined && settings.projects[ticket.project]?.managedBy?.id === own;
  /** Why a managing environment's unstarted work item's ticket cannot start elsewhere, the first reason that applies; null where it can or the question does not arise. */
  const onlyHere = (item: WorkItem, ticket: Ticket, sessionCount: number): string | null =>
    !namedManager(ticket) || item.status !== 'unstarted'
      ? null
      : ticket.snoozed
        ? 'It is snoozed'
        : !ticket.assigned
          ? 'It is not assigned to you'
          : sessionCount > 0
            ? 'It already had a session'
            : ticket.keyed !== true || !lookups.has(ticket.source) || settings.sources[ticket.source] === undefined
              ? 'Its source cannot start it elsewhere'
              : null;
  const workedIn = (ticket: Ticket): string | null => {
    const worked = own === undefined || !manages(ticket) ? null : store.link.ticketWork(ticket.id);

    return worked === null || worked === own ? null : worked;
  };
  const playbooks = new Map(inputs.playbooks);
  const guarded = new Map(inputs.guarded);
  const resuming = new Set(inputs.resuming);
  const harnessLabels = Object.fromEntries(inputs.harnesses.map(({ id, label }) => [id, label]));
  const ids = items.map((item) => item.id);
  const records = store.work.listRecords(ids, [...new Set([...items.map((item) => item.ticketId), ...pool.map((ticket) => ticket.id)])]);
  const tickets = new Map(records.tickets.map((ticket) => [ticket.id, ticket]));
  const ticketItems = groupBy(records.ticketItems, (item) => item.ticketId);
  const started = store.sessions.startedAmong(records.ticketItems.map((item) => item.id));
  const sessions = groupBy(store.sessions.sessionsAmong(ids), (session) => session.workItemId);
  const states = new Map(store.conversations.workItemStatesAmong(ids).map((state) => [state.workItemId, state]));
  const triages = groupBy(records.triages, (triage) => triage.workItemId);
  const poolTriages = groupBy(records.triages.filter((triage) => triage.workItemId === null), (triage) => triage.ticketId);
  // `listRecords` reads them by ID; a ticket's list is newest link first.
  const worktrees = groupBy([...records.worktrees].sort((a, b) => b.linkedAt - a.linkedAt || b.id - a.id), (worktree) => worktree.ticketId);
  const links = groupBy(records.links, (link) => link.ticketId);
  const comments = groupBy(records.comments, (comment) => comment.workItemId);
  const approvals = new Map(records.approvals.map((approval) => [approval.workItemId, approval]));
  const asking = store.approvals.workItemsAsking();
  const leftoversOf = (latest: Session | undefined): { leftovers?: number[] } => {
    const pids = latest === undefined ? undefined : guarded.get(latest.id);

    return pids === undefined || latest?.state !== 'ended' || (latest.lastTree?.length ?? 0) === 0 ? {} : { leftovers: pids };
  };
  // Returned counts earlier work items with the same playbook, or one it is a return of, that started a session.
  const returned = (others: WorkItem[], playbook: string | null, ticket: Ticket) => {
    // A schedule's runs repeat by design, so they are not returns.
    if (playbook === null || builtInSource(ticket.source)?.scheduledRuns === true) {
      return 0;
    }

    const counted = new Set([playbook, ...(taskPlaybook(playbooks, playbook)?.returnOf ?? [])]);

    return others.filter((item) => item.playbook !== null && counted.has(item.playbook) && started.has(item.id)).length;
  };
  const queue = queueRecords(store, settings.sessions.concurrency, playbooks, inputs.harnessWaits);
  const view = (item: WorkItem): WorkItemView => {
    const ticket = tickets.get(item.ticketId)!;
    const own = triages.get(item.id) ?? [];
    const stored = sessions.get(item.id) ?? [];
    const siblings = ticketItems.get(item.ticketId) ?? [];
    const harness = stored.at(-1)?.harness ?? itemHarness(settings, playbooks, item);
    const sessionViews = stored.map((session) => ({ ...shown(session), view: sessionViewOf(harnesses, session, defect) }));
    const approval = approvals.get(item.id) ?? null;
    const draft = openReview(item, approval) ? (approval?.draft ?? null) : null;
    const file = draft === null ? null : draftFile(draft, draft.startsWith('@') ? store.conversations.artifacts(item.id) : []);

    return {
      ...item,
      ticket,
      approval,
      ...(file === null ? {} : { draftFile: file }),
      triage: own.at(-1) ?? null,
      state: states.get(item.id) ?? null,
      focus: effectiveFocus(own, ticket.url),
      sessions: sessionViews,
      ...leftoversOf(stored.at(-1)),
      ...(stored.at(-1)?.state === 'ended' && resuming.has(stored.at(-1)!.id) ? { resuming: true as const } : {}),
      worktrees: worktrees.get(item.ticketId) ?? [],
      links: links.get(item.ticketId) ?? [],
      comments: comments.get(item.id) ?? [],
      returned: returned(siblings.filter((other) => other.id < item.id), item.playbook, ticket),
      moved: ticket.adhocKey !== null && siblings[0]?.id === item.id,
      session: isSession(item, ticket),
      approvalSends: taskPlaybook(playbooks, item.playbook)?.approvalSends === true,
      ...(asking.has(item.id) ? { asksApproval: true as const } : {}),
      waits: item.status === 'queued' ? queueWaits(queue, { ...item, ticket, harness: itemHarness(settings, playbooks, item), approved: approval?.approved === true }, inputs.now) : [],
      reopenable: reopenRefusal(item, siblings, ticket) === null,
      playbookChoices: item.status === 'unstarted' ? playbookChoices(item.playbook, ticket.source, ticket.project, playbooks) : [],
      ...((elsewhere) => (elsewhere === null ? {} : { startElsewhere: elsewhere }))(startElsewhere(item, ticket, stored.length)),
      ...((why) => (why === null ? {} : { onlyHere: why }))(onlyHere(item, ticket, stored.length)),
      ...((worked) => (worked === null ? {} : { workedIn: worked }))(workedIn(ticket)),
      harnessLabels,
      harnessStatuses: inputs.harnessStatuses,
      latestHarness: harness,
      limitContinues: sessionViews.at(-1)?.view.limitContinues ?? null,
      repository: ticketRepository(settings, ticket, inputs.repoFolders),
    };
  };

  return {
    views: items.map(view),
    pool: pool.map((ticket) => {
      const triagesOf = poolTriages.get(ticket.id) ?? [];
      const triage = triagesOf.at(-1) ?? null;
      const choices = playbookChoices(triage?.playbook ?? null, ticket.source, ticket.project, playbooks);

      return { ticket, triage, focus: effectiveFocus(triagesOf, ticket.url), links: links.get(ticket.id) ?? [], returned: returned(ticketItems.get(ticket.id) ?? [], triage?.playbook ?? null, ticket), playbookChoices: choices, runAs: Object.fromEntries(choices.map((name) => [name, runAs(settings, taskPlaybook(playbooks, name))])), repository: ticketRepository(settings, ticket, inputs.repoFolders) };
    }),
  };
}

function groupBy<T, K>(values: readonly T[], key: (value: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();

  for (const value of values) {
    groups.set(key(value), [...(groups.get(key(value)) ?? []), value]);
  }

  return groups;
}

/**
 * The snapshot of `store` and `inputs`, with each session as its harness among `harnesses` shows it; `defect` hears why a harness's view of
 * a session does not match its declared modes.
 */
export function buildSnapshot(store: Store, inputs: SnapshotInputs, harnesses: HarnessDeclarations, defect?: (reason: string) => void): Snapshot {
  const { settings, settingsError, playbookErrors } = inputs;
  const playbooks = new Map(inputs.playbooks);
  const enabled = new Set(inputs.enabled);
  const sources = new Set(inputs.sources);
  const items = store.work.workItems(doneSince(inputs.now));
  // Every work item not done is read, so a pool ticket with one shows as that work item instead.
  const open = new Set(items.filter((item) => item.status !== 'done').map((item) => item.ticketId));
  // A disabled source's pool is not read, so its tickets are not shown; an environment that does not manage the project has no pool or schedules.
  const own = inputs.environment;
  const manages = (project: string | null): boolean => own === undefined || managesProject(settings.projects, project, own);
  const shown = soleProject(settings.projects);
  const views = workItemViews(store, inputs, harnesses, items, store.work.poolTickets().filter((ticket) => manages(ticket.project) && sources.has(ticket.source) && !open.has(ticket.id)), defect);
  const held = inputs.held;
  const stored = store.work.reposBySource();

  return {
    workItems: views.views,
    pool: views.pool,
    playbooks: [...playbooks.values()].filter((playbook) => playbook.kind === 'task').map(({ name, description }) => ({ name, description })),
    repos: settings.repos.map(({ name, folder, project }) => ({ name, folder, ...(project === undefined ? {} : { project }) })),
    schedules: Object.entries(settings.schedules).filter(([, schedule]) => manages(schedule.project)).map(([name, schedule]) => ({ name, playbook: schedule.playbook, project: schedule.project })),
    autoStart: autoStartOf(settings, shown, (key) => store.pageState.autoStart(key)),
    sources: [...sources],
    harnesses: inputs.harnesses,
    sourceStates: Object.entries(settings.sources).map(([name, source]) => ({ name, project: source.project, kind: source.kind, label: inputs.kinds[source.kind]?.label ?? source.kind, ...(inputs.kinds[source.kind]?.icon === undefined ? {} : { icon: inputs.kinds[source.kind]!.icon }), enabled: enabled.has(name), ...(inputs.lookups?.includes(name) === true ? { lookup: true } : {}) })),
    namespaces: Object.fromEntries(Object.entries(settings.sources).map(([name, source]) => [name, source.namespace])),
    configDir: inputs.configDir,
    ...(inputs.link === undefined || inputs.link.length === 0 ? {} : { link: inputs.link }),
    errors: {
      settings: settingsError,
      playbooks: playbookErrors.map((entry) => `${entry.name}: ${entry.error}`),
      hooks: [inputs.nodeError, ...inputs.harnesses.map(({ id }) => inputs.hookErrors[id] ?? null)].filter((error) => error !== null).join(' ') || null,
      sources: { ...inputs.sourceErrors },
    },
    repoKeys: repoKeysOf(settings, stored, inputs.keyLabels),
    repoNames: repoNamesOf(settings, stored),
    ...(held.length > 0 ? { held } : {}),
    ...(inputs.holder === null ? {} : { holder: inputs.holder }),
    ...(inputs.linkStates === undefined || inputs.linkStates.length === 0 ? {} : { linkStates: Object.fromEntries(inputs.linkStates) }),
    ...(inputs.update == null ? {} : { update: inputs.update }),
    ...(inputs.pluginNotices === undefined || inputs.pluginNotices.length === 0 ? {} : { pluginNotices: inputs.pluginNotices }),
  };
}

