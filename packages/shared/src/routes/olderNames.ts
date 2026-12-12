import { PAGE_COMMAND_PATH } from './route.js';
import type { Schema } from './schema.js';

// Wire names from before "provider" became "harness". A server writes each beside its current name, and a page reads it where the current name
// is absent, so a page and an environment of either build work together within the protocol window (PROTOCOL in pageRoutes.ts). Builds of
// protocol 2 before the rename send only the older names: remove this module once `PROTOCOL.oldest` is 3 or more.

type Json = Record<string, unknown>;
type Names = readonly (readonly [current: string, older: string])[];

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const HARNESS: Names = [['harness', 'provider']];
const HARNESS_LIST: Names = [['defaultHarness', 'defaultProvider'], ['harnesses', 'providers']];

/** Where a declared shape whose fields were renamed sits in a payload: its path, `*` for each entry of a list, and its renamed fields. */
interface Place {
  readonly path: readonly string[];
  readonly names: Names;
}

const rows = (...path: string[]): Place => ({ path: [...path, '*'], names: HARNESS });
/** A list's groups' rows (`PageRow`). */
const groupRows = rows('groups', '*', 'rows');
/** The list's header (`PageHeader`). */
const header: Place = { path: ['header'], names: [['harnesses', 'providers']] };
/** A work item's entry (`WorkItemEntry`) and its earlier sessions (`SessionEntry`) at `path`. */
const workItem = (...path: string[]): Place[] => [{ path, names: HARNESS }, rows(...path, 'sessions')];

/**
 * Each event, by name, and each reply, by its route's path, that carries a shape whose fields were renamed, with where. Only these places gain
 * a name: every other value, an open dictionary such as Settings' source labels or the harness list's models by harness ID included, is left as
 * it is, whatever its keys spell.
 */
const PLACES: Readonly<Record<string, readonly Place[]>> = {
  hello: [groupRows, header, ...workItem('scope', 'workItem'), rows('sessions')],
  list: [groupRows, header],
  scope: workItem('scope', 'workItem'),
  'work-item': workItem('workItem'),
  session: [{ path: ['session'], names: HARNESS }],
  [`${PAGE_COMMAND_PATH}harnesses`]: [{ path: [], names: HARNESS_LIST }],
  [`${PAGE_COMMAND_PATH}providers`]: [{ path: [], names: HARNESS_LIST }],
  [`${PAGE_COMMAND_PATH}handoff-preview`]: [{ path: ['targets', '*'], names: [['harness', 'provider'], ['harnessLabel', 'providerLabel']] }],
  [`${PAGE_COMMAND_PATH}context-details`]: [{ path: ['details'], names: HARNESS }],
  [`${PAGE_COMMAND_PATH}page-search`]: [rows('rows')],
  '/v1/page/list': [groupRows],
};

/** `value` with the object at `path` given `names` copied from `from` to `to` where `to` is absent; unchanged parts are the same objects. */
function copiedAt(value: unknown, path: readonly string[], names: Names, direction: 'older' | 'current'): unknown {
  if (path.length === 0) {
    if (!isObject(value)) {
      return value;
    }

    let out: Json | null = null;

    for (const [current, older] of names) {
      const [from, to] = direction === 'older' ? [current, older] : [older, current];

      if (Object.hasOwn(value, from) && !Object.hasOwn(value, to)) {
        out ??= { ...value };
        out[to] = value[from];
      }
    }

    return out ?? value;
  }

  const [step, ...rest] = path as [string, ...string[]];

  if (step === '*') {
    if (!Array.isArray(value)) {
      return value;
    }

    const entries = value.map((entry) => copiedAt(entry, rest, names, direction));

    return entries.some((entry, index) => entry !== value[index]) ? entries : value;
  }

  if (!isObject(value) || !Object.hasOwn(value, step)) {
    return value;
  }

  const next = copiedAt(value[step], rest, names, direction);

  return next === value[step] ? value : { ...value, [step]: next };
}

function copied(name: string, value: unknown, direction: 'older' | 'current'): unknown {
  return (PLACES[name] ?? []).reduce((out, place) => copiedAt(out, place.path, place.names, direction), value);
}

/** The payload of event `name`, or the reply of the route at path `name`, with each older name beside its current one, for a page of an earlier build. */
export function withOlderNames(name: string, value: unknown): unknown {
  return copied(name, value, 'older');
}

/** The payload of event `name`, or the reply of the route at path `name`, from an environment of an earlier build, with each current name taken from its older one. */
export function withCurrentNames(name: string, value: unknown): unknown {
  return copied(name, value, 'current');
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
