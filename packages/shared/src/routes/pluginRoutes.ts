// The page's plugin routes: the calls a page module makes to its plugin's routes, what an environment's `hello` says of its plugins, the page
// module's address, and the plugin's page event.
import type { StreamEvent } from './event.js';
import type { SourceIcon } from './listHeaderRoutes.js';
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, isObject, nullOr, objectOf, stringSchema, textUpTo, trueSchema } from './schema.js';
import type { Schema } from './schema.js';

/** A plugin's icon: a codicon by its name, or SVG data as a source kind's. */
export type PluginIcon = { codicon: string } | SourceIcon;

/** What a page imports of a plugin with a page module: the hash its address names (null while off), and its app's strip icon. */
export interface NativePlugin {
  hash: string | null;
  off?: true;
  app?: { icon: PluginIcon };
}

/**
 * A plugin as the page draws it: its ID and name, its page module and app (`native`, which an older page reads past, since its `app` held a
 * frame), and its problem.
 */
export interface PluginSlots {
  id: string;
  name: string;
  native?: NativePlugin;
  /** Why it does not run here, which its contributions show in their place. */
  problem?: string;
}

const iconSchema: Schema<PluginIcon> = { parse: (value) => (isObject(value) && (typeof value['codicon'] === 'string' || typeof value['path'] === 'string') ? { value: value as unknown as PluginIcon } : { error: 'Expected an icon.' }) };

const nativeSchema: Schema<NativePlugin> = objectOf<NativePlugin>({ hash: nullOr(stringSchema), off: absentOr(trueSchema), app: absentOr(objectOf<{ icon: PluginIcon }>({ icon: iconSchema })) });

export const pluginSlotsSchema: Schema<PluginSlots> = objectOf<PluginSlots>({ id: stringSchema, name: stringSchema, native: absentOr(nativeSchema), problem: absentOr(stringSchema) });

/** The page module's address under the page, by its plugin's ID and hash: the hash makes each build a new module. */
export const pluginPagePath = (id: string, hash: string): string => `/page/plugin/${encodeURIComponent(id)}.mjs?h=${encodeURIComponent(hash)}`;

/** A plugin's page event, which its server module sends to one page through `pages.send` and its page module takes through `host.on`. */
export const PLUGIN_EVENT: StreamEvent<'plugin', { plugin: string; data: unknown }> = {
  name: 'plugin',
  payload: objectOf<{ plugin: string; data: unknown }>({ plugin: stringSchema, data: { parse: (value) => ({ value }) } }),
};

/** Any JSON value, which the plugin's own handler parses. */
const anySchema: Schema<unknown> = { parse: (value) => ({ value }) };

/** The longest answer a plugin's route may give, in characters of its JSON. */
export const PLUGIN_ANSWER_MAX = 1_000_000;

export type PluginCallInput = {
  plugin: string;
  route: string;
  input?: unknown;
};

/**
 * `POST plugin-call`: runs a route of a plugin's instance with its page module's input; its answer as `value`, or 409 with
 * the plugin's error, a timeout or an answer too large. A plugin is the machine's, so a page that shows none of its projects calls it too; the work items the plugin can read are the
 * page's projects' alone (`PluginCall`).
 */
export const PLUGIN_CALL: Route<PluginCallInput, { value: unknown }, 'POST'> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-call`,
  input: objectOf<PluginCallInput>({ plugin: textUpTo(100), route: textUpTo(100), input: anySchema }),
  response: objectOf<{ value: unknown }>({ value: anySchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};
