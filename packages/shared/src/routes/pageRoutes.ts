import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { DownloadRoute, PublicReadRoute, Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, isObject, objectOf, oneOf, stringSchema, type Schema } from './schema.js';

/**
 * The protocol a page and an environment speak (docs/multi-environment.md § The page and its environments): each side states its own version,
 * the oldest version of the other side it works with, and the capabilities it supports. Builds need not match.
 */
export interface Protocol {
  version: number;
  oldest: number;
  capabilities: string[];
}

/** This build's protocol, the page's and the server's alike. */
export const PROTOCOL: Protocol = { version: 4, oldest: 4, capabilities: ['notice', 'start-elsewhere', 'start-choice', 'projects', 'auto-pair', 'plugins', 'pair-both', 'plugin-install', 'native-plugins', 'session-message', 'session-new', 'subagents', 'project-manager', 'plugin-message'] };

export const protocolSchema: Schema<Protocol> = objectOf<Protocol>({ version: integerSchema, oldest: integerSchema, capabilities: arrayOf(stringSchema) });

/**
 * Whether two sides' protocols work together, or which side is too old: `environment` when the environment's version is below the page's oldest,
 * `page` when the page's is below the environment's oldest. An environment that states no protocol is older than every page that checks one.
 */
export function protocolFit(page: Protocol, environment: Protocol | null): 'fits' | 'environment' | 'page' {
  // A declaration whose oldest is past its version is malformed, read as too old.
  if (environment === null || environment.oldest > environment.version || environment.version < page.oldest) {
    return 'environment';
  }

  return page.version < environment.oldest ? 'page' : 'fits';
}

/** The icons an environment may show for itself, chosen in its Settings, in their grid's order: the systems' marks, then Lucide's. */
export const ENVIRONMENT_ICONS = ['windows', 'apple', 'linux', 'monitor', 'laptop', 'server', 'cloud', 'house', 'building-2', 'school', 'plane', 'user', 'flask-conical', 'hammer', 'presentation', 'users'] as const;
export type EnvironmentIcon = (typeof ENVIRONMENT_ICONS)[number];

/** An environment's icon as read: one not in the set, such as none, an older server's or a stored `vm`, is `fallback`, Desktop by default. */
export const environmentIcon = (value: unknown, fallback: EnvironmentIcon = 'monitor'): EnvironmentIcon => (ENVIRONMENT_ICONS as readonly unknown[]).includes(value) ? (value as EnvironmentIcon) : fallback;

export interface PagePing {
  build: string;
  signedIn: boolean;
  /** The environment's ID (step 1), and its protocol; absent from a server older than both. */
  environment?: string | undefined;
  /** The environment's icon; absent from an older server. */
  icon?: string | undefined;
  protocol?: Protocol | undefined;
  /** The request came from the environment's own computer, which may pair devices and open VS Code. */
  local?: boolean | undefined;
  /** The browser's sign-in is one whose device Devices turned off; absent otherwise. */
  deviceOff?: boolean | undefined;
}

export const PAGE_PING = {
  method: 'GET',
  path: '/page/ping',
  input: objectOf({}),
  response: objectOf<PagePing>({ build: stringSchema, signedIn: booleanSchema, environment: absentOr(stringSchema), icon: absentOr(stringSchema), protocol: absentOr(protocolSchema), local: absentOr(booleanSchema), deviceOff: absentOr(booleanSchema) }),
  access: { scope: 'none', localOnly: false, cookie: 'optional' },
  cache: 'no-store',
  timeoutMs: 5_000,
} satisfies PublicReadRoute<object, PagePing>;

/** What an environment answers a page that paired with it: its ID and its protocol. */
export interface PagePaired {
  environment: string;
  protocol: Protocol;
}

/**
 * Pairs another environment's page with this one: the page at its own origin posts a pairing code this environment gave out, and gets a sign-in
 * cookie for that origin (multi-environment.md § The page and its environments). Only through an allowed remote host and Tailscale login.
 */
export const PAGE_PAIR_PAGE = {
  method: 'POST',
  path: '/v1/page/pair-page',
  input: objectOf<{ code: string }>({ code: stringSchema }),
  response: objectOf<PagePaired>({ environment: stringSchema, protocol: protocolSchema }),
  access: { scope: 'none', localOnly: false },
  timeoutMs: 10_000,
} satisfies Route<{ code: string }, PagePaired, 'POST'>;

/**
 * Asks the page's own environment for a pairing code from the environment `environment`, which it holds a pairing with, for this page's device
 * (multi-environment.md § Auto pairing); the page redeems it with `PAGE_PAIR_PAGE`.
 */
export const PAGE_PAIR_CODE: Route<{ environment: string }, { code: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-pair-code`,
  input: expecting('Expected {pageKey, environment}.', objectOf<{ environment: string }>({ environment: stringSchema })),
  response: objectOf<{ code: string }>({ code: stringSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: 30_000,
};

/** Sets the icon every device shows for this environment. */
export const ENVIRONMENT_ICON: Route<{ icon: EnvironmentIcon }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-environment-icon`,
  input: expecting(`Expected {pageKey, icon}, one of ${ENVIRONMENT_ICONS.join(', ')}.`, objectOf<{ icon: EnvironmentIcon }>({ icon: oneOf(...ENVIRONMENT_ICONS) })),
  response: { parse: (value) => (isObject(value) && value['done'] === true ? { value: { done: true } } : { error: 'Expected {done}.' }) },
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

const shortcutBrowser = oneOf('chrome', 'edge');
const shortcutInstallation = oneOf('standard', 'user', 'program-files', 'program-files-x86');

export interface WindowsShortcut {
  system?: never;
  browser: 'chrome' | 'edge';
  profile: string;
  installation: 'standard' | 'user' | 'program-files' | 'program-files-x86';
  icon: string;
}

export interface LinuxShortcut {
  system: 'linux';
  profile: string;
  icon: string;
}

const shortcutQuery: Schema<WindowsShortcut | LinuxShortcut> = {
  parse(value) {
    const error = 'Invalid shortcut options. Choose a supported browser, a profile directory and a supported installation location.';
    if (typeof value !== 'string') return { error };

    const query = new URLSearchParams(value);
    const system = query.get('system');
    const keys = system === 'linux' ? ['system', 'browser', 'profile', 'icon'] : ['browser', 'profile', 'installation', 'icon'];
    for (const key of query.keys()) {
      if (!keys.includes(key) || query.getAll(key).length !== 1) return { error };
    }

    const profile = query.get('profile') || 'Default';
    const icon = query.get('icon') ?? '';
    const browser = shortcutBrowser.parse(query.get('browser') ?? 'chrome');
    if ('error' in browser || icon.length > 240) return { error };

    if (system === 'linux') {
      if (browser.value !== 'chrome' || !/^(?!\.\.?$)[A-Za-z0-9_ .-]{1,80}$/.test(profile) ||
          !/^\/[^\x00-\x1f\x7f"$`\\%]+\.png$/.test(icon) || icon.split('/').includes('..')) return { error };
      return { value: { system, profile, icon } };
    }

    const installation = shortcutInstallation.parse(query.get('installation') ?? 'standard');
    if ('error' in installation || !/^[A-Za-z0-9_ -]{1,80}$/.test(profile) ||
        (icon !== '' && !/^[A-Za-z]:\\[^<>:"|?*%\x00-\x1f]+\.ico$/i.test(icon))) return { error };
    return { value: { browser: browser.value, profile, installation: installation.value, icon } };
  },
};

export const APP_SHORTCUT = {
  method: 'GET',
  path: '/page/volant-shortcut.zip',
  input: shortcutQuery,
  response: 'download',
  mime: 'application/zip',
  filename: 'volant-shortcut.zip',
  access: { scope: 'none', localOnly: false },
} satisfies DownloadRoute<WindowsShortcut | LinuxShortcut>;

export const EXTENSION_DOWNLOAD = {
  method: 'GET',
  path: '/page/volant-extension.zip',
  input: stringSchema,
  response: 'download',
  mime: 'application/zip',
  filename: 'volant-extension.zip',
  access: { scope: 'none', localOnly: false },
} satisfies DownloadRoute<string>;
