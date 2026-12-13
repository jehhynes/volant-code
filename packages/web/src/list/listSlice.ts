// The list slice: the list each environment sends the page, its groups of rows and its header, from each stream's `hello` and `list` events,
// merged into the one list of the open project (docs/multi-environment.md § The page and its environments), and the row selectors other
// features read. Only this module writes it.
import type { SourceIcon, PageGroup, PageHeader, PageNotice, PageRow, ProjectEntry } from '@volant/shared/routes/listHeaderRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { Machine } from '../connection/machineIcon.js';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { doneBand } from '@volant/shared/list/doneBands';
import { environmentName } from '../connection/environment.js';
import type { Environment } from '../connection/environment.js';
import type { Store } from '../shell/store.js';
import { sourceIcons } from './list.js';
import { rowKey } from './listState.js';
import type { ListRow } from './listState.js';
import { startTargets, withStarts } from './startTargets.js';
import type { RemoteStart } from './remoteStarts.js';

const NO_HARNESSES: readonly HarnessDescriptor[] = [];

/** Where this device keeps the project it shows. */
export const PROJECT_KEY = 'volant.project';

/** A group of the merged list, whose rows name another environment's. */
export interface ListGroup extends Omit<PageGroup, 'rows'> {
  readonly rows: readonly ListRow[];
}

export interface Listed {
  readonly groups: readonly ListGroup[];
  /** What the list's header shows: the managing environment's header for the open project; null before it sent one. */
  readonly header: PageHeader | null;
}

/** One environment's list, as its stream last sent it, with the projects it runs; null from an older server, which lists none. */
interface Sent {
  readonly groups: readonly PageGroup[];
  readonly header: PageHeader | null;
  readonly projects: readonly ProjectEntry[] | null;
}

/** A project the page reaches: its key, its name, and whether a row of it is the operator's turn. */
export interface ProjectChoice {
  readonly key: string;
  readonly name: string;
  readonly waiting: boolean;
}

/** One environment as the list reads it: its connection's locality, whether commands can go to it, and its ID. */
export interface ListEnvironment {
  readonly environment: Environment;
  readonly link: { local(): boolean; connected(): boolean; id(): string | null; capabilities?(): readonly string[]; icon?(): EnvironmentIcon };
}

/**
 * A notice of the bell, with the environment that sent it, by its address, whose commands its ×, Dismiss all and action go to; `local` when the
 * page is on that environment's computer; and the machine it names, null while one environment runs the open project.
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
 * The groups without Open in VS Code, the open with no file, which the server runs with `row-command`, for a page off the environment's
 * computer: VS Code starts on the computer that runs the server, where the operator using the device is not, and a phone or tablet cannot run it.
 */
function withoutVsCode(groups: readonly PageGroup[]): readonly PageGroup[] {
  return groups.map((group) => ({ ...group, rows: group.rows.map((row) => (row.opens.some((one) => one.file === undefined) ? { ...row, opens: row.opens.filter((one) => one.file !== undefined) } : row)) }));
}

/**
 * The project an environment's list shows for the page: its key and name, as its header names it. An environment that runs projects but none
 * the page shows has none; one that names none has one of its own, named by its machine name.
 */
export function projectOf(environment: Pick<Environment, 'address'>, list: Pick<Sent, 'header'> & { readonly projects?: Sent['projects'] }): { key: string; name: string } | null {
  const project = list.header?.project ?? null;

  if (project !== null) {
    return { key: project.key, name: project.name };
  }

  return (list.projects?.length ?? 0) > 0 ? null : { key: `@${environment.address}`, name: environmentName(environment) };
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
 * run each; a row without `order`, from an older server, keeps its own.
 */
const bandByPage = (row: ListRow, now: number): ListRow => {
  const doneAt = row.order?.[0];

  return doneAt === undefined || row.band === null ? row : { ...row, band: doneBand(-doneAt, now) };
};

/** One environment's groups as the merged list takes them. */
export interface EnvironmentGroups {
  readonly own: boolean;
  readonly address: string;
  readonly id: string | null;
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
      const name = lists.length > 1 ? { environmentName: environmentName(list) } : {};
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
    ? (lists[0]?.groups.map((group) => ({ ...group, rows: merged.get(group.key)!.rows })) ?? [])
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
  const sent = store.own<'environmentLists', { readonly lists: ReadonlyMap<string, Sent>; readonly project: string | null }>('environmentLists', { lists: new Map(), project: storage?.read(PROJECT_KEY) ?? null });
  /** Each project the environments the page reaches run, once, the page's own first; one name for each key, the first environment's. */
  const choices = (all: ReturnType<typeof reached>): ProjectChoice[] => {
    const found = new Map<string, ProjectChoice>();

    for (const one of all) {
      // An older server lists no projects: its one project waits while a stripe in Blocked on you or Ready for review says so.
      const listed = one.list.projects ?? (one.project === null ? [] : [{ ...one.project, waiting: one.list.groups.some((group) => (group.key === 'blocked' || group.key === 'review') && group.rows.some((row) => row.stripe !== null)) }]);

      for (const entry of listed) {
        const before = found.get(entry.key);

        found.set(entry.key, { key: entry.key, name: before?.name ?? entry.name, waiting: entry.waiting || before?.waiting === true });
      }
    }

    return [...found.values()];
  };
  const slice = store.own<'list', Listed>('list', { groups: [], header: null });
  /** Each environment the page reaches with what it sent, the page's own first; another shows only while commands can go to it. */
  const reached = () =>
    environments.all().flatMap((one) => {
      const list = sent.get().lists.get(one.environment.address);

      return list === undefined || (!one.environment.own && !one.link.connected()) ? [] : [{ ...one, list, project: projectOf(one.environment, list) }];
    });
  /** The project shown: the one chosen, while an environment runs it, else the one the page's own environment shows, else the first. */
  const openProject = (all: ReturnType<typeof reached>): string | null => {
    const chosen = sent.get().project;
    const keys = choices(all).map((one) => one.key);

    return chosen !== null && keys.includes(chosen) ? chosen : (all.find((one) => one.environment.own)?.project?.key ?? keys[0] ?? null);
  };
  /** The environments of the open project, the page's own first. */
  const ofProject = () => {
    const all = reached();
    const open = openProject(all);

    return all.flatMap((one) => (one.project !== null && one.project.key === open ? [{ ...one, project: one.project }] : []));
  };
  /** The addresses of the environments whose last list named the open project, reached now or not, the page's own first. */
  const projectEnvironments = (): readonly string[] => {
    const open = openProject(reached());

    return environments.all().flatMap((one) => {
      const list = sent.get().lists.get(one.environment.address);

      return list !== undefined && projectOf(one.environment, list)?.key === open ? [one.environment.address] : [];
    });
  };
  /** The environment an environment's definition of the open project names as its manager: one that leaves it out names itself. */
  const namedBy = (one: ReturnType<typeof ofProject>[number]): string | null => one.list.header?.project?.managedBy ?? one.link.id();
  /** The managing environment of the open project: one a definition names, the page's own first; null while none named is reached. */
  const managing = () => {
    const all = ofProject();
    const named = new Set(all.map(namedBy));

    return all.find((one) => named.has(one.link.id())) ?? null;
  };
  /** The shown environment's address, null for the page's own. */
  const shownAddress = (): string | null => {
    const address = shown();

    return address === null || environments.all().find((one) => one.environment.address === address)?.environment.own === true ? null : address;
  };
  /** What the last merge was made of: each environment shown, its list, whether the page is on its computer, and its ID. */
  let made: readonly unknown[] = [];
  /** Merges the lists again; `sent` for an environment's own event, which every listener hears as a list event, changed or not. */
  const merge = (sent = false): void => {
    const shownNow = ofProject();
    const inputs = [starts?.get(), ...shownNow.flatMap((one) => [one.environment.address, one.list, one.link.local(), one.link.id(), one.link.connected(), one.link.capabilities?.()])];

    // A change of another environment's connection that shows or hides nothing leaves the list as it was.
    if (!sent && inputs.length === made.length && inputs.every((one, at) => one === made[at])) {
      return;
    }

    made = inputs;

    const lists = shownNow.map((one) => ({ own: one.environment.own, address: one.environment.address, id: one.link.id(), groups: one.link.local() ? one.list.groups : withoutVsCode(one.list.groups) }));

    slice.set({ groups: withStartChoices(mergeGroups(lists, now()), shownNow), header: (managing() ?? shownNow[0])?.list.header ?? null });
  };
  /**
   * The merged groups with where each managing environment's row may start its ticket (startTargets.ts), and Start withheld from a row whose
   * ticket has a start out.
   */
  const withStartChoices = (groups: readonly ListGroup[], shownNow: ReturnType<typeof ofProject>): ListGroup[] => {
    const places = shownNow.map((one) => ({ address: one.environment.address, id: one.link.id(), name: environmentName(one.environment), connected: one.link.connected(), capabilities: one.link.capabilities?.() ?? [], header: one.list.header }));
    const ownId = shownNow.find((one) => one.environment.own)?.link.id() ?? null;
    const project = shownNow[0]?.project.key ?? '';

    return groups.map((group) => ({
      ...group,
      rows: group.rows.map((row) => {
        const at = row.environmentId ?? ownId;
        // By the ticket's URL, so a row that stopped offering a start elsewhere, as once snoozed, still withholds Start; the destination's own row keeps its controls.
        const out = row.workItemId === null || row.url === '' ? null : (starts?.of(project, row.url) ?? null);

        if (out !== null && out.destination !== at) {
          return withStarts(row, null, out.machine);
        }

        return row.startElsewhere === undefined && row.onlyHere === undefined ? row : withStarts(row, startTargets(row, at, places), null);
      }),
    }));
  };
  const rows = (): readonly ListRow[] => slice.get().groups.flatMap((group) => group.rows);
  /** The header of the environment that supplied a row: another environment's by its address, the page's own for its own rows. */
  const headerAt = (address: string | null | undefined): PageHeader | null => {
    const supplier = environments.all().find((one) => (address == null ? one.environment.own : one.environment.address === address));

    return supplier === undefined ? null : (sent.get().lists.get(supplier.environment.address)?.header ?? null);
  };
  const headerOfRow = (row: PageRow): PageHeader | null => headerAt((row as Partial<Pick<ListRow, 'environment'>>).environment);
  /** Whether a row is the shown environment's. */
  const inShown = (row: ListRow): boolean => (row.environment ?? null) === shownAddress();
  /** The list's row of the selected work item, which carries its actions; null before a select or while the list lacks it. */
  const row = (): ListRow | null => {
    const id = session.scope()?.workItemId ?? null;

    return id === null ? null : (rows().find((one) => one.workItemId === id && inShown(one)) ?? null);
  };

  // A connection that goes or comes back hides or shows its environment's rows, and a start sent or answered changes its ticket's row.
  environments.subscribe(() => merge());
  starts?.subscribe(() => merge());

  return {
    // ---- Selectors ----
    /** The merged list's groups and the open project's header. */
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
    /** The header of the environment the page shows a work item of, else the page's own: its harnesses name that work item's sessions. */
    shownHeader: (): PageHeader | null => headerAt(shownAddress()),
    /** The page's title. */
    title: (): string => 'Volant Code',
    /** The first row waiting on you in Blocked on you, which the empty conversation pane offers, with its environment (null for the page's own). */
    firstBlocked: (): { workItemId: number; title: string; environment: string | null } | null => {
      const blocked = slice.get().groups.find((group) => group.key === 'blocked')?.rows.find((one) => one.workItemId !== null && one.stripe !== null);

      return blocked === undefined ? null : { workItemId: blocked.workItemId!, title: blocked.title, environment: blocked.environment ?? null };
    },
    /** A work item's title as its row shows it, in the shown environment, or "Work item" while the list lacks it. */
    titleOf: (workItemId: number): string => rows().find((one) => one.workItemId === workItemId && inShown(one))?.title ?? 'Work item',
    /** Whether the selected work item is in Ready for review. */
    review: (): boolean => {
      const selected = row();

      return selected !== null && slice.get().groups.some((group) => group.key === 'review' && group.rows.includes(selected));
    },
    /** The projects the environments the page reaches run, the page's own first; one name for each key, the first environment's. */
    projects: (): readonly ProjectChoice[] => choices(reached()),
    /** The project the environment at `address` shows, as its header names it; null before it sent its list, or while it shows none. */
    projectOf: (address: string): { key: string; name: string } | null => {
      const one = environments.all().find((each) => each.environment.address === address);
      const list = sent.get().lists.get(address);

      return one === undefined || list === undefined ? null : projectOf(one.environment, list);
    },
    /**
     * The projects to bind the environment at `address` to (`page-projects`): the open project, while the environment lists its projects and
     * shows another, or one while it runs none of the page's; null while it shows the open project, or names no projects.
     */
    binding: (address: string): string[] | null => {
      const list = sent.get().lists.get(address);
      const open = openProject(reached());

      if (list === undefined || list.projects === null || open === null) {
        return null;
      }

      const shows = list.header?.project?.key ?? null;
      const runs = list.projects.some((one) => one.key === open);

      return (runs ? shows === open : shows === null) ? null : [open];
    },
    /** The projects the environment at `address` runs, as it last listed them; null before it sent its list, or from an older server. */
    catalogOf: (address: string): readonly ProjectEntry[] | null => sent.get().lists.get(address)?.projects ?? null,
    /** The header the environment at `address` last sent; null before it sent one. */
    headerOf: (address: string): PageHeader | null => sent.get().lists.get(address)?.header ?? null,
    /** The open project's key; null before any environment sent its list. */
    project: (): string | null => openProject(reached()),
    /** The addresses of the environments whose rows the list shows, the page's own first: with more than one, each row names its environment. */
    shownEnvironments: (): readonly string[] => ofProject().map((one) => one.environment.address),
    /** The bell's notices: those of every environment of the open project the page reaches, the page's own first, each in its server's order. */
    notices: (): readonly BellNotice[] => {
      const all = ofProject();
      const named = projectEnvironments().length >= 2;

      return all.flatMap((one) => (one.list.header?.notices ?? []).map((notice) => ({ notice, address: one.environment.address, local: one.link.local(), machine: !named ? null : { name: environmentName(one.environment), icon: one.link.icon?.() ?? 'vm' } })));
    },
    /** The addresses of the environments whose last list named the open project, reached now or not, the page's own first. */
    projectEnvironments: (): readonly string[] => projectEnvironments(),
    /**
     * The address of the open project's managing environment, whose header the list shows and on whose sources its toggles act; null while the
     * page reaches none that a definition names, when the header is the first environment's.
     */
    managing: (): string | null => managing()?.environment.address ?? null,
    /** Whether the environments of the open project give it different managing environments. */
    managedTwice: (): boolean => new Set(ofProject().map(namedBy)).size > 1,
    /**
     * The machine names of the open project's environments whose definition leaves `managedBy` out, while more than one runs the project: a
     * ticket starts in another environment only once every one names its manager (startTargets.ts).
     */
    managerLeftOut: (): readonly string[] => {
      const all = ofProject();

      return all.length < 2 ? [] : all.filter((one) => (one.list.header?.project?.managedBy ?? null) === null).map((one) => environmentName(one.environment));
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
    /** Shows a project, kept on this device. */
    openProject: (key: string): void => {
      sent.set({ ...sent.get(), project: key });
      storage?.write(PROJECT_KEY, key);
      merge();
    },
  };
}

export type ListSlice = ReturnType<typeof listSlice>;
