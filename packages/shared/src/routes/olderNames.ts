import type { Schema } from './schema.js';

// Wire names from before "provider" became "harness". A server writes each beside its current name, and a page reads it where the current name
// is absent, so a page and an environment of either build work together within the protocol window (PROTOCOL in pageRoutes.ts). Both go once
// `PROTOCOL.oldest` passes the first version that sends no older name.

/** Each current wire name with its older name. */
const OLDER_NAMES: readonly (readonly [current: string, older: string])[] = [
  ['harness', 'provider'],
  ['harnesses', 'providers'],
  ['defaultHarness', 'defaultProvider'],
  ['harnessLabel', 'providerLabel'],
];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a value under one of these names is a harness on the wire: an ID or label, a row's `{id, live}`, or a list of harness descriptors.
 * Anything else, such as Settings' list of harness IDs or settings.json's own keys, keeps its one name.
 */
function isHarnessValue(name: string, value: unknown): boolean {
  if (name === 'harnesses') {
    return Array.isArray(value) && value.every((entry) => isObject(entry) && typeof entry['id'] === 'string' && typeof entry['label'] === 'string');
  }

  return typeof value === 'string' || (name === 'harness' && isObject(value) && typeof value['id'] === 'string' && typeof value['live'] === 'boolean');
}

/**
 * Keys whose values belong to settings.json or to a plugin's declarations, where a `provider` or `harness` key is that owner's own word: settings.json
 * itself, declared fields and their choices and labels, and a source's description of itself.
 */
const OWNED = new Set(['settings', 'fields', 'sourceFields', 'harnessSettings', 'options', 'optionLabels', 'identity']);

/** `value` with `from`'s names copied to `to`'s where `to`'s is absent, in every object inside it but those under an `OWNED` key. */
function copied(value: unknown, pairs: readonly (readonly [from: string, to: string])[]): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => copied(entry, pairs));
  }

  if (!isObject(value)) {
    return value;
  }

  const out: Json = {};

  for (const [key, entry] of Object.entries(value)) {
    out[key] = OWNED.has(key) ? entry : copied(entry, pairs);
  }

  for (const [from, to] of pairs) {
    const current = pairs === OLDER_NAMES ? from : to;

    if (Object.hasOwn(out, from) && !Object.hasOwn(out, to) && isHarnessValue(current, out[from])) {
      out[to] = out[from];
    }
  }

  return out;
}

const CURRENT_NAMES = OLDER_NAMES.map(([current, older]) => [older, current] as const);

/** A page reply or event with each older name beside its current one, for a page of an earlier build. */
export function withOlderNames(value: unknown): unknown {
  return copied(value, OLDER_NAMES);
}

/** A reply or event from an environment of an earlier build with each current name taken from its older one. */
export function withCurrentNames(value: unknown): unknown {
  return copied(value, CURRENT_NAMES);
}

/** A request body with its harness also under its older name, for an environment of an earlier build, which reads only that one. */
export function withOlderHarness<T extends { harness?: string | undefined }>(input: T): T & { provider?: string } {
  return input.harness === undefined ? input : { ...input, provider: input.harness };
}

/**
 * A request's schema that also takes its harness under the older name `provider`, from a page of an earlier build; a body naming two different
 * harnesses is refused.
 */
export function acceptingOlderHarness<T>(schema: Schema<T>): Schema<T> {
  return {
    parse: (value) => {
      if (!isObject(value) || !Object.hasOwn(value, 'provider')) {
        return schema.parse(value);
      }

      const { provider, ...rest } = value;

      if (Object.hasOwn(rest, 'harness') && rest['harness'] !== provider) {
        return { error: 'harness and provider name different harnesses.' };
      }

      return schema.parse({ harness: provider, ...rest });
    },
  };
}
