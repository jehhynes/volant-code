// The list slice: the list each environment sends the page, its groups of rows and its header, from each stream's `hello` and `list` events,
// merged into the one list of the projects checked in the selector (docs/multi-environment.md § The page and its environments), with a header
// made of each project's entries from its managing environment, and the row selectors other features read. Only this module writes it.
import type { SourceGroup, SourceIcon, PageGroup, PageHeader, PageNotice, PageRow, ProjectEntry } from '@volant/shared/routes/listHeaderRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import { t } from '../language/pageTexts.js';
import type { Machine } from '../connection/machineIcon.js';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { doneBand } from '@volant/shared/list/doneBands';
import { builtInSource } from '@volant/domain/sources/builtInSources';
import { environmentName } from '../connection/environment.js';
import type { Environment } from '../connection/environment.js';
import type { Store } from '../shell/store.js';
import { sourceIcons } from './list.js';
import { rowKey, rowSource, savedKeys } from './listState.js';
import type { ListRow, ProjectLook } from './listState.js';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { startTargets, withStarts } from './startTargets.js';
import type { RemoteStart } from './remoteStarts.js';

const NO_HARNESSES: readonly HarnessDescriptor[] = [];

/** Where this device keeps the projects checked in the selector, as a JSON array of keys, never pruned; none kept checks every project. */
export const PROJECTS_KEY = 'volant.projects';

/**
 * The projects checked of those the page reaches, in the menu's order: the saved set's, or every one while none is saved or none of the saved
 * set is reached, so the page never shows nothing while a machine sleeps.
 */
export function checkedProjects(saved: readonly string[] | null, reached: readonly string[]): string[] {
  const checked = saved === null ? reached : reached.filter((key) => saved.includes(key));

  return checked.length > 0 ? [...checked] : [...reached];
}

/** The auto-start switch across the checked projects: on while every one is on, off while none is, else mixed. */
export type AutoStartState = 'on' | 'off' | 'mixed';

/**
 * The auto-start switch while an environment the page reaches allows auto-start: the checked projects it shows and sets, those whose managing
 * environment allows it, and their state, null while there is none, so it draws disabled.
 */
export interface AutoStartSwitch {
  readonly projects: readonly string[];
  readonly state: AutoStartState | null;
}

/** A group of the merged list, whose rows name another environment's. */
export interface ListGroup extends Omit<PageGroup, 'rows'> {
  readonly rows: readonly ListRow[];
}

export interface Listed {
  readonly groups: readonly ListGroup[];
  /**
   * What the list's header shows: each checked project's sources from its managing environment's header, the first one's other
   * fields, and auto-start on only while every checked project's is; null before an environment sent one.
   */
  readonly header: PageHeader | null;
}

/** One environment's list, as its stream last sent it, with the projects it runs; null from an older server, which lists none. */
interface Sent {
  readonly groups: readonly PageGroup[];
  readonly header: PageHeader | null;
  readonly projects: readonly ProjectEntry[] | null;
}

/** A project the page reaches: its key, its name, its tile's color and abbreviation, and whether a row of it is the operator's turn. */
export interface ProjectChoice extends ProjectLook {
  readonly waiting: boolean;
}

/** A source the filter offers: its key (`rowSource`), its project's key, its name there, and its kind's logo, if any. */
export interface SourceChoice {
  readonly key: string;
  readonly project: string;
  readonly label: string;
  readonly icon: SourceIcon | undefined;
}

/** A checked project's notices for the project bar: its environments name different managers, those that leave `managedBy` out, or its manager is not reached. */
export interface ProjectNotice {
  readonly key: string;
  readonly name: string;
  readonly managedTwice: boolean;
  readonly managerLeftOut: readonly string[];
  readonly unmanaged: boolean;
  /** The names of the managing environments its environments name, which they must agree on, while they disagree; else empty. */
  readonly managers: readonly string[];
  /** The names of the managing environments named and not reached, while none named is. */
  readonly unreachedManagers: readonly string[];
  /** Whether the page's own environment runs the project, so its Settings changes the manager it names. */
  readonly ownDeclares: boolean;
}

/**
 * Source groups from several environments' headers merged by kind, in order of first appearance: a kind of one group with its server's tooltip
 * (not '') whose sources name no project keeps that tooltip; any other has its tooltip made again as the server makes it. `name` gives the project a source's line names, or null
 * for none.
 */
export function mergeSources(groups: readonly SourceGroup[], name: (project: string | undefined) => string | null = () => null): SourceGroup[] {
  const kinds = [...new Set(groups.map((group) => group.kind))];

  return kinds.map((kind) => {
    const same = groups.filter((group) => group.kind === kind);
    const sources = same.flatMap((group) => group.sources);

    if (same.length === 1 && same[0]!.title !== '' && sources.every((one) => name(one.project) === null)) {
      return same[0]!;
    }

    const lines = sources.map((one) => ((project) => `${one.name}${project === null ? '' : ` (${project})`}: ${one.enabled ? 'on' : 'off'}`)(name(one.project)));

    return { ...same[0]!, enabled: sources.some((one) => one.enabled), title: lines.join('\n'), sources };
  });
}

/** One environment as the list reads it: its connection's locality, whether commands can go to it, and its ID. */
export interface ListEnvironment {
  readonly environment: Environment;
  readonly link: { local(): boolean; connected(): boolean; id(): string | null; capabilities?(): readonly string[]; icon?(): EnvironmentIcon };
}

/**
 * A notice of the bell, with the environment that sent it, by its address, whose commands its ×, Dismiss all and action go to; `local` when the
 * page is on that environment's computer; and the machine it names, null while one environment runs the checked projects.
 */
export interface BellNotice {
  readonly notice: PageNotice;
  readonly address: string;
  readonly local: boolean;
  readonly machine: Machine | null;
}

/** The starts out to other environments (remoteStarts.ts), which withhold Start from their tickets' rows. */
export interface ListStarts {
  of(project: string, url: string): Pick<RemoteStart, 'machine' | 'destination'> | null;
  get(): unknown;
  subscribe(listener: () => void): () => void;
}

/** The groups' order, Blocked on you and Snoozed showing only while they have rows; a group of another name goes last. */
const GROUP_ORDER = ['review', 'blocked', 'progress', 'unstarted', 'snoozed', 'done'];

/**
 * A row without Open in VS Code, the open with no file, which the server runs with `row-command`, for a page off the environment's
 * computer: VS Code starts on the computer that runs the server, where the operator using the device is not, and a phone or tablet cannot run it.
 */
export function withoutVsCode<T extends PageRow>(row: T): T {
  return row.opens.some((one) => one.file === undefined) ? { ...row, opens: row.opens.filter((one) => one.file !== undefined) } : row;
}

/**
 * The project an environment's list shows for the page: its key and name, as its header names it. An environment that runs projects but none
 * the page shows has none; one that names none has one of its own, named by its machine name.
 */
export function projectOf(environment: Pick<Environment, 'address'>, list: Pick<Sent, 'header'> & { readonly projects?: Sent['projects'] }): ProjectLook | null {
  const project = list.header?.project ?? null;

  if (project !== null) {
    return look(project);
  }

  return (list.projects?.length ?? 0) > 0 ? null : { key: `@${environment.address}`, name: environmentName(environment) };
}

/** A project as an environment names it, as its tile draws it: its key, its name, and its color and abbreviation where set. */
function look(project: ProjectLook): ProjectLook {
  return { key: project.key, name: project.name, ...(project.color === undefined ? {} : { color: project.color }), ...(project.abbreviation === undefined ? {} : { abbreviation: project.abbreviation }) };
}

/** Compares two rows by their groups' `order`, number by number. */
const byOrder = (a: Pick<PageRow, 'order'>, b: Pick<PageRow, 'order'>): number => {
  const left = a.order ?? [];
  const right = b.order ?? [];

  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const one = (left[at] ?? 0) - (right[at] ?? 0);

    if (one !== 0) return one;
  }

  return 0;
};

/**
 * A Done row's band by this page's clock, from the done time its `order` carries, so the bands of environments in other time zones stay one
 * run each, and have the names of the page's language; a row without `order`, from an older server, keeps its own.
 */
const bandByPage = (row: ListRow, now: number): ListRow => {
  const doneAt = row.order?.[0];

  if (doneAt === undefined || row.band === null) return row;

  const band = t(doneBand(-doneAt, now));

  return band === row.band ? row : { ...row, band };
};

/** One environment's groups as the merged list takes them. */
export interface EnvironmentGroups {
  readonly own: boolean;
  readonly address: string;
  readonly id: string | null;
  readonly icon?: EnvironmentIcon;
  readonly groups: readonly PageGroup[];
}

/**
 * The environments' groups merged, in the order given (the page's own first): each group's rows by `order`, rows of equal order in the
 * environments' order; a group shows once, with the first environment's title and empty text. Another environment's rows name it.
 */
export function mergeGroups(lists: readonly EnvironmentGroups[], now: number = Date.now()): ListGroup[] {
  const merged = new Map<string, { group: PageGroup; rows: ListRow[] }>();

  for (const list of lists) {
    for (const group of list.groups) {
      // With more than one environment, each row names the one that runs it.
      const name = lists.length > 1 ? { environmentName: environmentName(list), environmentIcon: list.icon ?? 'monitor' } : {};
      const rows = list.own ? (lists.length > 1 ? group.rows.map((row): ListRow => ({ ...row, ...name })) : group.rows) : group.rows.map((row): ListRow => ({ ...row, environment: list.address, environmentId: list.id ?? '', ...name }));
      const held = merged.get(group.key);

      if (held === undefined) {
        merged.set(group.key, { group, rows: [...rows] });
      } else {
        held.rows.push(...rows);
      }
    }
  }

  const rank = (key: string): number => (GROUP_ORDER.includes(key) ? GROUP_ORDER.indexOf(key) : GROUP_ORDER.length);

  // One environment's list keeps its own groups as they came; several are merged in the groups' order, and each group's rows by `order`, which
  // a stable sort leaves in the environments' order where equal.
  return lists.length < 2
    ? (lists[0]?.groups.map((group) => ({ ...group, rows: group.key === 'done' ? merged.get(group.key)!.rows.map((row) => bandByPage(row, now)) : merged.get(group.key)!.rows })) ?? [])
    : [...merged.values()].sort((a, b) => rank(a.group.key) - rank(b.group.key)).map(({ group, rows }) => ({ ...group, rows: group.key === 'done' ? rows.sort(byOrder).map((row) => bandByPage(row, now)) : rows.sort(byOrder) }));
}

/**
 * Adds the list slice to the store and gives its selectors and the page's writes from each environment's stream. Each environment's rows keep
 * Open in VS Code only on a page on its computer (`link.local`); another environment's rows show while commands can go to it. `scope` is the
 * shown work item's, in the environment `shown` names (null for the page's own), whose row is the selected one. `storage` keeps the project shown.
 */
export function listSlice(
  store: Store,
  environments: { all(): readonly ListEnvironment[]; subscribe(listener: () => void): () => void },
  session: { scope(): ScopeView | null },
  shown: () => string | null = () => null,
  storage: { read(key: string): string | null; write(key: string, value: string): unknown } | null = null,
  now: () => number = () => Date.now(),
  starts: ListStarts | null = null,
) {
  const sent = store.own<'environmentLists', { readonly lists: ReadonlyMap<string, Sent>; readonly saved: readonly string[] | null }>('environmentLists', { lists: new Map(), saved: savedKeys(storage?.read(PROJECTS_KEY) ?? null) });
  /** Each project the environments the page reaches run, once, the page's own first; one name and look for each key, the first environment's. */
  const choices = (all: ReadonlyArray<Readonly<ReturnType<typeof reached>[number]>>): ProjectChoice[] => {
    const found = new Map<string, ProjectChoice>();

    for (const one of all) {
      // An older server lists no projects: its one project waits while a stripe in Blocked on you or Ready for review says so.
      const listed = one.list.projects ?? (one.project === null ? [] : [{ ...one.project, waiting: one.list.groups.some((group) => (group.key === 'blocked' || group.key === 'review') && group.rows.some((row) => row.stripe !== null)) }]);

      for (const entry of listed) {
        const before = found.get(entry.key);

        found.set(entry.key, before === undefined ? { ...look(entry), waiting: entry.waiting } : { ...before, waiting: entry.waiting || before.waiting });
      }
    }

    return [...found.values()];
  };
  const slice = store.own<'list', Listed>('list', { groups: [], header: null });
  /**
   * Each environment the page reaches with what it sent and the keys of the projects it runs, the page's own first; another shows only while
   * commands can go to it. One that lists none runs one: an older server's, or one of its own named by its machine (`projectOf`).
   */
  const reached = () =>
    environments.all().flatMap((one) => {
      const list = sent.get().lists.get(one.environment.address);

      if (list === undefined || (!one.environment.own && !one.link.connected())) {
        return [];
      }

      const project = projectOf(one.environment, list);

      return [{ ...one, list, project, runs: (list.projects ?? []).length > 0 ? list.projects!.map((entry) => entry.key) : project === null ? [] : [project.key] }];
    });
  type Reached = Readonly<ReturnType<typeof reached>[number]>;
  /** The checked projects of those the page reaches, in the menu's order (`checkedProjects`). */
  const checked = (all: readonly Reached[] = reached()): string[] => checkedProjects(sent.get().saved, choices(all).map((one) => one.key));
  /** The environments that run a checked project, the page's own first. */
  const ofChecked = (all: readonly Reached[] = reached()) => {
    const keys = checked(all);

    return all.filter((one) => one.runs.some((key) => keys.includes(key)));
  };
  /** The project of a row of `one`'s: its own, else the one project an older server runs. */
  const projectOfRow = (row: Pick<PageRow, 'project'>, one: Pick<Reached, 'runs'>): string | undefined => row.project || one.runs[0];
  /** The definition of `project` an environment's list gives: from its catalog, else an older server's header. */
  const definition = (one: Reached, project: string): { managedBy: string | null; autoStart: boolean | undefined } | null => {
    const entry = one.list.projects?.find((each) => each.key === project);

    if (entry !== undefined) return { managedBy: entry.managedBy, autoStart: entry.autoStart };

    return one.list.header?.project?.key === project ? { managedBy: one.list.header.project.managedBy, autoStart: one.list.header.autoStart } : null;
  };
  /** The environment a definition of `project` names as its manager: one that leaves it out names itself. */
  const namedBy = (one: Reached, project: string): string | null => definition(one, project)?.managedBy ?? one.link.id();
  /** Whether an environment lets work start by itself (`sessions.autoStart`); an older server, which does not say, does. */
  const allows = (one: Reached): boolean => one.list.header?.autoStartAllowed !== false;
  /** The environments that run `project`, the page's own first. */
  const runningIn = (project: string, all: readonly Reached[] = reached()) => all.filter((one) => one.runs.includes(project));
  /** The managing environment of `project`: one a definition names, the page's own first; null while none named is reached. */
  const managingOf = (project: string, all: readonly Reached[] = reached()): Reached | null => {
    const running = runningIn(project, all);
    const named = new Set(running.map((one) => namedBy(one, project)));

    return running.find((one) => named.has(one.link.id())) ?? null;
  };
  /** The addresses of the environments whose last list named a checked project, reached now or not, the page's own first. */
  const projectEnvironments = (): readonly string[] => {
    const keys = checked();

    return environments.all().flatMap((one) => {
      const list = sent.get().lists.get(one.environment.address);
      const runs = list === undefined ? [] : (list.projects ?? []).length > 0 ? list.projects!.map((entry) => entry.key) : [projectOf(one.environment, list)?.key];

      return runs.some((key) => key !== undefined && keys.includes(key)) ? [one.environment.address] : [];
    });
  };
  /** A project's name as the menu lists it. */
  const nameOf = (project: string | undefined, all: readonly Reached[]): string | null => (project === undefined ? null : (choices(all).find((one) => one.key === project)?.name ?? project));
  /** A project as the menu draws its tile, else named by its key. */
  const lookOf = (project: string, all: readonly Reached[]): ProjectLook => {
    const { waiting: _waiting, ...look } = choices(all).find((one) => one.key === project) ?? { key: project, name: project, waiting: false };

    return look;
  };
  /**
   * The header the list shows: each checked project's sources from its managing environment's header (the first environment's
   * while none named is reached), with its repositories, harnesses, notices and project from the first checked project's.
   */
  const mergedHeader = (all: readonly Reached[]): PageHeader | null => {
    const keys = checked(all);
    const parts = keys.flatMap((key) => {
      const at = managingOf(key, all) ?? runningIn(key, all)[0];
      const header = at?.list.header ?? null;

      return at === undefined || header === null ? [] : [{ key, at, header }];
    });
    const first = parts[0];

    if (first === undefined) {
      return null;
    }

    // Each entry of the project, named by it, so a source of an earlier build's header, which names none, goes to its own project's manager.
    const mine = <T extends { project?: string }>(entries: readonly T[], part: (typeof parts)[number]): T[] =>
      entries.filter((entry) => (entry.project ?? part.at.runs[0]) === part.key).map((entry) => (entry.project === undefined ? { ...entry, project: part.key } : entry));
    // A group keeps its server's tooltip while none of its sources is another project's; one it lost a source of has none, so it is made again.
    // Only a managing environment's sources turn on and off, so a project whose manager is not reached shows none.
    const sources = parts.filter((part) => managingOf(part.key, all) !== null).flatMap((part) => part.header.sources.map((group) => ((own) => ({ ...group, sources: own, ...(own.length === group.sources.length ? {} : { title: '' }) }))(mine(group.sources, part))).filter((group) => group.sources.length > 0));

    return {
      ...first.header,
      sources: mergeSources(sources, (project) => (keys.length > 1 ? nameOf(project, all) : null)),
      repos: parts.flatMap((part) => mine(part.header.repos, part)),
      autoStart: parts.every((part) => definition(part.at, part.key)?.autoStart ?? part.header.autoStart),
    };
  };
  /** The shown environment's address, null for the page's own. */
  const shownAddress = (): string | null => {
    const address = shown();

    return address === null || environments.all().find((one) => one.environment.address === address)?.environment.own === true ? null : address;
  };
  /** What the last merge was made of: each environment shown, its list, whether the page is on its computer, its ID, and the checked projects. */
  let made: readonly unknown[] = [];
  /** Merges the lists again; `sent` for an environment's own event, which every listener hears as a list event, changed or not. */
  const merge = (sent = false): void => {
    const all = reached();
    const shownNow = ofChecked(all);
    const keys = checked(all);
    // Every environment reached counts for the auto-start switch, so one that runs no checked project still shows or hides it.
    const inputs = [starts?.get(), keys.join('\n'), all.filter(allows).map((one) => one.environment.address).join('\n'), ...shownNow.flatMap((one) => [one.environment.address, one.list, one.link.local(), one.link.id(), one.link.connected(), one.link.capabilities?.()])];

    // A change of another environment's connection that shows or hides nothing leaves the list as it was.
    if (!sent && inputs.length === made.length && inputs.every((one, at) => one === made[at])) {
      return;
    }

    made = inputs;

    // Rows of a project no longer checked go at once, before the environment's next list leaves them out.
    const lists = shownNow.map((one) => ({
      own: one.environment.own,
      address: one.environment.address,
      id: one.link.id(),
      icon: one.link.icon?.() ?? 'monitor',
      groups: one.list.groups.map((group) => ({
        ...group,
        rows: (one.link.local() ? group.rows : group.rows.map(withoutVsCode)).flatMap((row) => {
          const project = projectOfRow(row, one) ?? '';

          if (!keys.includes(project)) return [];

          // A row of an older server names no project, which the filter tells its source by.
          const named = row.project ? row : { ...row, project };

          return [keys.length > 1 ? { ...named, shownProject: lookOf(project, all) } : named];
        }),
      })),
    }));

    slice.set({ groups: withStartChoices(mergeGroups(lists, now()), all), header: mergedHeader(all) });
  };
  /**
   * The merged groups with where each managing environment's row may start its ticket (startTargets.ts), among the environments of its project,
   * and Start withheld from a row whose ticket has a start out.
   */
  const withStartChoices = (groups: readonly ListGroup[], all: readonly Reached[]): ListGroup[] => {
    const ownId = all.find((one) => one.environment.own)?.link.id() ?? null;
    const ownRuns = all.find((one) => one.environment.own)?.runs ?? [];

    return groups.map((group) => ({
      ...group,
      rows: group.rows.map((row) => {
        const at = row.environmentId ?? ownId;
        const project = row.project || ((row.environment === undefined ? ownRuns[0] : all.find((one) => one.environment.address === row.environment)?.runs[0]) ?? '');
        // By the ticket's URL, so a row that stopped offering a start elsewhere, as once snoozed, still withholds Start; the destination's own row keeps its controls.
        const out = row.workItemId === null || row.url === '' ? null : (starts?.of(project, row.url) ?? null);

        if (out !== null && out.destination !== at) {
          return withStarts(row, null, out.machine);
        }

        if (row.startElsewhere === undefined && row.onlyHere === undefined) {
          return row;
        }

        // The page's own environment served this page, so it has the page's capabilities; only another one's ping names them.
        const places = runningIn(project, all).map((one) => ({ address: one.environment.address, id: one.link.id(), name: environmentName(one.environment), connected: one.link.connected(), capabilities: one.environment.own ? PROTOCOL.capabilities : (one.link.capabilities?.() ?? []), header: one.list.header, managedBy: definition(one, project)?.managedBy ?? null }));

        return withStarts(row, startTargets(row, at, project, places), null);
      }),
    }));
  };
  const rows = (): readonly ListRow[] => slice.get().groups.flatMap((group) => group.rows);
  /** The older Done rows shown after the list's (search.ts), one of which can be the open work item's. */
  let older: () => readonly ListRow[] = () => [];
  /** The header of the environment that supplied a row: another environment's by its address, the page's own for its own rows. */
  const headerAt = (address: string | null | undefined): PageHeader | null => {
    const supplier = environments.all().find((one) => (address == null ? one.environment.own : one.environment.address === address));

    return supplier === undefined ? null : (sent.get().lists.get(supplier.environment.address)?.header ?? null);
  };
  const headerOfRow = (row: PageRow): PageHeader | null => headerAt((row as Partial<Pick<ListRow, 'environment'>>).environment);
  /** Whether a row is the shown environment's. */
  const inShown = (row: ListRow): boolean => (row.environment ?? null) === shownAddress();
  /** The row of the selected work item, which carries its actions; null before a select or while neither the list nor the older rows have it. */
  const row = (): ListRow | null => {
    const id = session.scope()?.workItemId ?? null;

    return id === null ? null : ([...rows(), ...older()].find((one) => one.workItemId === id && inShown(one)) ?? null);
  };

  /** Keeps the checked projects on this device, whole, and merges the list again. */
  const keep = (keys: readonly string[]): void => {
    sent.set({ ...sent.get(), saved: [...keys] });
    storage?.write(PROJECTS_KEY, JSON.stringify(keys));
    merge();
  };

  // A connection that goes or comes back hides or shows its environment's rows, and a start sent or answered changes its ticket's row.
  environments.subscribe(() => merge());
  starts?.subscribe(() => merge());

  return {
    // ---- Selectors ----
    /** The merged list's groups and its header. */
    get: slice.get,
    /** Runs `listener` after each change of the list, as a `list` event's, with the value before it. */
    subscribe: slice.subscribe,
    row,
    /** A row of the list by its key (`rowKey`); null for one it does not have. */
    rowByKey: (key: string): ListRow | null => rows().find((one) => rowKey(one) === key) ?? null,
    /** The source kinds' declared logos by kind, from the list's header. */
    icons: (): Readonly<Record<string, SourceIcon>> => sourceIcons(slice.get().header),
    /** The registered harnesses of the list's header, the managing environment's. */
    harnesses: (): readonly HarnessDescriptor[] => slice.get().header?.harnesses ?? NO_HARNESSES,
    /** The source kinds' logos a row shows, declared by the environment that supplied it. */
    iconsOf: (row: PageRow): Readonly<Record<string, SourceIcon>> => sourceIcons(headerOfRow(row)),
    /** The harnesses whose mark a row shows, registered in the environment that supplied it. */
    harnessesOf: (row: PageRow): readonly HarnessDescriptor[] => headerOfRow(row)?.harnesses ?? NO_HARNESSES,
    /** The sources `rows` came from, by label: each named by its kind, such as GitHub, with its own name where its project has several of that label. */
    sourcesOf: (rows: readonly PageRow[]): SourceChoice[] => {
      const found = [...new Map(rows.map((row) => [rowSource(row), row])).entries()].map(([key, row]) => {
        const group = headerOfRow(row)?.sources.find((one) => one.kind === row.sourceKind);
        const name = row.source ?? row.sourceKind;

        const builtIn = builtInSource(name);

        return { key, project: row.project ?? '', icon: group?.icon, name, label: builtIn !== null ? t(builtIn.label) : group?.label ?? row.sourceKind };
      });

      return found
        .map(({ name, ...one }) => (one.label !== name && found.some((other) => other.key !== one.key && other.project === one.project && other.label === one.label) ? { ...one, label: `${one.label}: ${name}` } : one))
        .sort((a, b) => a.label.localeCompare(b.label));
    },
    /** The repositories in the settings of the environment that supplied a row, which name their folders. */
    reposOf: (row: PageRow): PageHeader['repos'] => headerOfRow(row)?.repos ?? [],
    /** The header of the environment the page shows a work item of, else the page's own: its harnesses name that work item's sessions. */
    shownHeader: (): PageHeader | null => headerAt(shownAddress()),
    /** The page's title, naming the environment whose page it is, so the window says which server it shows. */
    title: (): string => {
      const own = environments.all().find((one) => one.environment.own);

      return own === undefined ? t('common.product.label') : t('list.windowTitle.label', { environment: environmentName(own.environment) });
    },
    /** Takes where the older Done rows are read, once the search that finds them is made. */
    readOlder: (read: () => readonly ListRow[]): void => {
      older = read;
    },
    /** The first row waiting on you in Blocked on you, which the empty conversation pane offers, with its environment (null for the page's own). */
    firstBlocked: (): { workItemId: number; title: string; environment: string | null } | null => {
      const blocked = slice.get().groups.find((group) => group.key === 'blocked')?.rows.find((one) => one.workItemId !== null && one.stripe !== null);

      return blocked === undefined ? null : { workItemId: blocked.workItemId!, title: blocked.title, environment: blocked.environment ?? null };
    },
    /** A work item's title as its row shows it, in the shown environment, or "Work item" while the list lacks it. */
    titleOf: (workItemId: number): string => [...rows(), ...older()].find((one) => one.workItemId === workItemId && inShown(one))?.title ?? t('list.workItem.label'),
    /** Whether the selected work item is in Ready for review. */
    review: (): boolean => {
      const selected = row();

      return selected !== null && slice.get().groups.some((group) => group.key === 'review' && group.rows.includes(selected));
    },
    /** The shown environment's work items that are Done, of every project, and those of the older Done rows. */
    done: (): ReadonlySet<number> => {
      const address = shownAddress() ?? environments.all().find((one) => one.environment.own)?.environment.address;
      const groups = address === undefined ? [] : (sent.get().lists.get(address)?.groups ?? []);
      const listed = new Set(groups.flatMap((group) => group.rows.map((one) => one.workItemId)));
      // An older row can be from before its work item was opened again, which the list then has.
      const found = [...groups.filter((group) => group.key === 'done').flatMap((group) => group.rows), ...older().filter((one) => inShown(one) && !listed.has(one.workItemId))];

      return new Set(found.flatMap((one) => (one.workItemId === null ? [] : [one.workItemId])));
    },
    /** The projects the environments the page reaches run, the page's own first; one name for each key, the first environment's. */
    projects: (): readonly ProjectChoice[] => choices(reached()),
    /** The keys of the checked projects the page reaches, in the menu's order (`checkedProjects`). */
    checked: (): readonly string[] => checked(),
    /** The name of a project the page reaches, else its key. */
    nameOf: (project: string): string => nameOf(project, reached()) ?? project,
    /** A project the page reaches as its tile draws it, else named by its key. */
    lookOf: (project: string): ProjectLook => lookOf(project, reached()),
    /** The project the environment at `address` shows, as its header names it; null before it sent its list, or while it shows none. */
    projectOf: (address: string): ProjectLook | null => {
      const one = environments.all().find((each) => each.environment.address === address);
      const list = sent.get().lists.get(address);

      return one === undefined || list === undefined ? null : projectOf(one.environment, list);
    },
    /**
     * The projects to bind the environment at `address` to (`page-projects`), for an environment that lists its projects: the saved set whole,
     * which each environment narrows to those it runs, else the checked ones; null before it sent its list, or from an older server.
     */
    binding: (address: string): string[] | null => {
      const list = sent.get().lists.get(address);
      const saved = sent.get().saved;
      const keys = checked();

      if (list === undefined || list.projects === null || keys.length === 0) {
        return null;
      }

      return saved !== null && keys.every((key) => saved.includes(key)) ? [...saved] : keys;
    },
    /** The projects the environment at `address` runs, as it last listed them; null before it sent its list, or from an older server. */
    catalogOf: (address: string): readonly ProjectEntry[] | null => sent.get().lists.get(address)?.projects ?? null,
    /** The header the environment at `address` last sent; null before it sent one. */
    headerOf: (address: string): PageHeader | null => sent.get().lists.get(address)?.header ?? null,
    /** The addresses of the environments whose rows the list shows, the page's own first: with more than one, each row names its environment. */
    shownEnvironments: (): readonly string[] => ofChecked().map((one) => one.environment.address),
    /** The addresses of the environments the page reaches that run `project`, the page's own first. */
    environmentsOf: (project: string): readonly string[] => runningIn(project).map((one) => one.environment.address),
    /** The bell's notices: those of every environment of a checked project the page reaches, the page's own first, each in its server's order. */
    notices: (): readonly BellNotice[] => {
      const all = ofChecked();
      const named = projectEnvironments().length >= 2;

      return all.flatMap((one) => (one.list.header?.notices ?? []).map((notice) => ({ notice, address: one.environment.address, local: one.link.local(), machine: !named ? null : { name: environmentName(one.environment), icon: one.link.icon?.() ?? 'monitor' } })));
    },
    /** The addresses of the environments whose last list named a checked project, reached now or not, the page's own first. */
    projectEnvironments: (): readonly string[] => projectEnvironments(),
    /**
     * The address of `project`'s managing environment, whose header gives its sources and auto-start and on which its toggles act;
     * null while the page reaches none that a definition names.
     */
    managingOf: (project: string): string | null => managingOf(project)?.environment.address ?? null,
    /**
     * The auto-start switch: null, hidden, while no environment the page reaches allows auto-start; else the checked projects whose managing
     * environment is reached and allows it, each as that environment runs it, and their state.
     */
    autoStart: (): AutoStartSwitch | null => {
      const all = reached();

      if (!all.some(allows)) return null;

      const parts = checked(all).flatMap((key) => {
        const at = managingOf(key, all);
        const on = at === null || !allows(at) ? undefined : (definition(at, key)?.autoStart ?? at.list.header?.autoStart);

        return on === undefined ? [] : [{ key, on }];
      });
      const state = parts.length === 0 ? null : parts.every((part) => part.on) ? 'on' : parts.some((part) => part.on) ? 'mixed' : 'off';

      return { projects: parts.map((part) => part.key), state };
    },
    /**
     * Each checked project whose environments disagree on its manager, leave `managedBy` out while more than one runs it (a ticket starts in another
     * environment only once every one names its manager, startTargets.ts), or whose manager is not reached.
     */
    projectNotices: (): readonly ProjectNotice[] => {
      const all = reached();

      return checked(all).flatMap((key) => {
        const running = runningIn(key, all);
        const managedTwice = new Set(running.map((one) => namedBy(one, key))).size > 1;
        const managerLeftOut = running.length < 2 ? [] : running.filter((one) => (definition(one, key)?.managedBy ?? null) === null).map((one) => environmentName(one.environment));
        const unmanaged = running.length > 0 && managingOf(key, all) === null;
        const own = running.find((one) => one.environment.own);
        // An environment by its ID: its name where the page has it, else the ID.
        const nameById = (id: string): string => {
          const found = environments.all().find((one) => (one.link.id() ?? one.environment.id) === id);

          return found === undefined ? t('settings.environmentNamed.label', { id }) : environmentName(found.environment);
        };
        const named = [...new Set(running.map((one) => namedBy(one, key)).filter((id): id is string => id !== null))].map(nameById);

        return managedTwice || managerLeftOut.length > 0 || unmanaged ? [{ key, name: nameOf(key, all) ?? key, managedTwice, managerLeftOut, unmanaged, managers: managedTwice ? named : [], unreachedManagers: unmanaged ? named : [], ownDeclares: own !== undefined }] : [];
      });
    },

    /**
     * The addresses of the added environments whose rows the list leaves out, as `reached` does (no list yet, or commands cannot go to it), but
     * one whose last list on this page ran no checked project.
     */
    hiddenEnvironments: (): readonly string[] => {
      const all = reached();
      // The projects the device checked, and those `checked` falls back to while they are not reached; none kept checks every one.
      const saved = sent.get().saved;
      const shownProjects = checked(all);
      const shown = new Set(all.map((one) => one.environment.address));

      return environments
        .all()
        .filter((one) => !one.environment.own && !shown.has(one.environment.address))
        .filter((one) => {
          const list = sent.get().lists.get(one.environment.address);

          if (list === undefined) return true;

          const project = projectOf(one.environment, list);
          const runs = (list.projects ?? []).length > 0 ? list.projects!.map((entry) => entry.key) : project === null ? [] : [project.key];

          return runs.length === 0 || saved === null || runs.some((key) => saved.includes(key) || shownProjects.includes(key));
        })
        .map((one) => one.environment.address);
    },

    // ---- Writes ----
    /** Takes one event of an environment's stream. */
    apply: (environment: Pick<Environment, 'address'>, event: PageEvent): void => {
      if (event.type !== 'hello' && event.type !== 'list') {
        return;
      }

      const before = sent.get().lists.get(environment.address);

      sent.set({ ...sent.get(), lists: new Map(sent.get().lists).set(environment.address, { groups: event.groups ?? before?.groups ?? [], header: event.header ?? before?.header ?? null, projects: event.projects ?? before?.projects ?? null }) });
      merge(true);
    },
    /** Forgets a removed environment's list. */
    forget: (address: string): void => {
      const lists = new Map(sent.get().lists);

      lists.delete(address);
      sent.set({ ...sent.get(), lists });
      merge();
    },
    /** Checks or unchecks `key`, kept on this device; the last checked project stays checked. */
    toggle: (key: string): void => {
      const keys = checked();
      const saved = sent.get().saved;
      // The saved set, with keys no machine reports now, and the checked ones while none of it is reached.
      const base = saved === null ? keys : keys.every((one) => saved.includes(one)) ? saved : [...saved, ...keys];

      if (!keys.includes(key)) {
        keep([...base, key]);
      } else if (keys.length > 1) {
        keep(base.filter((one) => one !== key));
      }
    },
  };
}

export type ListSlice = ReturnType<typeof listSlice>;
