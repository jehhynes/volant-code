// The page's plugin routes: a plugin frame's files, served by the page key in their path as an artifact's are, and the calls its frame
// relays through the page to the plugin's own routes; and what an environment's `hello` says of its plugins.
import type { SourceIcon } from './listHeaderRoutes.js';
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { ArtifactRoute, Route } from './route.js';
import { absentOr, isObject, objectOf, stringSchema, textUpTo } from './schema.js';
import type { Schema } from './schema.js';

/** A plugin's icon: a codicon by its name, or SVG data as a source kind's. */
export type PluginIcon = { codicon: string } | SourceIcon;

/** A plugin as the page draws it, from its manifest: its ID, name, its app and its problem. */
export interface PluginSlots {
  id: string;
  name: string;
  /** Its app: the strip's icon, and the frame's file under the plugin's frame address, relative to its `ui` folder. */
  app?: { icon: PluginIcon; entry: string };
  /** Why it does not run here, which its slots show in place of its frame. */
  problem?: string;
}

const iconSchema: Schema<PluginIcon> = { parse: (value) => (isObject(value) && (typeof value['codicon'] === 'string' || typeof value['path'] === 'string') ? { value: value as unknown as PluginIcon } : { error: 'Expected an icon.' }) };

export const pluginSlotsSchema: Schema<PluginSlots> = objectOf<PluginSlots>({ id: stringSchema, name: stringSchema, app: absentOr(objectOf<{ icon: PluginIcon; entry: string }>({ icon: iconSchema, entry: stringSchema })), problem: absentOr(stringSchema) });

/** Any JSON value, which the plugin's own handler parses. */
const anySchema: Schema<unknown> = { parse: (value) => ({ value }) };

/** The longest answer a plugin's route may give, in characters of its JSON. */
export const PLUGIN_ANSWER_MAX = 1_000_000;

/** The file path under the plugin route of the frame's own script and stylesheet, which every plugin frame may load. */
export const FRAME_FILES = '_volant/';

/**
 * `GET /page/plugin/<page key>/<plugin ID>/<file>`: a file of a plugin's `ui` folder, or `_volant/ui.js` and `_volant/base.css`, under the
 * plugin CSP, which lets its scripts fetch nothing. 404 for any other name.
 */
export const PLUGIN_FILE: ArtifactRoute = {
  method: 'GET',
  path: '/page/plugin/',
  input: objectOf<{ name: string }>({ name: stringSchema }),
  response: 'artifact',
  connect: 'none',
  access: { scope: 'page', project: 'machine' },
};

export type PluginCallInput = {
  plugin: string;
  route: string;
  input?: unknown;
};

/**
 * `POST plugin-call`: runs a plugin's declared route with the frame's input, for the projects the page shows; its answer as `value`, or 409 with
 * the plugin's error, a timeout or an answer too large.
 */
export const PLUGIN_CALL: Route<PluginCallInput, { value: unknown }, 'POST'> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}plugin-call`,
  input: objectOf<PluginCallInput>({ plugin: textUpTo(100), route: textUpTo(100), input: anySchema }),
  response: objectOf<{ value: unknown }>({ value: anySchema }),
  access: { localOnly: false, scope: 'page', project: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The frame protocol's version, which `init` names. */
export const FRAME_PROTOCOL = 1;

/** The page's theme as a frame takes it: its scheme and its `--vc-*` variables' values. */
export interface FrameTheme {
  scheme: 'light' | 'dark';
  vars: Record<string, string>;
}

/** What a frame looks at: its environment, the page's checked projects, and whether the page has a phone's layout. */
export interface FrameContext {
  environment: { id: string; name: string };
  projects: string[];
  phone: boolean;
}
