// Models as harnesses offer them, the preferences that choose one, and what a session launched with.
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, recordOf, stringSchema } from './routes/schema.js';
import type { Schema } from './routes/schema.js';

/** A model as a preference names it: a pinned ID (an alias or a custom ID included), or the newest of a family. */
export type ModelRef = { id: string } | { follow: string };

/** A stored preference: a session's own choice, a playbook's, triage's or a harness's in Settings. Each absent field inherits. */
export interface ModelPreference {
  /** An override carried with the harness choice for the next start. */
  permission?: { harness: string; mode: string };
  harness?: string;
  model?: ModelRef;
  effort?: string;
  speed?: string;
}

const capital = (word: string): string => `${word[0]!.toUpperCase()}${word.slice(1)}`;

/**
 * A model ID as the page names it where no harness list labels it: `claude-opus-5-5` (with or without a date suffix) as Opus 5.5,
 * `gpt-5.5-codex` as GPT-5.5 Codex; any other ID as itself.
 */
export function modelName(id: string): string {
  const bare = id.replace(/-\d{8}$/, '');
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(bare);

  if (claude !== null) return `${capital(claude[1]!)} ${[claude[2], claude[3]].filter((part) => part !== undefined).join('.')}`;

  const gpt = /^gpt-(\d[\w.]*)((?:-[a-z]+)*)$/.exec(bare);

  return gpt === null ? id : [`GPT-${gpt[1]}`, ...gpt[2]!.split('-').filter((word) => word !== '').map(capital)].join(' ');
}

/** A company that makes models, declared by the harness modules that list its models. */
export interface ModelProvider {
  id: string;
  label: string;
}

/** A model as one harness offers it. `id` is opaque and the harness's own; shared code parses it only in `modelName`, for display. */
export interface HarnessModel {
  harness: string;
  id: string;
  label: string;
  /** A key shared by the same model in several harnesses, only where the module has verified the match. */
  model?: string;
  /** Its `ModelProvider` ID; absent when the module cannot place it. */
  provider?: string;
  /** Its family, such as `opus`, for showing and following the newest. */
  family?: string;
  generation?: string;
  /** A native alias that follows its family's newest, such as Claude's `opus`. */
  alias?: boolean;
  /** False for image and other models not for coding; null when unknown, which counts as coding. */
  coding: boolean | null;
  contextWindow?: number;
  /** The efforts it takes, lowest first; empty when it takes none. */
  efforts: string[];
  /** The effort it runs at where none chosen applies to it. */
  defaultEffort?: string;
  /** Its speeds, `standard` first, or none when it has one. */
  speeds: string[];
  /** A speed's label where it is not the speed itself, such as `priority` → Fast. */
  speedLabels?: Record<string, string>;
  /** The speed it runs at where none chosen applies to it, where the harness names one, such as Codex's `priority`. */
  defaultSpeed?: string;
  /** The model the harness marks, which fills in Settings' model for the harness once. */
  isDefault: boolean;
  /** Where the entry came from: the harness's list, the module's catalog, or a settings value no list has. */
  from: 'listed' | 'catalog' | 'configured';
  /** The harness hides it from its own picker. */
  hidden: boolean;
  /** Served by the harness's own sign-in or by a configured endpoint; null when unknown. */
  via: 'sign-in' | 'endpoint' | null;
}

/** A harness's model list: where it came from, when it was read, and why its last read failed, if it did. */
export interface HarnessModels {
  from: 'listed' | 'catalog';
  at: number;
  models: HarnessModel[];
  providers: ModelProvider[];
  error?: string;
}

/** What a session launched with: its harness, what was asked for, the ID passed, its effort and speed (null where the model takes none). */
export interface ModelChoice {
  harness: string;
  requested: ModelRef;
  launched: string;
  effort: string | null;
  speed: string | null;
}

/**
 * What decides whether a harness model shows: an alias, which lists never show; not for coding; hidden by its harness; the operator's switch
 * on it or on its model provider; another company's, served through an endpoint or with the harness's own sign-in; an older generation; the
 * newest.
 */
export const SHOWN_RULES = ['alias', 'not-coding', 'harness-hidden', 'you', 'provider', 'endpoint', 'other-company', 'older', 'newest'] as const;
export type ShownRule = (typeof SHOWN_RULES)[number];

export type ShownModel = HarnessModel & { shown: boolean; rule: ShownRule };

/** The speed of a harness model's standard tier, which asks for no faster one. */
export const STANDARD_SPEED = 'standard';

/** A switch's stored value on a harness model or a model provider; absent means the rule below decides. */
export const SHOWN_VALUES: readonly string[] = ['shown', 'hidden'];

const harnessModelSchema = objectOf<HarnessModel>({
  harness: stringSchema,
  id: stringSchema,
  label: stringSchema,
  model: absentOr(stringSchema),
  provider: absentOr(stringSchema),
  family: absentOr(stringSchema),
  generation: absentOr(stringSchema),
  alias: absentOr(booleanSchema),
  coding: nullOr(booleanSchema),
  contextWindow: absentOr(numberSchema),
  efforts: arrayOf(stringSchema),
  defaultEffort: absentOr(stringSchema),
  speeds: arrayOf(stringSchema),
  speedLabels: absentOr(recordOf(stringSchema)),
  defaultSpeed: absentOr(stringSchema),
  isDefault: booleanSchema,
  from: oneOf('listed', 'catalog', 'configured'),
  hidden: booleanSchema,
  via: nullOr(oneOf('sign-in', 'endpoint')),
});

export const shownModelSchema: Schema<ShownModel> = {
  parse: (value) => {
    const model = harnessModelSchema.parse(value);

    if ('error' in model) return model;

    const extra = objectOf<{ shown: boolean; rule: ShownRule }>({ shown: booleanSchema, rule: oneOf(...SHOWN_RULES) }).parse(value);

    return 'error' in extra ? extra : { value: { ...model.value, ...extra.value } };
  },
};

export const modelProviderSchema = objectOf<ModelProvider>({ id: stringSchema, label: stringSchema });

/** A model reference on the wire or in the store: `{ id }` or `{ follow }`, each a non-empty name of up to 200 characters. */
export const modelRefSchema: Schema<ModelRef> = {
  parse: (value) => {
    const name = (one: unknown): one is string => typeof one === 'string' && one.trim() !== '' && one.length <= 200;

    if (typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 1) {
      const { id, follow } = value as { id?: unknown; follow?: unknown };

      if (name(id)) return { value: { id } };
      if (name(follow)) return { value: { follow } };
    }

    return { error: 'Expected a model: {id} or {follow}.' };
  },
};

/** An effort or speed: a name of up to 40 characters. */
const levelSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && value.trim() !== '' && value.length <= 40 ? { value } : { error: 'Expected an effort or speed.' }) };

/** A preference on the wire or in the store; an older environment's `"default"` model reads as unset. */
export const modelPreferenceSchema: Schema<ModelPreference> = {
  parse: (value) => {
    const { model, ...rest } = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

    if (model === 'default') value = rest;

    const parsed = objectOf<ModelPreference>({ harness: absentOr(stringSchema), permission: absentOr(objectOf({ harness: stringSchema, mode: levelSchema })), model: absentOr(modelRefSchema), effort: absentOr(levelSchema), speed: absentOr(levelSchema) }).parse(value);

    if ('error' in parsed) return parsed;

    // Absent fields stay absent, so an inherited one stays inherited.
    return { value: Object.fromEntries(Object.entries(parsed.value).filter(([, one]) => one !== undefined)) as ModelPreference };
  },
};

/**
 * A model setting's value as a reference: a non-empty string is a pinned ID; `{ "follow": family }` follows the family's newest; undefined for
 * an empty or absent value, which inherits, and for `"default"`, which older builds wrote for the harness's own choice.
 */
export function modelRefOf(value: unknown): ModelRef | undefined {
  if (typeof value === 'string') {
    const id = value.trim();

    return id === '' || id === 'default' ? undefined : { id };
  }

  const parsed = modelRefSchema.parse(value);

  return 'error' in parsed ? undefined : parsed.value;
}

/** A model reference as a model setting stores it: a pinned ID as its string, `{ follow }` as is. */
export function storedModelRef(ref: ModelRef): string | { follow: string } {
  return 'id' in ref ? ref.id : { follow: ref.follow };
}

/**
 * The fields a running session can switch, each on its own; `restarts` when a switch of its model stops the session's process and resumes it on
 * the choice, while its effort and speed still switch in place, unless `effortRestarts` says a switch of its effort restarts it too.
 */
export interface SwitchFields {
  model: boolean;
  effort: boolean;
  speed: boolean;
  restarts?: true;
  effortRestarts?: true;
}

/** What a running session's model, effort and speed are: an ID (null where an older session's harness has not named it), and null for none. */
export interface RunningModel {
  model: string | null;
  effort: string | null;
  speed: string | null;
}

/** A switch the page asks for in a running session: each absent field unchanged, a null effort or speed the model's listed one. */
export interface SwitchRequest {
  model?: ModelRef;
  effort?: string | null;
  speed?: string | null;
}

export const switchRequestSchema: Schema<SwitchRequest> = {
  parse: (value) => {
    const parsed = objectOf<SwitchRequest>({ model: absentOr(modelRefSchema), effort: absentOr(nullOr(levelSchema)), speed: absentOr(nullOr(levelSchema)) }).parse(value);

    if ('error' in parsed) return parsed;

    return { value: Object.fromEntries(Object.entries(parsed.value).filter(([, one]) => one !== undefined)) as SwitchRequest };
  },
};
