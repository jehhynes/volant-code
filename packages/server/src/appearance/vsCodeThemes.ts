// VS Code's color themes on this computer, for Import VS Code theme…: the themes in the extensions VS Code, VS Code Insiders and VSCodium
// installed and ship, and a theme file read as VS Code reads it, JSONC with its `include` chain resolved.
import { t } from '@volant/shared/language/serverTexts';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { parse, printParseErrorCode } from 'jsonc-parser';
import type { ParseError } from 'jsonc-parser';
import type { VsCodeTheme } from '@volant/domain/theme/adapter';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import type { VsCodeThemeView } from '@volant/shared/routes/themeRoutes';

/** Where to look: the home folder, the platform and the environment variables naming its folders and PATH. */
interface VsCodePlaces {
  home: string;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
}

/** Each product's folder names: its extensions folder in home, its user-data folder, its install folders and its command. */
const PRODUCTS = [
  { name: 'VS Code', dot: '.vscode', server: '.vscode-server', user: 'Code', windows: 'Microsoft VS Code', mac: 'Visual Studio Code.app', linux: ['/usr/share/code', '/snap/code/current/usr/share/code'], command: 'code' },
  { name: 'VS Code Insiders', dot: '.vscode-insiders', server: '.vscode-server-insiders', user: 'Code - Insiders', windows: 'Microsoft VS Code Insiders', mac: 'Visual Studio Code - Insiders.app', linux: ['/usr/share/code-insiders', '/snap/code-insiders/current/usr/share/code-insiders'], command: 'code-insiders' },
  { name: 'VSCodium', dot: '.vscode-oss', server: '.vscodium-server', user: 'VSCodium', windows: 'VSCodium', mac: 'VSCodium.app', linux: ['/usr/share/codium', '/snap/codium/current/usr/share/codium'], command: 'codium' },
] as const;

type Product = (typeof PRODUCTS)[number];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
const schemeOf = (uiTheme: unknown): BackgroundScheme => (uiTheme === 'vs' || uiTheme === 'hc-light' ? 'light' : 'dark');

/** A JSON or JSONC file (comments and trailing commas allowed) as an object; throws naming the file and the line of a syntax error. */
export function readJsonc(path: string): Record<string, unknown> {
  const text = readFileSync(path, 'utf8');
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });

  if (errors.length > 0) {
    const line = text.slice(0, errors[0]!.offset).split('\n').length;

    throw new Error(t('settings.themeFile.atLine.error', { file: path, line: String(line), why: printParseErrorCode(errors[0]!.error) }));
  }

  if (!isObject(value)) throw new Error(t('settings.themeFile.notObject.error', { file: path }));
  return value;
}

/** An extension's color themes: its ID, version and each theme's label, `id`, uiTheme and absolute path, labels taken from package.nls.json. */
function extensionThemes(folder: string): { extension: string; version: string; themes: { label: string; settingsId: string; scheme: BackgroundScheme; path: string }[] } | null {
  let manifest: Record<string, unknown>;

  try {
    manifest = readJsonc(join(folder, 'package.json'));
  } catch {
    return null;
  }

  const contributes = isObject(manifest['contributes']) ? manifest['contributes'] : {};
  const themes = Array.isArray(contributes['themes']) ? contributes['themes'].filter(isObject) : [];

  if (themes.length === 0) return null;
  let nls: Record<string, unknown> = {};

  try {
    if (existsSync(join(folder, 'package.nls.json'))) nls = readJsonc(join(folder, 'package.nls.json'));
  } catch {
    // Labels then show as their %key%.
  }

  const localized = (text: string): string => {
    const key = /^%(.+)%$/.exec(text)?.[1];
    const value = key === undefined ? text : nls[key];

    return typeof value === 'string' ? value : isObject(value) && typeof value['message'] === 'string' ? value['message'] : text;
  };

  return {
    extension: `${String(manifest['publisher'] ?? 'unknown')}.${String(manifest['name'] ?? basename(folder))}`,
    version: String(manifest['version'] ?? ''),
    themes: themes.flatMap((theme) => {
      if (typeof theme['path'] !== 'string') return [];
      const label = typeof theme['label'] === 'string' ? localized(theme['label']) : basename(theme['path']);

      return [{ label, settingsId: typeof theme['id'] === 'string' ? theme['id'] : label, scheme: schemeOf(theme['uiTheme']), path: resolve(folder, theme['path']) }];
    }),
  };
}

/** Folders under `root` holding `resources/app`, newest first: Windows builds keep their app files under a versioned folder. */
function appFolders(root: string): string[] {
  if (isDirectory(join(root, 'resources', 'app'))) return [join(root, 'resources', 'app')];
  if (!isDirectory(root)) return [];

  return readdirSync(root)
    .map((name) => join(root, name, 'resources', 'app'))
    .filter(isDirectory)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .slice(0, 1);
}

/** A product's built-in extensions folder: from its install folders, else from its command on PATH; null where neither is found. */
function builtInFolder(product: Product, { home, platform, env }: VsCodePlaces): string | null {
  const roots =
    platform === 'win32'
      ? [env['LOCALAPPDATA'] && join(env['LOCALAPPDATA'], 'Programs', product.windows), env['ProgramFiles'] && join(env['ProgramFiles'], product.windows)].filter((one): one is string => typeof one === 'string')
      : platform === 'darwin'
        ? [join('/Applications', product.mac, 'Contents', 'Resources', 'app'), join(home, 'Applications', product.mac, 'Contents', 'Resources', 'app')]
        : [...product.linux];
  const installed = roots.flatMap((root) => (isDirectory(join(root, 'extensions')) ? [root] : appFolders(root)));

  for (const app of installed) {
    if (isDirectory(join(app, 'extensions'))) return join(app, 'extensions');
  }

  // The command on PATH is in `<install>/bin`, or on Linux and macOS a link to it.
  for (const folder of (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((one) => one !== '')) {
    for (const name of platform === 'win32' ? [`${product.command}.cmd`] : [product.command]) {
      const command = join(folder, name);

      if (!existsSync(command)) continue;
      const root = dirname(dirname(realpathSync(command)));
      const app = [root, ...appFolders(root)].find((one) => isDirectory(join(one, 'extensions')));

      if (app !== undefined) return join(app, 'extensions');
    }
  }

  return null;
}

/** The installed extensions' folders: those extensions.json names, which skips a version left behind by an update, else every folder. */
function installedFolders(folder: string): string[] {
  try {
    const listed: unknown = JSON.parse(readFileSync(join(folder, 'extensions.json'), 'utf8'));

    if (Array.isArray(listed)) return listed.flatMap((entry) => (isObject(entry) && typeof entry['relativeLocation'] === 'string' ? [join(folder, entry['relativeLocation'])] : []));
  } catch {
    // No extensions.json: every folder.
  }

  return readdirSync(folder)
    .filter((name) => !name.startsWith('.'))
    .map((name) => join(folder, name));
}

/** The settings IDs of the themes a product's user settings choose: `workbench.colorTheme` and the preferred light and dark themes. */
function usedThemes(product: Product, { home, platform, env }: VsCodePlaces): string[] {
  const user = platform === 'win32' ? join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), product.user) : platform === 'darwin' ? join(home, 'Library', 'Application Support', product.user) : join(env['XDG_CONFIG_HOME'] ?? join(home, '.config'), product.user);

  try {
    const settings = readJsonc(join(user, 'User', 'settings.json'));

    return ['workbench.colorTheme', 'workbench.preferredDarkColorTheme', 'workbench.preferredLightColorTheme'].flatMap((key) => (typeof settings[key] === 'string' ? [settings[key]] : []));
  } catch {
    return [];
  }
}

const GROUPS = ['used', 'installed', 'built-in'] as const;

/** Every color theme of VS Code, VS Code Insiders and VSCodium on this computer, those their settings choose first, and the folders read. */
export function findVsCodeThemes(home: string, env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): { themes: VsCodeThemeView[]; searched: string[] } {
  const places: VsCodePlaces = { home, platform, env };
  const themes: VsCodeThemeView[] = [];
  const searched: string[] = [];
  const seen = new Set<string>();

  for (const product of PRODUCTS) {
    const used = usedThemes(product, places);
    const installed = [join(places.home, product.dot, 'extensions'), ...(places.platform === 'linux' ? [join(places.home, product.server, 'extensions')] : [])].filter(isDirectory);
    const builtIn = builtInFolder(product, places);
    const sources: [string, 'installed' | 'built-in', string[]][] = [
      ...installed.map((folder): [string, 'installed', string[]] => [folder, 'installed', installedFolders(folder)]),
      ...(builtIn === null ? [] : [[builtIn, 'built-in', readdirSync(builtIn).map((name) => join(builtIn, name))] as [string, 'built-in', string[]]]),
    ];

    for (const [folder, group, extensions] of sources) {
      searched.push(folder);

      for (const extension of extensions.map(extensionThemes)) {
        for (const theme of extension?.themes ?? []) {
          if (seen.has(theme.path) || !existsSync(theme.path)) continue;
          seen.add(theme.path);
          themes.push({ label: theme.label, path: theme.path, scheme: theme.scheme, extension: extension!.extension, product: product.name, group: used.includes(theme.settingsId) ? 'used' : group });
        }
      }
    }
  }

  const order = (theme: VsCodeThemeView): number => GROUPS.indexOf(theme.group) * 10 + PRODUCTS.findIndex((product) => product.name === theme.product);

  return { themes: themes.sort((a, b) => order(a) - order(b) || a.label.localeCompare(b.label)), searched };
}

/** The extension contributing the theme file at `path`, from the package.json of a folder above it: its ID and version, and the theme's label and scheme. */
function contributor(path: string, platform: NodeJS.Platform): { extension: string; label: string; scheme: BackgroundScheme } | null {
  const same = (a: string, b: string): boolean => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

  for (let folder = dirname(path), up = 0; up < 4 && dirname(folder) !== folder; folder = dirname(folder), up++) {
    const found = existsSync(join(folder, 'package.json')) ? extensionThemes(folder) : null;
    const theme = found?.themes.find((one) => same(one.path, path));

    if (theme !== undefined) return { extension: `${found!.extension} ${found!.version}`.trim(), label: theme.label, scheme: theme.scheme };
  }

  return null;
}

/** A theme file as read: the theme with its includes resolved, its name, where it came from, and what the import could not take. */
export interface ReadTheme {
  theme: VsCodeTheme;
  label: string;
  /** The contributing extension and version, and the file. */
  source: string;
  /** Whether it has token colors: none, or a .tmTheme file's, leave code in 2026's colors. */
  tokens: boolean;
  notes: string[];
}

/**
 * Reads a VS Code color theme file as VS Code does: JSONC, each `include` read relative to the file naming it, a child's colors over its
 * parent's and its parent's `tokenColors` first. Its `type`, else its extension's `uiTheme`, makes it light or dark. Throws naming the file
 * that cannot be read, a missing include or an include cycle.
 */
export function readVsCodeTheme(file: string, platform: NodeJS.Platform = process.platform): ReadTheme {
  const path = resolve(file);

  if (!existsSync(path)) throw new Error(t('settings.themeFile.noFile.error', { file: path }));
  const notes: string[] = [];
  let tmTheme = false;
  const load = (at: string, chain: string[]): VsCodeTheme => {
    if (chain.includes(at)) throw new Error(t('settings.themeFile.includesItself.error', { file: at, chain: [...chain, at].join(' → ') }));
    if (!existsSync(at)) throw new Error(t('settings.themeFile.includeMissing.error', { file: at, from: chain.at(-1)! }));
    const json = readJsonc(at);
    const parent = typeof json['include'] === 'string' ? load(resolve(dirname(at), json['include']), [...chain, at]) : {};
    const own = json['tokenColors'];

    if (typeof own === 'string') {
      tmTheme = true;
      notes.push(t('settings.themeFile.tmTheme.note', { file: own }));
    }

    return {
      ...(typeof json['name'] === 'string' ? { name: json['name'] } : parent.name === undefined ? {} : { name: parent.name }),
      ...(typeof json['type'] === 'string' ? { type: json['type'] } : parent.type === undefined ? {} : { type: parent.type }),
      colors: { ...parent.colors, ...(isObject(json['colors']) ? json['colors'] : {}) },
      tokenColors: [...(parent.tokenColors ?? []), ...(Array.isArray(own) ? own : [])],
    };
  };
  const theme = load(path, []);
  const from = contributor(path, platform);
  if (tmTheme) theme.tokenColors = [];
  const tokens = theme.tokenColors!.length > 0;

  if (!tmTheme && !tokens) notes.push(t('settings.themeFile.noTokens.note'));
  if (theme.type === undefined) theme.type = from?.scheme ?? 'dark';

  return { theme, label: from?.label ?? theme.name ?? basename(path).replace(/(-color-theme)?\.json$/i, ''), source: from === null ? path : `${from.extension}, ${path}`, tokens, notes };
}
