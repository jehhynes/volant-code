// Drops settings.json's top-level keys of settings that no longer exist, which the parse would otherwise refuse as unknown.

type JsonObject = Record<string, unknown>;

/** The removed settings' keys, with why each went, for the log. */
const REMOVED: Readonly<Record<string, string>> = {
  primaryRepo: 'rows name every repository',
};

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** settings.json's value without the removed settings' keys, with a line for each; null when it holds none. */
export function dropRemovedSettings(file: unknown): { value: JsonObject; lines: string[] } | null {
  if (!isObject(file)) {
    return null;
  }

  const removed = Object.keys(REMOVED).filter((key) => Object.hasOwn(file, key));

  if (removed.length === 0) {
    return null;
  }

  const value = { ...file };

  for (const key of removed) {
    delete value[key];
  }

  return { value, lines: removed.map((key) => `dropped ${key}, which is no longer a setting: ${REMOVED[key]}.`) };
}
