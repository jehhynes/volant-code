import { builtInSource } from '@volant/domain/sources/builtInSources';
import type { AssignmentLookup, PolledTicket, PollResult, Source, TicketLookup } from '@volant/domain/contract/source';
import type { Ticket } from '@volant/domain/model';
import type { FlowEvent } from '../flow/flow.js';
import type { Store } from '../db/store.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Settings, SourceSettings } from '@volant/domain/settings/settings';
import { defaultRepository, repoOf, ticketRoot } from '@volant/domain/git/repo';
import { ignorePaused } from '../activity.js';
import type { Activity } from '../activity.js';
import { noKind } from './plugins.js';
import { listWorktrees } from '../git/worktrees.js';
import type { Git } from '../git/command.js';
import { lookupResult, readPoll } from './poll.js';

/** How many failed polls in a row show a source's error. */
export const POLL_FAILURES_SHOWN = 2;
/** How long a done or link report waits for the source read that checks it. */
export const REPORT_CHECK_MS = 6_000;
/** The flow events a source read ends in. */
export type SourceEvent = Extract<FlowEvent, { type: 'poll' | 'poll-failed' | 'worktree-found' }>;

/** What the sources service reads and writes in the store: the on/off states, and the tickets and worktrees its reads concern. */
export type SourceStore = Pick<Store, 'enabledSources' | 'setSourceEnabled' | 'keepSourceStates'> & {
  work: Pick<Store['work'], 'fillDefaultRepository' | 'currentTickets' | 'openTickets' | 'claimedTickets' | 'ticketByUrl' | 'reposBySource' | 'openRepos' | 'findTicket' | 'worktreesFor'>;
};

export interface SourcesDeps {
  /** The settings in force; with an invalid file, the previous settings stay in force and `settingsError` says why. */
  config(): { settings: Pick<Settings, 'sources' | 'repos'>; settingsError: string | null };
  store: SourceStore;
  /** Builds a polling source from its settings, or says why it cannot. Null for a source kind Volant Code does not know. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  git: Git;
  /** The server's running operations; every source read runs under it. */
  activity: Activity;
  /** Applies a poll, a failed poll or a found worktree to the flow. */
  send(event: SourceEvent): void;
  /** A source toggle succeeded; reconsider queued work and publish the new state. */
  enabledChanged(): void;
  sleep(ms: number): Promise<void>;
  /** Whether this environment manages the project of the source `name`; one that does not never polls it, and looks up the tickets it holds work for instead. */
  manages?(name: string): boolean;
  log(line: string, level?: LogLevel): void;
}

/** A looked-up ticket: as a poll would list it, or why the lookup failed. */
type LookedUp = { entry: PolledTicket; assignmentKey: string | null } | { error: string };

/**
 * The sources in use, built from settings: polls each on its interval, one read at a time per source, drops a read that ends after
 * its source was turned off or rebuilt, leaves out an issue another source stores, and links worktrees by branch after a poll.
 */
export class SourcesService {
  private sources = new Map<string, Source>();
  private errors: Record<string, string> = {};
  /** Each source's failed polls in a row; its error shows from `POLL_FAILURES_SHOWN`. */
  private failures: Record<string, number> = {};
  /** The sources turned on in this run that have not answered a poll since, whose first failure shows. */
  private readonly unproven = new Set<string>();
  /** The issues a source left out because another source owns them, each logged once, as `<source> <url>`. */
  private readonly ownersLogged = new Set<string>();
  /** The read in flight per source; reads run one at a time, so their results apply in order. */
  private readonly reads = new Map<string, Promise<void>>();
  /** One poll timer per source while started, by its name; `restartPolls` replaces them. */
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private started = false;
  /** Set by `stop`, so a queued read does not read a source after the store closes. */
  private stopped = false;

  constructor(private readonly deps: SourcesDeps) {
    this.build();
  }

  /** Starts each source's poll timer and polls each now. */
  start(): void {
    this.started = true;
    this.restartPolls();
  }

  /** Stops the poll timers; a read in flight or queued ends without applying what it read. */
  stop(): void {
    this.started = false;
    this.stopped = true;

    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }

    this.timers.clear();
  }

  /** Builds the sources again from the settings in force and restarts their polls. */
  reload(): void {
    this.build();
    this.restartPolls();
  }

  /** Turns a configured source on or off and starts or stops its polls; returns why it could not, or null. */
  setEnabled(name: string, enabled: boolean): string | null {
    if (this.deps.config().settings.sources[name] === undefined) {
      return `settings.json has no source named ${name}.`;
    }

    if (!enabled) this.unproven.delete(name);
    else if (!this.enabled().has(name)) this.unproven.add(name);

    this.deps.store.setSourceEnabled(name, enabled);
    this.reload();
    this.deps.enabledChanged();
    return null;
  }

  /**
   * Check sources now: reads each source in use now, of `projects`, and restarts its poll interval; returns why it could not,
   * or null.
   */
  pollNow(projects: readonly string[]): string | null {
    const sources = this.deps.config().settings.sources;
    const polled = (name: string): boolean => projects.includes(sources[name]?.project ?? '');
    const names = [...this.sources.keys()].filter(polled);

    if (names.length === 0) {
      const errors = Object.entries(this.errors).filter(([name]) => polled(name)).map(([name, error]) => `${name}: ${error}`);

      return errors.length > 0 ? errors.join(' ') : 'No source is on.';
    }

    this.restartPolls(names);
    return null;
  }

  /** The sources of the projects this environment manages that the operator turned on. A save is refused while one has an error, so a joined project's sources, which the operator cannot turn off, are left out. */
  enabled(): Set<string> {
    return new Set([...this.deps.store.enabledSources()].filter((name) => this.manages(name)));
  }

  /** The sources that read: those `enabled`, and every source of a project another environment manages, which only looks up tickets (operator decision 2026-12-27). */
  inUse(): Set<string> {
    const joined = Object.keys(this.deps.config().settings.sources).filter((name) => !this.manages(name));

    return new Set([...this.enabled(), ...joined]);
  }

  /** Reads an assignment and applies it before the next read of that source, refusing a changed source. */
  async withAssignment<T>(url: string, apply: (name: string, lookup: Exclude<AssignmentLookup, { error: string }>) => T): Promise<{ value: T } | { error: string }> {
    const { sources, owner, refusal } = this.byOwner(url);
    if (refusal !== null) return { error: refusal };
    for (const [name, source] of sources) {
      const result = await this.operation(name, async () => {
        // The owning source reads any board, so a claimed issue that left its board can still be released.
        const lookup = await this.assignmentRead(source, url, name === owner);
        if (lookup === null) return null;
        if ('error' in lookup) return { error: lookup.error };
        if (!this.current(name, source)) return { error: `The ${name} source changed during the lookup. Retry the report.` };
        return { value: apply(name, lookup) };
      });
      if (result !== null) return result;
    }
    return { error: `No enabled source has ${url} on its board.` };
  }

  /**
   * Looks up the ticket at `url` through `name` and applies the answer before the next read of that source, refusing a changed source or one
   * without the ticket lookup. `apply` gets the lookup, which it checks.
   */
  async withLookup<T>(name: string, url: string, apply: (lookup: Exclude<TicketLookup, { error: string }>) => T, settled: () => T | null = () => null): Promise<{ value: T } | { error: string; retry: boolean }> {
    const source = this.sources.get(name);

    if (source?.lookup === undefined) {
      return { error: source === undefined ? `The ${name} source is off or not configured here.` : `The ${name} source cannot look up one ticket, so its tickets start only in the managing environment.`, retry: false };
    }

    return this.operation(name, async () => {
      // A repeat that waited behind the first in the source's reads answers what the first settled, without reading again.
      const first = settled();

      if (first !== null) return { value: first };

      const lookup = await this.lookupRead(source, url);

      if ('error' in lookup) return { error: lookup.error, retry: !('unread' in lookup) };
      if (!this.current(name, source)) return { error: `The ${name} source changed during the lookup. Try again.`, retry: true };
      return { value: apply(lookup) };
    });
  }

  /**
   * Whether a fresh read of the source lists the ticket as assigned, for a done report's check: a poll in the managing environment, else the
   * ticket lookup, applied as a lookup round of that ticket. `late` past REPORT_CHECK_MS; `failed` with the cause when the lookup failed or
   * was late, which settles nothing.
   */
  async assignedNow(ticket: Ticket): Promise<boolean | 'late' | { failed: string }> {
    // A built-in source's ticket, such as an ad-hoc task's, is assigned to no one outside Volant Code.
    if (builtInSource(ticket.source) !== null) {
      return false;
    }

    if (this.manages(ticket.source)) {
      const tickets = await Promise.race([this.read(ticket.source).catch(() => null), this.deps.sleep(REPORT_CHECK_MS).then(() => 'late' as const)]);

      return tickets === 'late' ? tickets : (tickets?.some((entry) => entry.sourceKey === ticket.sourceKey && entry.assigned) ?? false);
    }

    const source = this.sources.get(ticket.source);

    if (source?.lookup === undefined) {
      return { failed: source === undefined ? `The ${ticket.source} source is off or not configured here.` : `The ${ticket.source} source cannot look up one ticket.` };
    }

    // One deadline covers the wait behind other reads and both lookups, so the report's answer stays within the report command's timeout.
    let expired = false;
    const check = this.operation(ticket.source, async (): Promise<boolean | { failed: string }> => {
      const looked = expired ? { error: 'expired' } : await this.lookUpTicket(source, ticket);

      if (expired) return { failed: '' };
      if ('error' in looked) return { failed: looked.error };
      if (!this.current(ticket.source, source)) return { failed: `The ${ticket.source} source changed during the lookup.` };

      this.deps.send({ type: 'poll', source: ticket.source, tickets: [looked.entry], lookup: true });
      return looked.entry.assigned;
    });
    const late = { failed: `The ${ticket.source} lookup took over ${REPORT_CHECK_MS / 1000} s.` };

    return Promise.race([check, this.deps.sleep(REPORT_CHECK_MS).then(() => ((expired = true), late))]);
  }

  /** The source built for `name`, or undefined when it is off or could not be built. */
  source(name: string): Source | undefined {
    return this.sources.get(name);
  }

  /** What the snapshot shows of the sources: those that read and each one's error. */
  view(): { sources: string[]; lookups: string[]; sourceErrors: Record<string, string> } {
    return { sources: [...this.sources.keys()], lookups: [...this.sources].filter(([, source]) => source.lookup !== undefined).map(([name]) => name), sourceErrors: { ...this.errors } };
  }

  /** Polls the source unless a read of it is in flight. */
  async poll(name: string): Promise<void> {
    const source = this.sources.get(name);

    if (source === undefined || this.reads.has(name)) {
      return;
    }

    await this.readAfter(name, source).catch(ignorePaused);
  }

  /** Polls the source once any read in flight has finished; the tickets it applied, or null when the read failed, was dropped or the source is off. */
  read(name: string): Promise<PolledTicket[] | null> {
    const source = this.sources.get(name);

    return source === undefined ? Promise.resolve(null) : this.readAfter(name, source);
  }

  /** Runs `operation` on the source after any read in flight, as a source read the server's restart waits for. */
  private operation<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const queued = this.reads.get(name) ?? Promise.resolve();
    const read = this.deps.activity.run('a source is being read', () => queued.then(operation));
    const settled: Promise<void> = read.then(
      () => undefined,
      () => undefined,
    );

    this.reads.set(name, settled);
    void settled.then(() => {
      if (this.reads.get(name) === settled) {
        this.reads.delete(name);
      }
    });

    return read;
  }

  private manages(name: string): boolean {
    return this.deps.manages?.(name) ?? true;
  }

  /** The source's lookup of the ticket at `url`, checked as a poll is; an error when it fails, outlasts `REPORT_CHECK_MS` or the source has none. */
  private async lookupRead(source: Source, url: string): Promise<TicketLookup | { error: string; unread: true }> {
    const read = await Promise.race([
      (source.lookup?.(url) ?? Promise.resolve(null)).then(
        (value) => (value === null ? { error: `The ${source.name} source does not read ${url}.`, unread: true as const } : value),
        (error: unknown) => ({ error: String(error) }),
      ),
      this.deps.sleep(REPORT_CHECK_MS).then(() => ({ error: 'The ticket lookup timed out.' })),
    ]);
    if ('unread' in read) {
      return read;
    }

    const parsed = lookupResult.parse(read);

    return 'error' in parsed ? { error: `Invalid ticket lookup: ${parsed.error}` } : parsed.value;
  }

  /**
   * A stored ticket looked up as a poll would list it. One found not assigned, or missing, is looked up again at once and leaves only when the
   * second read agrees, as a poll confirms a ticket gone with a read of its own.
   */
  private async lookUpTicket(source: Source, ticket: Ticket): Promise<LookedUp> {
    let read: TicketLookup | { error: string; unread: true } = { error: '' };

    for (let attempt = 0; attempt < 2; attempt++) {
      read = await this.lookupRead(source, ticket.url);

      if ('error' in read) {
        return { error: `Could not look up ${ticket.ref}: ${read.error}` };
      }

      if ('ticket' in read && read.ticket.sourceKey !== ticket.sourceKey) {
        return { error: `The lookup of ${ticket.ref} answered for ${read.ticket.ref}.` };
      }

      if ('ticket' in read && read.ticket.assigned) {
        break;
      }
    }

    if ('ticket' in read) {
      return { entry: { ...read.ticket, sortAt: ticket.sortAt, sourceId: ticket.sourceId }, assignmentKey: read.assignmentKey };
    }

    // A missing ticket is not in the assigned state.
    return { entry: { sourceKey: ticket.sourceKey, ref: ticket.ref, number: ticket.number, repo: ticket.repo, sourceId: ticket.sourceId, title: ticket.title, url: ticket.url, assigned: false, pool: false, sortAt: ticket.sortAt, enteredAt: null }, assignmentKey: null };
  }

  /**
   * An environment that does not manage the project looks up each ticket of the source it holds an open work item for, in place of a poll; a
   * ticket whose lookup failed stays as it is, and the round counts as a failed poll.
   */
  private async lookupRound(name: string, source: Source): Promise<{ tickets: PolledTicket[]; failed: string | null }> {
    const tickets: PolledTicket[] = [];
    let failed: string | null = null;

    for (const ticket of this.deps.store.work.openTickets(name)) {
      const looked = source.lookup === undefined ? { error: `The ${name} source cannot look up one ticket.` } : await this.lookUpTicket(source, ticket);

      if ('error' in looked) {
        failed ??= looked.error;
      } else {
        tickets.push(looked.entry);
      }
    }

    return { tickets, failed };
  }

  /** Whether `source` is still the one built for `name`: not turned off or rebuilt since it was read, and the server is not stopping. */
  private current(name: string, source: Source): boolean {
    return !this.stopped && this.sources.get(name) === source;
  }

  /** The source's assignment of the ticket at `url`; null when it cannot read assignments, an error when it fails or outlasts `REPORT_CHECK_MS`. */
  private async assignmentRead(source: Source, url: string, anyBoard = false) {
    if (source.assignmentAt === undefined) return null;
    return Promise.race([
      source.assignmentAt(url, anyBoard).catch((error: unknown) => ({ error: String(error) })),
      this.deps.sleep(REPORT_CHECK_MS).then(() => ({ error: 'The assignment read timed out. Retry the report or poll.' })),
    ]);
  }

  /**
   * The enabled sources, the one that already stores a ticket at `url` first, so an issue on two boards stays with it, or
   * why none may answer: the owner is configured but off, and another source would store the issue a second time.
   */
  private byOwner(url: string): { sources: [string, Source][]; owner: string | undefined; refusal: string | null } {
    const owner = this.deps.store.work.ticketByUrl(url)?.source;
    const off = owner !== undefined && this.deps.config().settings.sources[owner] !== undefined && !this.sources.has(owner);

    return {
      sources: [...this.sources].sort(([a], [b]) => Number(b === owner) - Number(a === owner)),
      owner,
      refusal: off ? `${url} belongs to ${owner}, which is off. Turn it on in the header.` : null,
    };
  }

  /**
   * Links worktrees by branch name in the folder of each listed repository the source's open tickets run in, its default one included; an unlisted
   * one is skipped, and a source without `keyOfBranch` has none.
   */
  async findWorktrees(name: string): Promise<void> {
    const source = this.sources.get(name);

    if (source !== undefined) {
      await this.linkWorktrees(name, source);
    }
  }

  private async linkWorktrees(name: string, source: Source): Promise<void> {
    const keyOfBranch = source.keyOfBranch?.bind(source);

    if (keyOfBranch === undefined) {
      return;
    }

    const settings = this.deps.config().settings;
    const repos = [...new Set([defaultRepository(settings.sources[name]), ...this.deps.store.work.openRepos(name).map((repo) => repoOf(settings, { source: name, repo }))])];

    for (const repo of repos) {
      await this.findWorktreesIn(name, keyOfBranch, repo);
    }
  }

  private async findWorktreesIn(name: string, keyOfBranch: NonNullable<Source['keyOfBranch']>, repo: string): Promise<void> {
    const root = ticketRoot(this.deps.config().settings, { source: name, repo, repoRoot: '' });
    const worktrees = 'error' in root ? null : await listWorktrees(root.root, this.deps.git);

    for (const worktree of worktrees ?? []) {
      const key = worktree.branch === null ? null : keyOfBranch(worktree.branch, repo);
      const ticket = key === null ? null : this.deps.store.work.findTicket(name, key);

      // The flow links only a ticket without a worktree, and each event rebuilds the views, so a linked ticket gets none.
      if (key !== null && ticket !== null && this.deps.store.work.worktreesFor(ticket.id).length === 0) {
        this.deps.send({ type: 'worktree-found', source: name, sourceKey: key, path: worktree.path, branch: worktree.branch! });
      }
    }
  }

  private build(): void {
    const { settings, settingsError } = this.deps.config();

    this.sources.clear();
    this.errors = {};
    this.failures = {};

    // Only a valid file lists the configured sources; with an invalid one the previous settings stay in force.
    if (settingsError === null) {
      this.deps.store.keepSourceStates(Object.keys(settings.sources));

      // Tickets stored before tickets recorded their repository are the default repository's, which the file cannot change from now on.
      for (const [name, source] of Object.entries(settings.sources)) {
        const sourceRepository = defaultRepository(source);

        if (sourceRepository !== '') {
          this.deps.store.work.fillDefaultRepository(name, sourceRepository);
        }
      }
    }

    const inUse = this.inUse();

    for (const [name, source] of Object.entries(settings.sources)) {
      if (!inUse.has(name)) {
        continue;
      }

      const made = this.deps.makeSource(name, source);

      if (made === null) {
        this.errors[name] = noKind(source.kind);
      } else if ('error' in made) {
        this.errors[name] = made.error;
      } else {
        this.sources.set(name, made.source);
      }
    }
  }

  /** Restarts the poll timer of each source `names` lists, and polls it now; with none named, every source's, dropping the timers of those now off. */
  private restartPolls(names?: readonly string[]): void {
    if (!this.started) {
      return;
    }

    for (const [name, timer] of this.timers) {
      if (names === undefined || names.includes(name)) {
        clearInterval(timer);
        this.timers.delete(name);
      }
    }

    for (const name of names ?? this.sources.keys()) {
      const seconds = this.deps.config().settings.sources[name]!.pollIntervalSeconds;

      this.timers.set(name, setInterval(() => this.pollScheduled(name), seconds * 1000));
      this.pollScheduled(name);
    }
  }

  /** A timer's poll; what fails after the poll applied, such as linking worktrees, is logged. */
  private pollScheduled(name: string): void {
    void this.poll(name).catch((error: unknown) => this.deps.log(`${name}: poll failed: ${String(error)}`, 'error'));
  }

  private readAfter(name: string, source: Source): Promise<PolledTicket[] | null> {
    return this.operation(name, () => this.readSource(name, source));
  }

  /** Polls the source and applies the result; null when the read failed. */
  private async readSource(name: string, source: Source): Promise<PolledTicket[] | null> {
    // A queued read can start after the server stopped or the source was turned off.
    if (!this.current(name, source)) {
      return null;
    }

    const store = this.deps.store;
    const lookup = !this.manages(name);
    let result: PollResult;
    let lookupFailed: string | null = null;

    if (lookup) {
      const round = await this.lookupRound(name, source);

      result = { tickets: round.tickets };
      lookupFailed = round.failed;
    } else {
      result = await readPoll(source, store.work.currentTickets(name));
    }
    const assignments: NonNullable<Extract<SourceEvent, { type: 'poll' }>['assignments']> = [];
    // A copy, so the source's result is not changed.
    let tickets = 'error' in result ? [] : [...result.tickets];
    if (!('error' in result)) {
      for (const ticket of store.work.claimedTickets(name)) {
        const assignment = await this.assignmentRead(source, ticket.url, true);
        if (assignment === null || 'error' in assignment) {
          const error = assignment === null ? `The ${name} source cannot read the assignment of ${ticket.ref}.` : assignment.error;
          if (this.sources.get(name) === source) {
            this.pollFailed(name, error);
          }
          return null;
        }
        assignments.push({ ticketId: ticket.id, expectedKey: ticket.claimKey!, key: assignment.assignmentKey });
        const at = tickets.findIndex((entry) => entry.sourceKey === ticket.sourceKey);
        if (at !== -1) tickets[at] = { ...tickets[at]!, assigned: assignment.assigned };
        else tickets.push({ sourceKey: ticket.sourceKey, ref: assignment.ticket.ref, ...(assignment.ticket.number === undefined ? {} : { number: assignment.ticket.number }), repo: assignment.ticket.repo, title: assignment.ticket.title, url: assignment.ticket.url, sourceId: ticket.sourceId, assigned: assignment.assigned, pool: false, sortAt: ticket.sortAt, enteredAt: null });
      }
    }

    // The operator turned the source off while it was read; its result would show an error or tickets of a source that is off.
    if (this.sources.get(name) !== source) {
      return null;
    }

    if ('error' in result) {
      this.pollFailed(name, result.error);
      return null;
    }

    // An issue on two boards belongs to the source that stored it first. Checked after the last await, so another source's poll
    // cannot store the issue between this check and this poll's event. It is logged once per issue, not shown, since nothing needs doing.
    tickets = tickets.filter((entry) => {
      const owner = entry.url === '' ? null : store.work.ticketByUrl(entry.url);

      if (owner !== null && owner.source !== name) {
        if (!this.ownersLogged.has(`${name} ${entry.url}`)) {
          this.ownersLogged.add(`${name} ${entry.url}`);
          this.deps.log(`${name}: ${entry.url} belongs to ${owner.source}, so ${name} leaves it out.`);
        }

        return false;
      }

      return true;
    });

    if (lookupFailed === null) {
      delete this.errors[name];
      delete this.failures[name];
      this.unproven.delete(name);
    }

    this.deps.send({ type: 'poll', source: name, tickets, assignments, ...(lookup ? { lookup: true as const } : {}) });

    if (lookupFailed !== null) {
      this.pollFailed(name, lookupFailed);
    }

    await this.linkWorktrees(name, source);

    return tickets;
  }

  /**
   * A failed poll: the flow hears of each, and its error shows from the `POLL_FAILURES_SHOWN`th in a row, so a failure the next poll clears
   * never shows; the first is logged. A source just turned on shows its first, since it may never have worked.
   */
  private pollFailed(name: string, error: string): void {
    const failures = (this.failures[name] ?? 0) + 1;

    this.failures[name] = failures;

    if (failures >= POLL_FAILURES_SHOWN || this.unproven.has(name)) {
      this.errors[name] = error;
    } else {
      this.deps.log(`${name}: poll failed; shown if the next poll fails too: ${error}`, 'warn');
    }

    this.deps.send({ type: 'poll-failed', source: name, error });
  }
}
