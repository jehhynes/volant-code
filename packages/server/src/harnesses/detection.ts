import { findProgram } from '@volant/core/program';
import type { ProgramLookup } from '@volant/core/program';
import type { Exec, HarnessDeclaration, Launch } from '@volant/domain/contract/harness';
import type { HarnessValues } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import { harnessStatus, startAllowed, statusReason } from '@volant/domain/harnesses/detection';
import type { DetectionResult } from '@volant/domain/harnesses/detection';
import { ENABLED_KEY, harnessEnabled, pathOverride } from '@volant/domain/harnesses/harness';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import type { HarnessState, HarnessStatus } from '@volant/shared/routes/harnessRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** The settings a detection reads, all but the switch, as one key. */
function inputsOf(values: HarnessValues): string {
  return JSON.stringify(Object.entries(values).filter(([key]) => key !== ENABLED_KEY).sort(([a], [b]) => a.localeCompare(b)));
}

/** Whether a path setting replaces detection's own lookup: set, and not the bare command (`findProgram`). */
const overrides = (path: string, command: string): boolean => path.trim() !== '' && path.trim() !== command;

/** How old a result may be before the Settings page's open detects again. */
export const STALE_MS = 10 * 60_000;

export interface DetectionDeps {
  /** The registered harnesses' declarations, by ID, in registration order. */
  harnesses(): readonly (readonly [string, HarnessDeclaration])[];
  /** A harness's own settings now. */
  values(id: string): HarnessValues;
  exec: Exec;
  env: Readonly<Record<string, string | undefined>>;
  /** The operator's home folder, from which the modules' known locations are read. */
  osHome: string;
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

  constructor(private readonly deps: DetectionDeps) {}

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
    const running = this.#runs.get(id);

    if (running !== undefined) return running;

    const declaration = this.#declaration(id);

    if (declaration === undefined) return Promise.resolve();

    const run = this.#detect(id, declaration).finally(() => this.#runs.delete(id));

    this.#runs.set(id, run);
    return run;
  }

  /** Waits up to `ms` for a harness still checking to get its first result, detecting it when no run has begun. */
  async settled(id: string, ms: number): Promise<void> {
    if (this.#results.has(id)) return;

    const running = this.refresh(id);

    let timer: ReturnType<typeof setTimeout> | undefined;

    await Promise.race([running, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
  }

  status(id: string): HarnessStatus {
    const declaration = this.#declaration(id);

    return declaration === undefined ? 'not-found' : harnessStatus(harnessEnabled(this.deps.values(id)), this.#results.get(id) ?? null, declaration.program.minVersion);
  }

  /** Why work in the harness waits or is refused, naming it; null when Ready. */
  reason(id: string): string | null {
    const declaration = this.#declaration(id);

    return declaration === undefined ? `${id} is not a harness.` : statusReason(declaration.label, this.status(id), this.#results.get(id) ?? null, declaration.program.minVersion);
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
      const { program, label, icon, color, modes } = declaration;
      const result = this.#results.get(id) ?? null;
      const found = result !== null && 'found' in result ? result.found : null;
      const path = found?.path ?? (result !== null && !('found' in result) ? result.path : null) ?? null;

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
        detected: harnessStatus(true, result, program.minVersion),
        detectedReason: statusReason(label, harnessStatus(true, result, program.minVersion), result, program.minVersion),
        signedIn: result !== null && 'detection' in result ? result.detection.signedIn : null,
        override: overrides(pathOverride(this.deps.values(id)), program.command),
        ...(result !== null && 'missing' in result ? { missing: result.missing } : {}),
        mark: { label, icon, ...(color === undefined ? {} : { color }) },
        runs: modes.run === 'only' ? modes.mode : modes.run,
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
   * ends, even when its result is the same, as a status may have waited on it.
   */
  reload(before: (id: string) => HarnessValues): void {
    for (const [id] of this.deps.harnesses()) {
      if (harnessEnabled(before(id)) !== harnessEnabled(this.deps.values(id))) {
        this.deps.changed();
      }

      if (inputsOf(before(id)) !== inputsOf(this.deps.values(id))) {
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

  /** Detects the harness until a run ends with the settings it started with, so a path saved during a run is the one detected. */
  async #detect(id: string, declaration: HarnessDeclaration): Promise<void> {
    const before = this.#key(id);
    const launch = JSON.stringify(this.foundLaunch(id));
    let result: DetectionResult;
    let inputs: string;

    do {
      inputs = inputsOf(this.deps.values(id));
      result = await this.#once(declaration, this.deps.values(id));
    } while (inputs !== inputsOf(this.deps.values(id)));

    this.#results.set(id, result);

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
      const lookup = await (this.deps.find ?? ((one, env) => findProgram(one, env)))(query, this.deps.env);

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
      result = { at: this.deps.now(), error: `${program.name} could not be checked.`, path: null };
    }

    return result;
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
