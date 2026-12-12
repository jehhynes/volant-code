// Harness detection: what each registered harness's program is on this computer, and its Refresh.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
import { modelProviderSchema, shownModelSchema } from '../models.js';
import type { ModelProvider, ShownModel } from '../models.js';

/**
 * What detection last found for a harness: Ready, Not found, Outdated (older than the oldest version its module supports), Signed out, Off (the
 * operator's switch), Checking (no result yet) or Error (its program did not answer its version).
 */
export const HARNESS_STATUSES = ['checking', 'ready', 'not-found', 'outdated', 'signed-out', 'off', 'error'] as const;
export type HarnessStatus = (typeof HARNESS_STATUSES)[number];

/** One harness as detection last found it on the environment's computer. */
export interface HarnessState {
  id: string;
  status: HarnessStatus;
  /** Why work in it waits or is refused; null when Ready. */
  reason: string | null;
  version: string | null;
  /** The oldest version its module supports; null when it declares none. */
  minVersion: string | null;
  /** Where its program was found; null when it was not. */
  found: 'override' | 'path' | 'location' | null;
  /** The file found, or the override tried; left out for a paired device, as the path setting is. */
  path?: string;
  /** Its sign-in method, such as "ChatGPT", when signed in and its program says how. */
  signIn: string | null;
  enabled: boolean;
  /** When its last detection ended; null while the first runs. */
  checkedAt: number | null;
  /** What detection found, whatever the switch: the status it would have while on. Absent from an earlier build. */
  detected?: HarnessStatus;
  /** Why work would wait in it as `detected` says; null when that is Ready. Absent from an earlier build. */
  detectedReason?: string | null;
  /** Whether its program says it is signed in; null when it could not say. Absent from an earlier build. */
  signedIn?: boolean | null;
  /** Whether its path is set in settings, so the lookup tried only that path. Absent from an earlier build. */
  override?: boolean;
  /** Why its program was not found, naming no path, such as "Nothing runnable is at the path set for codex." */
  missing?: string;
  /** Its mark, as `HARNESS_LIST`'s descriptors give it; absent from an environment of an earlier build. */
  mark?: { label: string; icon: string; color?: { light: string; dark: string } };
  /** The session modes it runs: both at once, one of them chosen per session, or only one. Absent from an earlier build. */
  runs?: 'together' | 'switch' | 'terminal' | 'structured';
  /** Its program's name and the commands that install, update and sign in to it, as the operator runs them. */
  program: { name: string; install: { url: string; command?: string }; update?: string; signIn?: string };
  /** The model provider its own sign-in serves. Absent from an earlier build, and for a harness that declares none. */
  ownProvider?: string;
  /** Its model list as its last detection read it, with Models shown applied; absent while it cannot run, and from an earlier build. */
  models?: HarnessModelList;
}

/** A harness's model list on the page: where it came from, when it was read, why its last read failed, and each model with whether it shows. */
export interface HarnessModelList {
  from: 'listed' | 'catalog';
  at: number;
  error?: string;
  providers: ModelProvider[];
  models: ShownModel[];
}

export const harnessModelListSchema = objectOf<HarnessModelList>({ from: oneOf('listed', 'catalog'), at: numberSchema, error: absentOr(stringSchema), providers: arrayOf(modelProviderSchema), models: arrayOf(shownModelSchema) });

export interface HarnessStates {
  harnesses: HarnessState[];
}

/** `stale`: detect again each harness whose result is over ten minutes old; `all`: every harness, or only `harness`; `none`: only read. */
export type HarnessStatusInput = {
  refresh: 'none' | 'stale' | 'all';
  harness?: string;
};

const statusSchema = oneOf(...HARNESS_STATUSES);

export const harnessStateSchema = objectOf<HarnessState>({
  id: stringSchema,
  status: statusSchema,
  reason: nullOr(stringSchema),
  version: nullOr(stringSchema),
  minVersion: nullOr(stringSchema),
  found: nullOr(oneOf('override', 'path', 'location')),
  path: absentOr(stringSchema),
  signIn: nullOr(stringSchema),
  enabled: booleanSchema,
  checkedAt: nullOr(numberSchema),
  detected: absentOr(statusSchema),
  detectedReason: absentOr(nullOr(stringSchema)),
  signedIn: absentOr(nullOr(booleanSchema)),
  override: absentOr(booleanSchema),
  missing: absentOr(stringSchema),
  mark: absentOr(objectOf<NonNullable<HarnessState['mark']>>({ label: stringSchema, icon: stringSchema, color: absentOr(objectOf<{ light: string; dark: string }>({ light: stringSchema, dark: stringSchema })) })),
  runs: absentOr(oneOf('together', 'switch', 'terminal', 'structured')),
  program: objectOf<HarnessState['program']>({
    name: stringSchema,
    install: objectOf<HarnessState['program']['install']>({ url: stringSchema, command: absentOr(stringSchema) }),
    update: absentOr(stringSchema),
    signIn: absentOr(stringSchema),
  }),
  ownProvider: absentOr(stringSchema),
  models: absentOr(harnessModelListSchema),
});

/** Each registered harness as detection found it, after detecting again as `refresh` asks; answers once that detection ends. */
export const HARNESS_STATUS: Route<HarnessStatusInput, HarnessStates> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}harnesses/status`,
  input: objectOf<HarnessStatusInput>({ refresh: oneOf('none', 'stale', 'all'), harness: absentOr(stringSchema) }),
  response: objectOf<HarnessStates>({ harnesses: arrayOf(harnessStateSchema) }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};
