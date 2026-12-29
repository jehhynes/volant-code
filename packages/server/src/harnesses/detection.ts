import { t } from '@volant/shared/language/serverTexts';
import { findProgram, programResolver } from '@volant/core/program';
import { cliVersion } from '@volant/core/shapes';
import type { ProgramLookup } from '@volant/core/program';
import type { Exec, HarnessDeclaration, Launch } from '@volant/domain/contract/harness';
import type { HarnessValues } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import { harnessStatus, startAllowed, statusReason } from '@volant/domain/harnesses/detection';
import type { DetectionResult } from '@volant/domain/harnesses/detection';
import { detectionInputs, harnessEnabled, pathOverride } from '@volant/domain/harnesses/harness';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import type { HarnessModels } from '@volant/shared/models';
import { modelsShown, shownSwitches } from '@volant/domain/harnesses/models';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

const inputsOf = detectionInputs;

/** Waits for `run`, or `ms` when that is sooner. */
async function within(run: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  await Promise.race([run, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** A result without its time, to compare. */
const saysOf = (result: DetectionResult | undefined): string => JSON.stringify({ ...result, at: 0 });

/** How a result's program runs, to compare; null when it found none. */
const launchOf = (result: DetectionResult | undefined): string | null => (result !== undefined && 'found' in result ? JSON.stringify(result.found.launch) : null);

/** Whether a path setting replaces detection's own lookup: set, and not the bare command (`findProgram`). */
const overrides = (path: string, command: string): boolean => path.trim() !== '' && path.trim() !== command;

/** How old a result may be before the Settings page's open detects again. */
export const STALE_MS = 10 * 60_000;

/** How long a detection run waits for a harness's model list. */
export const MODELS_MS = 5_000;

/** The statuses whose harness may run, so detection reads its model list. */
const LISTED: ReadonlySet<HarnessStatus> = new Set(['ready', 'signed-out']);

export interface DetectionDeps {
  /** The registered harnesses' declarations, by ID, in registration order. */
  harnesses(): readonly (readonly [string, HarnessDeclaration])[];
  /** A harness's own settings now. */
  values(id: string): HarnessValues;
  exec: Exec;
  env: Readonly<Record<string, string | undefined>>;
  /** The operator's home folder, from which the modules' known locations are read. */
  osHome: string;
  /** Reads a harness's model list under its settings (`HarnessKind.models`); without it, no list is read. */
  models?(id: string, values: HarnessValues): Promise<HarnessModels>;
  /** Hears each list read, before the queue reads the statuses, as Settings' model is filled in from it. */
  listed?(id: string, list: HarnessModels): void;
  /** A test's lookup in place of the file system's. */
  find?(query: Parameters<typeof findProgram>[0], env: Readonly<Record<string, string | undefined>>): Promise<ProgramLookup>;
  /** Something a status depends on changed: the queue and the rows read the statuses again. */
  changed(): void;
  /** Detection found a harness's program for the first time since it was Checking, or elsewhere: work that runs it, such as its hook trust, runs again. */
  launchChanged?(id: string): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/**
 * What each registered harness's program is on this computer: found where, which version, signed in or not. Results stay in memory; one run per
 * harness at a time, which a refresh while it runs joins.
 */
export class HarnessDetection {
  readonly #results = new Map<string, DetectionResult>();
  readonly #runs = new Map<string, Promise<void>>();
  /** The rechecks in progress, which another recheck joins. */
  readonly #rechecks = new Map<string, Promise<void>>();
  /** Each harness's last model list, kept when a later read fails, with that read's error. */
  readonly #lists = new Map<string, HarnessModels>();
  /** The result each harness's list was read under, so a failed read keeps a list only for the same launch. */
  readonly #listedUnder = new Map<string, DetectionResult>();
  /** The harnesses whose run has its result and reads its model list; they show Checking until it settles. */
  readonly #listing = new Set<string>();

  /** The program lookup, with this OS's resolver picked once (`programResolver`), or a test's. */
  readonly #find: NonNullable<DetectionDeps['find']>;

  constructor(private readonly deps: DetectionDeps) {
    const resolver = programResolver();

    this.#find = deps.find ?? ((query, env) => findProgram(query, env, resolver));
  }

  /** Detects every harness; resolves once each run ends. */
  all(): Promise<void> {
    return Promise.all(this.deps.harnesses().map(([id]) => this.refresh(id))).then(() => undefined);
  }

  /** Detects the harnesses whose result is missing or older than `maxAgeMs`. */
  stale(maxAgeMs = STALE_MS): Promise<void> {
    const now = this.deps.now();

    return Promise.all(this.deps.harnesses().flatMap(([id]) => {
      const result = this.#results.get(id);

      return result === undefined || now - result.at > maxAgeMs ? [this.refresh(id)] : [];
    })).then(() => undefined);
  }

  /** Detects one harness again, or joins the run in progress. */
  refresh(id: string): Promise<void> {
    return this.#run(id);
  }

  /** Starts a run, or joins the one in progress; `known` is a result to read the list under in place of detecting again. */
  #run(id: string, known?: DetectionResult): Promise<void> {
    const running = this.#runs.get(id);

    if (running !== undefined) return running;

    const declaration = this.#declaration(id);

    if (declaration === undefined) return Promise.resolve();

    const run = this.#detect(id, declaration, known).finally(() => this.#runs.delete(id));

    this.#runs.set(id, run);
    return run;
  }

  /** Waits up to `ms` for a harness still checking to get its first result, detecting it when no run has begun. */
  async settled(id: string, ms: number): Promise<void> {
    if (this.#results.has(id) && !this.#listing.has(id)) return;

    await within(this.refresh(id), ms);
  }

  /**
   * Looks again, for up to `ms`, at a harness that is on and not Ready, as after its CLI was installed or signed in while the server runs. A
   * harness still the same shows no Checking and its models are not read again.
   */
  async recheck(id: string, ms: number): Promise<void> {
    if (['ready', 'off', 'checking'].includes(this.status(id))) return;

    const run = this.#rechecks.get(id) ?? this.#recheck(id).finally(() => this.#rechecks.delete(id));

    this.#rechecks.set(id, run);
    await within(run, ms);
  }

  async #recheck(id: string): Promise<void> {
    const declaration = this.#declaration(id)!;
    const before = this.#results.get(id);
    const result = await this.#once(declaration, this.deps.values(id));

    // A run that started meanwhile, as by Refresh or changed settings, is newer than this look.
    if (this.#runs.has(id)) await this.#runs.get(id);
    else if (this.#results.get(id) === before && saysOf(result) !== saysOf(before)) await this.#run(id, result);
  }

  status(id: string): HarnessStatus {
    const declaration = this.#declaration(id);

    if (declaration === undefined) return 'not-found';

    const status = harnessStatus(harnessEnabled(this.deps.values(id)), this.#results.get(id) ?? null, declaration.program.minVersion);

    return status !== 'off' && this.#listing.has(id) ? 'checking' : status;
  }

  /** The harness's model list as its last detection read it; null before the first read, or for a harness that cannot run. */
  modelList(id: string): HarnessModels | null {
    return this.#lists.get(id) ?? null;
  }

  /** Why work in the harness waits or is refused, naming it; null when Ready. */
  reason(id: string): string | null {
    const declaration = this.#declaration(id);

    return declaration === undefined ? t('harness.notHarness.error', { harness: id }) : statusReason(declaration.label, this.status(id), this.#listing.has(id) ? null : (this.#results.get(id) ?? null), declaration.program.minVersion);
  }

  /** Why a manual start in the harness is refused by its status, naming it; null when it may start. */
  startRefusal(id: string): string | null {
    return startAllowed(this.status(id), 'manual') ? null : this.reason(id);
  }

  /**
   * Why a resume or a mode switch's new leg is refused in the harness, naming it; null when it may run. They run the program at once, without
   * waiting for detection, so a harness still Checking refuses them too.
   */
  resumeRefusal(id: string): string | null {
    return this.status(id) === 'checking' ? this.reason(id) : this.startRefusal(id);
  }

  /** The reason of every harness that is not Ready, by ID, which queued starts wait on. */
  waits(): Record<string, string> {
    return Object.fromEntries(this.deps.harnesses().flatMap(([id]) => {
      const reason = this.reason(id);

      return reason === null ? [] : [[id, reason]];
    }));
  }

  /** How the harness's program runs as detection found it; null while it has found none. */
  foundLaunch(id: string): Launch | null {
    const result = this.#results.get(id);

    return result !== undefined && 'found' in result ? result.found.launch : null;
  }

  /** How the harness's program runs: as last found, else its override, else its bare command, as before detection. */
  launch(id: string): Launch {
    const result = this.#results.get(id);

    if (result !== undefined && 'found' in result) return result.found.launch;

    const override = pathOverride(this.deps.values(id)).trim();

    const file = override === '' ? (this.#declaration(id)?.program.command ?? id) : override;

    return { file, args: [], program: file };
  }

  /** Each registered harness's state as the route answers it; `local` includes the paths, which a paired device never gets. */
  states(local: boolean): HarnessState[] {
    return this.deps.harnesses().map(([id, declaration]) => {
      const { program, label, icon, color } = declaration;
      const result = this.#results.get(id) ?? null;
      const found = result !== null && 'found' in result ? result.found : null;
      const path = found?.path ?? (result !== null && !('found' in result) ? result.path : null) ?? null;
      const detected = this.#listing.has(id) ? 'checking' : harnessStatus(true, result, program.minVersion);

      return {
        id,
        status: this.status(id),
        reason: this.reason(id),
        version: result !== null && 'detection' in result ? result.detection.version : null,
        minVersion: program.minVersion ?? null,
        found: found?.found ?? null,
        ...(local && path !== null ? { path } : {}),
        signIn: result !== null && 'detection' in result && result.detection.signedIn === true ? (result.detection.method ?? null) : null,
        enabled: harnessEnabled(this.deps.values(id)),
        checkedAt: result?.at ?? null,
        detected,
        detectedReason: statusReason(label, detected, result, program.minVersion),
        signedIn: result !== null && 'detection' in result ? result.detection.signedIn : null,
        override: overrides(pathOverride(this.deps.values(id)), program.command),
        ...(result !== null && 'missing' in result ? { missing: result.missing } : {}),
        mark: { label, icon, ...(color === undefined ? {} : { color }) },
        ...this.#shown(id, declaration, result),
        program: {
          name: program.name,
          install: program.install,
          ...(program.update === undefined ? {} : { update: program.update.join(' ') }),
          ...(program.signIn === undefined ? {} : { signIn: program.signIn.join(' ') }),
        },
      };
    });
  }

  /**
   * A settings change: a changed switch changes the status at once; a harness whose other settings changed, such as its path or one its sign-in
   * reads, is Checking until it is detected again, since its last result may no longer hold. The queue reads the statuses again once the run
   * ends, even when its result is the same, as a status may have waited on it. A harness switched on reads the list it skipped while off.
   */
  reload(before: (id: string) => HarnessValues): void {
    for (const [id] of this.deps.harnesses()) {
      const enabled = harnessEnabled(this.deps.values(id));

      if (harnessEnabled(before(id)) !== enabled) {
        this.deps.changed();
      }

      if (inputsOf(before(id)) === inputsOf(this.deps.values(id))) {
        const result = this.#results.get(id);

        if (enabled && !harnessEnabled(before(id)) && result !== undefined && this.#listedUnder.get(id) !== result) {
          void this.#run(id, result);
        }
      } else {
        // Checking at once, so nothing starts on the old result meanwhile.
        this.#results.delete(id);
        this.deps.changed();

        const changed = () => this.deps.changed();

        void this.refresh(id).then(changed, changed);
      }
    }
  }

  #declaration(id: string): HarnessDeclaration | undefined {
    return this.deps.harnesses().find(([one]) => one === id)?.[1];
  }

  /**
   * Detects the harness, then reads its model list while it is on and may run, until both end with the settings the run started with, so a
   * path saved during a run is the one detected and listed.
   */
  async #detect(id: string, declaration: HarnessDeclaration, known?: DetectionResult): Promise<void> {
    const before = this.#key(id);
    const launch = JSON.stringify(this.foundLaunch(id));
    const read = this.deps.models;
    let result: DetectionResult;

    for (;;) {
      const inputs = inputsOf(this.deps.values(id));

      result = known ?? (await this.#once(declaration, this.deps.values(id)));
      known = undefined;

      if (inputs !== inputsOf(this.deps.values(id))) continue;

      this.#results.set(id, result);
      cliVersion(id, 'detection' in result ? result.detection.version : null);

      if (read === undefined || !harnessEnabled(this.deps.values(id)) || !LISTED.has(harnessStatus(true, result, declaration.program.minVersion))) break;

      // The queue reads the statuses on entry and exit, as a refresh with the same result ends with the key it began with.
      this.#listing.add(id);
      this.deps.changed();

      let list: HarnessModels | undefined;
      let current = false;

      try {
        list = await this.#list(id, read, result);
      } finally {
        current = inputs === inputsOf(this.deps.values(id));

        if (!current) {
          this.#results.delete(id);
        } else if (list !== undefined) {
          this.#lists.set(id, list);
          this.#listedUnder.set(id, result);
          this.deps.listed?.(id, list);
        }

        this.#listing.delete(id);
        this.deps.changed();
      }

      if (current) break;
    }

    if (this.#key(id) !== before) {
      this.deps.log(`harnesses: ${id} is ${this.status(id)}${'detection' in result ? ` (${result.detection.version ?? 'no version'})` : ''}`);
      this.deps.changed();
    }

    if (this.foundLaunch(id) !== null && JSON.stringify(this.foundLaunch(id)) !== launch) {
      this.deps.launchChanged?.(id);
    }
  }

  async #once({ program }: HarnessDeclaration, values: HarnessValues): Promise<DetectionResult> {
    const query = { command: program.command, override: pathOverride(values), candidates: (platform: string) => program.candidates(platform, this.deps.env, this.deps.osHome) };
    let result: DetectionResult;

    try {
      const lookup = await this.#find(query, this.deps.env);

      if ('missing' in lookup) {
        result = { at: this.deps.now(), missing: lookup.missing, ...(lookup.path === undefined ? {} : { path: lookup.path }) };
      } else if ('error' in lookup) {
        result = { at: this.deps.now(), error: lookup.error, path: lookup.path };
      } else {
        const detection = await program.detect(lookup.launch, { exec: this.deps.exec, env: this.deps.env, values });

        result = 'error' in detection ? { at: this.deps.now(), error: detection.error, path: lookup.path } : { at: this.deps.now(), found: lookup, detection };
      }
    } catch (error) {
      this.deps.log(`harnesses: ${program.name} could not be checked: ${(error as Error).message}`, 'warn');
      result = { at: this.deps.now(), error: t('harness.notChecked.error', { harness: program.name }), path: null };
    }

    return result;
  }

  /**
   * Reads the harness's model list under `result`, waiting up to `MODELS_MS`. A failed or slow read keeps the last list when it was read under the
   * same launch, else none, with an error that names no path; the log has the read's own message.
   */
  async #list(id: string, read: NonNullable<DetectionDeps['models']>, result: DetectionResult): Promise<HarnessModels> {
    const slow = new Error(t('harness.slow.error'));
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([read(id, this.deps.values(id)), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(slow), MODELS_MS)))]);
    } catch (error) {
      const last = launchOf(this.#listedUnder.get(id)) === launchOf(result) ? this.#lists.get(id) : undefined;

      this.deps.log(`harnesses: ${id}'s models could not be read: ${(error as Error).message}`, 'warn');

      return { from: last?.from ?? 'listed', models: last?.models ?? [], providers: last?.providers ?? [], at: this.deps.now(), error: error === slow ? t('harness.modelsSlow.error') : t('harness.modelsUnread.error') };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The harness's model list as the route answers it, with Models shown applied, while it may run. */
  #shown(id: string, declaration: HarnessDeclaration, result: DetectionResult | null): Pick<HarnessState, 'ownProvider' | 'models'> {
    const list = this.#lists.get(id);
    const own = declaration.ownProvider === undefined ? {} : { ownProvider: declaration.ownProvider };

    if (list === undefined || !harnessEnabled(this.deps.values(id)) || !LISTED.has(harnessStatus(true, result, declaration.program.minVersion))) return own;

    const models = modelsShown(list.models, shownSwitches(this.deps.values(id)), declaration.ownProvider);

    return { ...own, models: { from: list.from, at: list.at, ...(list.error === undefined ? {} : { error: list.error }), providers: list.providers, models } };
  }

  /** What a change of the harness's result shows as: its status, reason and launch. */
  #key(id: string): string {
    const result = this.#results.get(id);

    return JSON.stringify([this.status(id), this.reason(id), result !== undefined && 'found' in result ? result.found : null]);
  }
}

/** `HARNESS_STATUS`: each harness's state after the detection `refresh` asks for; a paired device's answer leaves out the paths. */
export function harnessStatusRoutes(detection: Pick<HarnessDetection, 'stale' | 'all' | 'refresh' | 'states'>): RouteHandler[] {
  return [
    handleRoute(HARNESS_STATUS, async ({ refresh, harness }, { remote }) => {
      if (refresh === 'stale') {
        await detection.stale();
      } else if (refresh === 'all') {
        await (harness === undefined ? detection.all() : detection.refresh(harness));
      }

      return { status: 200, body: { harnesses: detection.states(!remote) } };
    }),
  ];
}
