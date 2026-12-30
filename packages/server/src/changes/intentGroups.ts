import { t } from '@volant/shared/language/serverTexts';
import type { IntentsView } from '@volant/shared/routes/changeRoutes';
import type { OneShotInput, OneShotResult } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import { nodeGit } from '../git/command.js';
import type { Git } from '../git/command.js';
import type { StoredGrouping } from '../db/pageState.js';
import { pathKeyOn } from '../db/work.js';
import type { RouteReply } from '../routes/routeHandler.js';
import type { Bases } from './baseRef.js';
import { ALL_CHANGES, fileInside, looksBinary, readCapped, readChanges, SIDE_MAX_BYTES } from './changes.js';
import type { WorktreeChanges } from './changes.js';
import { answerSchema, classify, intentsOf, MAX_CLASSES, message, placeAnswer, PROMPT_VERSION, readBlocks, systemPrompt } from './intents.js';
import type { Block, BlockFile, RangeFacts } from './intents.js';

/** How long a grouping call may take: 3.5 times the slowest the spike measured (85 s). */
export const GROUPING_TIMEOUT_S = 300;

export interface IntentGroupsDeps {
  git?: Git;
  store: { grouping(workItemId: number, worktree: string, range: string): StoredGrouping | null; setGrouping(workItemId: number, worktree: string, range: string, grouping: StoredGrouping): void };
  /** Starts the one-shot call on Settings › Triage's harness and model, naming the model, or says why it cannot run. */
  call(input: Pick<OneShotInput, 'systemPrompt' | 'message' | 'schema' | 'signal' | 'timeoutSeconds'>): { model: string; answer: Promise<OneShotResult> } | { error: string };
  /** The work item's title, a hint in the message. */
  title(workItemId: number): string | null;
  /** A grouping of the work item's worktree started, ended or failed. */
  changed(workItemId: number, worktree: string): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/** A grouping asked for and its call once it runs. */
interface Job {
  key: string;
  workItemId: number;
  folder: string;
  bases: Bases;
  /** The trigger's: skipped while the stored grouping places every block. */
  unlessGrouped: boolean;
  since: number | null;
  model: string;
  abort: AbortController;
}

const keyOf = (workItemId: number, folder: string, read: WorktreeChanges): string => `${workItemId}\n${pathKeyOn()(folder)}\n${read.view.from} ${read.view.to}`;

/** The one range grouped, as the message names it. */
const LABEL = 'All changes since the base';

/** What the message says of the range: its name, the work item and its commits, newest first. */
function factsOf(read: WorktreeChanges, title: string | null): RangeFacts {
  const { commits, head } = read.view;
  const end = read.to ?? head;
  const shown: string[] = [];
  let on = false;

  for (const commit of commits) {
    if (commit.sha === read.ref) break;
    on ||= commit.sha === end;
    on && shown.push(`${commit.sha.slice(0, 9)} ${commit.subject}`);
  }

  return { label: LABEL, title, commits: shown };
}

/** The range's blocks and classes as git has them now. */
async function blocksOf(read: WorktreeChanges, git: Git): Promise<{ files: BlockFile[]; classes: Map<string, Block[]> } | { error: string }> {
  const untracked = new Map<string, Buffer | null>();

  for (const [path, row] of read.sides) {
    if (row.untracked) {
      const real = await fileInside(read.root, path);
      const bytes = real === null ? null : await readCapped(real, SIDE_MAX_BYTES);

      untracked.set(path, bytes instanceof Buffer && !looksBinary(bytes) ? bytes : null);
    }
  }

  const files = await readBlocks(read.root, read.ref, read.to, untracked, git);

  return 'error' in files ? files : { files, classes: classify(files) };
}

/**
 * Each worktree's grouping by intent of All changes, the one range grouped (operator decision 2026-12-15): read with the blocks it has now, and
 * grouped one call at a time for the environment, on Group, Regroup or a playbook's trigger; a failure is kept to show, never retried.
 */
export class IntentGroups {
  readonly #queue: Job[] = [];
  #running: Job | null = null;
  /** Why each range's last grouping failed, by its key, until it is grouped. */
  readonly #failed = new Map<string, string>();
  /** The work items in Ready for review at the last build; null before the first. */
  #ready: ReadonlySet<number> | null = null;
  #closed = false;
  /** The running grouping's end, which `close` awaits. */
  #done: Promise<void> = Promise.resolve();

  constructor(private readonly deps: IntentGroupsDeps) {}

  get #git(): Git {
    return this.deps.git ?? nodeGit;
  }

  /** All changes' grouping, its block count, a grouping on its way and why the last one failed. */
  async view(workItemId: number, folder: string, bases: Bases): Promise<RouteReply<IntentsView>> {
    const read = await readChanges(folder, this.#git, false, ALL_CHANGES, false, bases);

    if ('error' in read) {
      return { status: 409, body: read };
    }

    const key = keyOf(workItemId, folder, read);
    const found = await blocksOf(read, this.#git);
    const job = [this.#running, ...this.#queue].find((one) => one?.key === key) ?? null;
    const stored = this.deps.store.grouping(workItemId, pathKeyOn()(folder), `${read.view.from} ${read.view.to}`);

    if ('error' in found) {
      return { status: 409, body: found };
    }

    const blocks = found.files.reduce((sum, file) => sum + file.blocks.length, 0);
    const grouping = stored === null ? null : { at: stored.at, model: stored.model, ...intentsOf(found.files, placeAnswer(stored.answer, stored.classes)) };

    return { status: 200, body: { blocks, grouping, running: job === null ? null : { since: job.since ?? this.deps.now(), model: job.model }, error: this.#failed.get(key) ?? null } };
  }

  /** The Changes tab's tooltip for a range read: All changes' stored grouping's checked intents and how many are High; undefined with none or for another range. */
  summary(workItemId: number, folder: string, read: Pick<WorktreeChanges, 'view'>): { intents: number; high: number } | undefined {
    if (read.view.from !== ALL_CHANGES.from || read.view.to !== ALL_CHANGES.to) return undefined;
    const stored = this.deps.store.grouping(workItemId, pathKeyOn()(folder), `${read.view.from} ${read.view.to}`);
    const intents = stored === null ? null : placeAnswer(stored.answer, stored.classes).intents;

    return intents === null ? undefined : { intents: intents.length, high: intents.filter((one) => one.risk === 'high').length };
  }

  /** Groups All changes after the calls before it; nothing while it is queued or running. `unlessGrouped` skips it while its grouping places every block. */
  async group(workItemId: number, folder: string, bases: Bases, unlessGrouped = false): Promise<{ error: string } | null> {
    if (this.#closed) {
      return { error: t('common.stopping.error') };
    }

    const read = await readChanges(folder, this.#git, false, ALL_CHANGES, false, bases);

    if ('error' in read) {
      return read;
    }

    const key = keyOf(workItemId, folder, read);

    if (!this.#closed && ![this.#running, ...this.#queue].some((one) => one?.key === key)) {
      this.#failed.delete(key);
      this.#queue.push({ key, workItemId, folder, bases, unlessGrouped, since: null, model: '', abort: new AbortController() });
      this.deps.changed(workItemId, folder);
      void this.#next();
    }

    return null;
  }

  /**
   * The work items in Ready for review at a build, each with its newest folder and whether its playbook groups changes on entry: each that
   * entered since the last build groups every change since the base, committed or not, which its Changes tab shows first, unless grouped already. The first build after a start only notes
   * them, so a restart groups nothing.
   */
  reviewed(items: readonly { workItemId: number; folder: string | null; groupChanges: boolean }[], bases: (workItemId: number, folder: string) => Promise<Bases>): void {
    const before = this.#ready;

    this.#ready = new Set(items.map((item) => item.workItemId));

    for (const { workItemId, folder, groupChanges } of items) {
      if (before !== null && !before.has(workItemId) && groupChanges && folder !== null) {
        void bases(workItemId, folder)
          .then((read) => this.group(workItemId, folder, read, true))
          .then((failed) => failed === null || this.deps.log(`could not group the changes by intent when the work item became "Ready for review": ${failed.error}`, 'warn'))
          .catch((error: unknown) => this.deps.log(`could not group the changes by intent when the work item became "Ready for review": ${error instanceof Error ? error.message : String(error)}`, 'warn'));
      }
    }
  }

  /** Cancels the work item's groupings of the worktree, queued or running, with no read of git, which may fail after a rebase. */
  cancel(workItemId: number, folder: string): void {
    const prefix = `${workItemId}\n${pathKeyOn()(folder)}\n`;

    for (let at = this.#queue.length - 1; at >= 0; at--) {
      if (this.#queue[at]!.key.startsWith(prefix)) this.#queue.splice(at, 1);
    }

    this.#running?.key.startsWith(prefix) === true ? this.#running.abort.abort() : this.deps.changed(workItemId, folder);
  }

  /** Stops for the server's shutdown: no grouping starts, the queued ones go, and the one running is ended and awaited. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#queue.length = 0;
    this.#running?.abort.abort();
    await this.#done;
  }

  /** Runs the next queued grouping, once none runs. */
  async #next(): Promise<void> {
    if (this.#running !== null || this.#queue.length === 0) {
      return;
    }

    const job = this.#queue.shift()!;
    let finished = (): void => undefined;

    this.#running = job;
    this.#done = new Promise((resolve) => (finished = resolve));

    try {
      const failed = await this.#run(job);

      failed === null ? this.#failed.delete(job.key) : this.#failed.set(job.key, job.abort.signal.aborted ? t('changes.group.canceled.error') : failed);
      failed === null || job.abort.signal.aborted || this.deps.log(`grouping by intent failed: ${failed}`, 'warn');
    } catch (error) {
      this.#failed.set(job.key, error instanceof Error ? error.message : String(error));
    } finally {
      this.#running = null;
      finished();

      if (!this.#closed) {
        this.deps.changed(job.workItemId, job.folder);
        void this.#next();
      }
    }
  }

  /** Reads the range, calls the model unless it has one class or the trigger finds it grouped, and stores the answer; why not, or null. */
  async #run(job: Job): Promise<string | null> {
    const read = await readChanges(job.folder, this.#git, false, ALL_CHANGES, false, job.bases);

    if ('error' in read) {
      return read.error;
    }

    const found = await blocksOf(read, this.#git);

    if ('error' in found) {
      return found.error;
    }

    const worktree = pathKeyOn()(job.folder);
    const range = `${read.view.from} ${read.view.to}`;
    const stored = this.deps.store.grouping(job.workItemId, worktree, range);
    const hashes = Object.fromEntries([...found.classes].map(([id, blocks]) => [id, [...new Set(blocks.map((block) => block.hash))]]));
    const blocks = found.files.flatMap((file) => file.blocks);

    const placed = stored === null ? null : placeAnswer(stored.answer, stored.classes).byHash;

    if (job.unlessGrouped && placed !== null && blocks.every((block) => placed.has(block.hash))) {
      return null;
    }

    if (blocks.length === 0) {
      return t('changes.group.nothing.error');
    }

    if (found.classes.size > MAX_CLASSES) {
      return t('changes.group.tooMany.error', { classes: found.classes.size, max: MAX_CLASSES });
    }

    const facts = factsOf(read, this.deps.title(job.workItemId));

    // One class has nothing to group: it is one intent with no call.
    if (found.classes.size === 1) {
      const title = facts.commits.length === 1 ? facts.commits[0]!.slice(facts.commits[0]!.indexOf(' ') + 1) : facts.label === LABEL ? t('changes.group.allChanges.label') : facts.label;

      // No model read it, so it has no risk; it is Not rated.
      this.deps.store.setGrouping(job.workItemId, worktree, range, { at: this.deps.now(), model: '', prompt: PROMPT_VERSION, classes: hashes, answer: { intents: [{ id: 1, title, summary: '', risk: null }], classes: [{ class: 'C1', intent: 1 }] } });
      return null;
    }

    const text = message(facts, found.files, found.classes);

    if ('error' in text) {
      return text.error;
    }

    if (job.abort.signal.aborted) {
      return t('changes.group.canceled.error');
    }

    const call = this.deps.call({ systemPrompt: systemPrompt(text.cut), message: text.text, schema: answerSchema([...found.classes.keys()]), signal: job.abort.signal, timeoutSeconds: GROUPING_TIMEOUT_S });

    if ('error' in call) {
      return call.error;
    }

    job.since = this.deps.now();
    job.model = call.model;
    this.deps.changed(job.workItemId, job.folder);

    const answer = await call.answer;

    if ('error' in answer) {
      return answer.error;
    }

    if (job.abort.signal.aborted) {
      return t('changes.group.canceled.error');
    }

    const value = answer.value as { intents?: unknown; classes?: unknown } | null | undefined;

    // A partial answer is back-filled; one of another shape keeps the grouping before it.
    if (typeof value !== 'object' || value === null || !Array.isArray(value.intents) || !Array.isArray(value.classes)) {
      return t('changes.group.badAnswer.error', { model: call.model });
    }

    this.deps.store.setGrouping(job.workItemId, worktree, range, { at: this.deps.now(), model: call.model, prompt: PROMPT_VERSION, classes: hashes, answer: answer.value });
    return null;
  }
}
