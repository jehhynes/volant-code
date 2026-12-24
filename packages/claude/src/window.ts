/** A Claude model's context window, as Claude Code's model table gives it. */
interface ClaudeModel {
  window: number;
  /** The window with the `[1m]` suffix or the 1M beta, where larger than `window`. */
  long: number;
}

const K200 = 200_000;
const M1 = 1_000_000;
/** The known models, oldest first within each family. */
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

/**
 * A Claude model's entry: its ID without a harness prefix (`anthropic.`, `us.anthropic.`), a date suffix or a `[1m]` suffix; with the suffix,
 * its long window. A family's alias (`opus`), and a model newer than the table, take the entry of the family's newest listed model. Null for a
 * family the table does not list.
 */
export function claudeModel(model: string | null | undefined): ClaudeModel | null {
  if (typeof model !== 'string') {
    return null;
  }

  const long = /\[1m\]\s*$/i.test(model);
  const id = model.trim().toLowerCase().replace(/\[1m\]$/, '').replace(/^(?:[a-z]{2}\.)?anthropic\./, '').replace(/[-@]\d{8}(?:-v\d+(?::\d+)?)?$/, '').replace(/-v\d+(?::\d+)?$/, '');
  const family = /^(?:claude-([a-z]+)-\d+(?:-\d+)?|([a-z]+))$/.exec(id);
  const newest = family === null ? undefined : Object.keys(CLAUDE_MODELS).filter((one) => one.startsWith(`claude-${family[1] ?? family[2]}-`)).at(-1);
  const known = CLAUDE_MODELS[id] ?? (newest === undefined ? undefined : CLAUDE_MODELS[newest]);

  return known === undefined ? null : long ? { ...known, window: known.long } : known;
}

/** A Claude model's context window, or null for a model of a family the table does not list. */
export function claudeWindow(model: string): number | null {
  return claudeModel(model)?.window ?? null;
}
