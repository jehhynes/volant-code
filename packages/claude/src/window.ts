import { CLAUDE_ALIASES } from './settings.js';

/** A Claude model's context window, as Claude Code's model table gives it. */
interface ClaudeModel {
  window: number;
  /** The window with the `[1m]` suffix or the 1M beta, where larger than `window`. */
  long: number;
}

const K200 = 200_000;
const M1 = 1_000_000;
const CLAUDE_MODELS: Record<string, ClaudeModel> = {
  'claude-3-5-haiku': { window: K200, long: K200 },
  'claude-3-7-sonnet': { window: K200, long: M1 },
  'claude-haiku-4-5': { window: K200, long: K200 },
  'claude-sonnet-4': { window: K200, long: M1 },
  'claude-sonnet-4-0': { window: K200, long: M1 },
  'claude-sonnet-4-5': { window: K200, long: M1 },
  'claude-sonnet-4-6': { window: K200, long: M1 },
  'claude-opus-4': { window: K200, long: K200 },
  'claude-opus-4-0': { window: K200, long: K200 },
  'claude-opus-4-1': { window: K200, long: K200 },
  'claude-opus-4-5': { window: K200, long: K200 },
  'claude-opus-4-6': { window: K200, long: M1 },
  'claude-opus-4-7': { window: M1, long: M1 },
  'claude-opus-4-8': { window: M1, long: M1 },
  'claude-opus-5': { window: M1, long: M1 },
  'claude-opus-5-5': { window: M1, long: M1 },
  'claude-sonnet-5': { window: M1, long: M1 },
  'claude-sonnet-5-5': { window: M1, long: M1 },
  'claude-haiku-5-5': { window: M1, long: M1 },
  'claude-fable-5': { window: M1, long: M1 },
  'claude-fable-5-1': { window: M1, long: M1 },
  'claude-fable-5-2': { window: M1, long: M1 },
  'claude-mythos-5': { window: M1, long: M1 },
  'claude-mythos-5-1': { window: M1, long: M1 },
  'claude-mythos-5-2': { window: M1, long: M1 },
};

/** The model IDs the table knows, oldest first within each family. */
export function claudeModelIds(): string[] {
  return Object.keys(CLAUDE_MODELS);
}

/**
 * A Claude model's entry: its ID without a harness prefix (`anthropic.`, `us.anthropic.`), a date suffix or a `[1m]` suffix; with the suffix,
 * its long window. Null for a model Volant Code does not know.
 */
export function claudeModel(model: string | null | undefined): ClaudeModel | null {
  if (typeof model !== 'string') {
    return null;
  }

  const long = /\[1m\]\s*$/i.test(model);
  const id = model.trim().toLowerCase().replace(/\[1m\]$/, '').replace(/^(?:[a-z]{2}\.)?anthropic\./, '').replace(/[-@]\d{8}(?:-v\d+(?::\d+)?)?$/, '').replace(/-v\d+(?::\d+)?$/, '');
  const known = CLAUDE_MODELS[id];

  return known === undefined ? null : long ? { ...known, window: known.long } : known;
}

/**
 * A Claude model's context window, from the model table: a model ID's own, or an alias's, which follows its family's
 * newest model; null for a model the table does not know.
 */
export function claudeWindow(model: string): number | null {
  const known = claudeModel(model);

  if (known !== null) {
    return known.window;
  }

  const alias = /^(\w+)(\[1m\])?$/i.exec(model.trim());

  if (alias === null || !CLAUDE_ALIASES.includes(model.trim().toLowerCase())) {
    return null;
  }

  const newest = claudeModelIds().filter((id) => id.startsWith(`claude-${alias[1]!.toLowerCase()}-`)).at(-1);

  return newest === undefined ? null : claudeModel(`${newest}${alias[2] ?? ''}`)!.window;
}
