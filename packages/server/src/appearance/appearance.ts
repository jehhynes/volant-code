// The themes every page shows (`web.appearance.theme`): the files in the themes folder beside settings.json, which win over the bundled themes
// of the same ID, checked and merged into one stylesheet the page links after its own, with each scheme's token file for code. Files are read
// again when a page loads, by their modified time, so Reload shows a hand edit; nothing watches the folder.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_THEMES } from '@volant/web';
import { adaptTheme } from '@volant/domain/theme/adapter';
import { CONTRAST_PAIRS, contrastFailures, hexColour } from '@volant/domain/theme/colour';
import { coverage, mergeThemes, parseThemeFile, themeLookup } from '@volant/domain/theme/themeFile';
import type { ThemeFile } from '@volant/domain/theme/themeFile';
import type { ThemeMap } from '@volant/domain/theme/themeMap';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { THEME_COPY, THEME_IMPORT, THEME_REMOVE, THEME_SOURCES } from '@volant/shared/routes/themeRoutes';
import type { PageAppearance, ThemeView, VsCodeThemeView } from '@volant/shared/routes/themeRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { readVsCodeTheme } from './vsCodeThemes.js';

/** A theme file's ID: its name less `.css`. */
const THEME_ID = /^[A-Za-z0-9][\w.-]*$/;
/** A theme's name, from the first line of the header the adapter writes: `<name> (<scheme>), from <source>.` */
const LABEL = /^\/\*\r?\n \* (.+?) \((?:light|dark)\), from /;

/** A theme as read: its file checked, and its token file's text, or why that could not be read. */
interface Theme {
  id: string;
  label: string;
  preset: boolean;
  path: string | null;
  file: ThemeFile;
  tokens: string | null;
  tokensProblem: string | null;
}

/** A page file the server made: its type and bytes. */
export interface AppearanceAsset {
  mime: string;
  body: string;
  immutable: true;
}

const schemeName = (scheme: BackgroundScheme): string => `2026 ${scheme === 'light' ? 'Light' : 'Dark'}`;
/** Today's local date as `yyyy-mm-dd`. */
const today = (now = new Date()): string => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
const hashOf = (body: string): string => createHash('sha256').update(body).digest('hex').slice(0, 16);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A token file's problem, or null when Shiki can read it: a JSON object with a `tokenColors` list of rules, each with its `settings`. */
function tokensProblem(text: string): string | null {
  try {
    const value = JSON.parse(text) as unknown;
    const rules = isObject(value) ? value['tokenColors'] : undefined;

    return Array.isArray(rules) && rules.every((rule) => isObject(rule) && isObject(rule['settings'])) ? null : 'its tokenColors is not a list of rules with settings';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The themes in `folder` and the bundled ones, and the stylesheet of the two `chosen` names. */
export class Appearance {
  readonly #map: ThemeMap = PAGE_THEMES.map;
  readonly #presets: Theme[];
  /** Each folder file as read, by path, with the modified times and sizes it was read at. */
  readonly #read = new Map<string, { stamp: string; theme: Theme }>();
  /** Every stylesheet and token file made, by its name under /page/, so a page that loaded an earlier one still gets it. */
  readonly #served = new Map<string, AppearanceAsset>();

  constructor(
    readonly folder: string,
    private readonly chosen: () => Record<BackgroundScheme, string>,
  ) {
    this.#presets = Object.entries(PAGE_THEMES.presets).map(([id, preset]) => ({
      id,
      label: preset.label,
      preset: true,
      path: null,
      file: parseThemeFile(preset.css, this.#map),
      tokens: preset.tokens,
      tokensProblem: null,
    }));
  }

  /** The themes folder's files, each read again when its file or token file changed. */
  #folderThemes(): Theme[] {
    let names: string[];

    try {
      names = readdirSync(this.folder).filter((name) => name.endsWith('.css') && THEME_ID.test(name.slice(0, -4))).sort();
    } catch {
      return [];
    }

    return names.flatMap((name) => {
      const id = name.slice(0, -4);
      const path = join(this.folder, name);
      const tokensPath = join(this.folder, `${id}.tokens.json`);

      try {
        const stats = [path, tokensPath].map((one) => (existsSync(one) ? statSync(one) : null));
        const stamp = stats.map((one) => (one === null ? '-' : `${one.mtimeMs}:${one.size}`)).join('|');
        const known = this.#read.get(path);

        if (known?.stamp === stamp) return [known.theme];
        const tokens = stats[1] === null ? null : readFileSync(tokensPath, 'utf8');
        const problem = tokens === null ? null : tokensProblem(tokens);
        const text = readFileSync(path, 'utf8');
        const theme: Theme = {
          id,
          label: LABEL.exec(text)?.[1] ?? id,
          preset: false,
          path,
          file: parseThemeFile(text, this.#map),
          tokens: problem === null ? tokens : null,
          tokensProblem: problem === null ? null : `${id}.tokens.json could not be read (${problem}); code shows 2026's colours.`,
        };

        this.#read.set(path, { stamp, theme });
        return [theme];
      } catch {
        return [];
      }
    });
  }

  /** Every theme: the folder's, then each bundled one the folder has no file of. */
  #themes(): Theme[] {
    const own = this.#folderThemes();

    return [...own, ...this.#presets.filter((preset) => !own.some((theme) => theme.id === preset.id))];
  }

  /** The themes the selects offer, with what Settings shows of each. */
  list(): ThemeView[] {
    return this.#themes().map((theme) => {
      const scheme = theme.file.scheme;

      return {
        id: theme.id,
        label: theme.label,
        scheme,
        preset: theme.preset,
        path: theme.path,
        coverage: coverage(this.#map, theme.file.values),
        error: theme.file.error,
        problems: theme.file.problems,
        tokensProblem: theme.tokensProblem,
        contrast: scheme === null ? [] : contrastFailures(themeLookup(this.#map, scheme, theme.file.values), scheme, CONTRAST_PAIRS).map(({ pair, ratio }) => ({ label: pair.label, ratio, min: pair.min, text: pair.text, background: pair.background })),
      };
    });
  }

  /** Each scheme's chosen theme, null for 2026's or one that cannot show, and why. */
  #shown(): { themes: Record<BackgroundScheme, Theme | null>; failures: string[] } {
    const all = this.#themes();
    const failures: string[] = [];
    const pick = (scheme: BackgroundScheme): Theme | null => {
      const id = this.chosen()[scheme];
      const theme = id === '' ? null : (all.find((one) => one.id === id) ?? null);
      const fallback = `The page shows ${schemeName(scheme)}.`;

      if (id === '') return null;
      if (theme === null) failures.push(`The ${scheme} theme ${id} is not in ${this.folder} or among the bundled themes. ${fallback}`);
      else if (theme.file.error !== null) failures.push(`${theme.path ?? theme.id}, line ${theme.file.error.line}: ${theme.file.error.message} ${fallback}`);
      else if (theme.file.scheme !== scheme) failures.push(`${theme.path ?? theme.id} is a ${theme.file.scheme} theme, not a ${scheme} one. ${fallback}`);
      else {
        if (theme.tokensProblem !== null) failures.push(theme.tokensProblem);
        return theme;
      }

      return null;
    };

    return { themes: { light: pick('light'), dark: pick('dark') }, failures };
  }

  /** Keeps `body` under `<prefix>-<hash>.<extension>` and answers its name. */
  #serve(prefix: string, extension: string, mime: string, body: string): string {
    const name = `${prefix}-${hashOf(body)}.${extension}`;

    this.#served.set(name, { mime, body, immutable: true });
    return name;
  }

  /** What every page loads for the themes chosen now, and the side bar's colour each scheme paints first. */
  current(): PageAppearance & { chrome: Record<BackgroundScheme, string | null> } {
    const { themes, failures } = this.#shown();
    const css = mergeThemes(this.#map, themes.light?.file.values ?? null, themes.dark?.file.values ?? null);
    const tokens = (scheme: BackgroundScheme): string | null => {
      const text = themes[scheme]?.tokens ?? null;

      return text === null ? null : this.#serve('appearance-tokens', 'json', 'application/json', text);
    };
    const chrome = (scheme: BackgroundScheme): string | null => {
      const value = themes[scheme]?.file.values.get('--vc-chrome');

      return value !== undefined && hexColour(value) !== null ? value : null;
    };

    return {
      href: css === '' ? null : this.#serve('appearance', 'css', 'text/css; charset=utf-8', css),
      tokens: { light: tokens('light'), dark: tokens('dark') },
      failures,
      chrome: { light: chrome('light'), dark: chrome('dark') },
    };
  }

  /** A stylesheet or token file made for a page, by its name under /page/; null for another name. */
  asset(name: string): AppearanceAsset | null {
    return this.#served.get(name) ?? null;
  }

  /**
   * index.html for the themes chosen now: its `{{appearance}}` the stylesheet's link, naming each scheme's token file, and its side bar colour,
   * the browser's bars and the first frame's, the themes'.
   */
  page(html: string): string {
    const { href, tokens, chrome } = this.current();
    const attribute = (scheme: BackgroundScheme): string => (tokens[scheme] === null ? '' : ` data-tokens-${scheme}="${tokens[scheme]}"`);
    const link = href === null && tokens.light === null && tokens.dark === null ? '' : `<link rel="stylesheet" id="appearance"${href === null ? '' : ` href="${href}"`}${attribute('light')}${attribute('dark')}>`;
    const [light, dark] = (['light', 'dark'] as const).map((scheme) => this.#map.colours.find((variable) => variable.name === '--vc-chrome')![scheme]);
    const [shownLight, shownDark] = [chrome.light ?? light!, chrome.dark ?? dark!];

    return html
      .replace('{{appearance}}', link)
      .replaceAll(`content="${light}"`, `content="${shownLight}"`)
      .replaceAll(`content="${dark}"`, `content="${shownDark}"`)
      .replaceAll(`light-dark(${light}, ${dark})`, `light-dark(${shownLight}, ${shownDark})`);
  }

  /** Copies a bundled theme and its token file into the folder under its ID, unless the ID is no bundled theme's or a file of it is there. */
  copy(id: string): 'copied' | 'unknown' | 'exists' {
    const preset = Object.hasOwn(PAGE_THEMES.presets, id) ? PAGE_THEMES.presets[id]! : null;
    const path = join(this.folder, `${id}.css`);

    if (preset === null) return 'unknown';
    if (existsSync(path)) return 'exists';
    mkdirSync(this.folder, { recursive: true });
    if (preset.tokens !== null) writeFileSync(join(this.folder, `${id}.tokens.json`), preset.tokens);
    writeFileSync(path, preset.css);
    return 'copied';
  }

  /**
   * Reads the VS Code theme file at `path`, its includes resolved, and writes it through the adapter into the folder as `<id>.css`, with its
   * token file where it has token colours; `exists` names the file of its ID already there unless `replace`.
   */
  importTheme(path: string, replace: boolean): { id: string; notes: string[] } | { id: string; exists: string } {
    const read = readVsCodeTheme(path);
    const id = themeId(read.label);
    const css = join(this.folder, `${id}.css`);
    const tokens = join(this.folder, `${id}.tokens.json`);

    if (!replace && existsSync(css)) return { id, exists: css };
    const adapted = adaptTheme({ ...read.theme, displayName: read.label }, this.#map, id, `${read.source}, on ${today()}`);

    mkdirSync(this.folder, { recursive: true });
    if (read.tokens) writeFileSync(tokens, adapted.tokens);
    else rmSync(tokens, { force: true });
    writeFileSync(css, adapted.css);
    return { id, notes: read.notes };
  }

  /** Deletes a theme's file and token file from the folder: `bundled` when a bundled theme of its ID shows in its place; `unknown` with no file there. */
  remove(id: string): 'removed' | 'bundled' | 'unknown' {
    const css = join(this.folder, `${id}.css`);

    if (!THEME_ID.test(id) || !existsSync(css)) return 'unknown';
    rmSync(join(this.folder, `${id}.tokens.json`), { force: true });
    rmSync(css);
    return Object.hasOwn(PAGE_THEMES.presets, id) ? 'bundled' : 'removed';
  }
}

/** A theme's ID from its label: lower case, each run of other characters a hyphen, such as `solarized-light` for Solarized Light. */
export function themeId(label: string): string {
  const id = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return id === '' ? 'theme' : id;
}

/**
 * Copy to themes folder: a bundled theme becomes a file the operator edits; Import VS Code theme… lists VS Code's themes and writes one into
 * the folder; Remove deletes a folder theme. `changed` tells every page's Settings to read the list again.
 */
export function themeRoutes(appearance: Pick<Appearance, 'copy' | 'importTheme' | 'remove' | 'list' | 'folder'>, changed: () => void, find: () => { themes: VsCodeThemeView[]; searched: string[] }): RouteHandler[] {
  return [
    handleRoute(THEME_SOURCES, async (): Promise<ReplyTo<typeof THEME_SOURCES>> => ({ status: 200, body: find() })),
    handleRoute(THEME_IMPORT, async ({ path, replace }): Promise<ReplyTo<typeof THEME_IMPORT>> => {
      let imported: ReturnType<Appearance['importTheme']>;

      try {
        imported = appearance.importTheme(path, replace);
      } catch (error) {
        return { status: 400, body: { error: `${path} was not imported: ${(error as Error).message}` } };
      }

      if ('exists' in imported) return { status: 409, body: { error: `${imported.exists} is there already.`, id: imported.id } };
      changed();
      return { status: 200, body: { theme: appearance.list().find((theme) => theme.id === imported.id)!, notes: imported.notes } };
    }),
    handleRoute(THEME_REMOVE, async ({ id }): Promise<ReplyTo<typeof THEME_REMOVE>> => {
      let removed: ReturnType<Appearance['remove']>;

      try {
        removed = appearance.remove(id);
      } catch (error) {
        return { status: 500, body: { error: `${id} was not removed from ${appearance.folder}: ${(error as Error).message}` } };
      }

      if (removed === 'unknown') return { status: 404, body: { error: `${id} is not a theme in ${appearance.folder}.` } };
      changed();
      return { status: 200, body: { removed: true, bundled: removed === 'bundled' } };
    }),
    handleRoute(THEME_COPY, async ({ id }): Promise<ReplyTo<typeof THEME_COPY>> => {
      try {
        const result = appearance.copy(id);

        if (result === 'unknown') return { status: 404, body: { error: `${id} is not a bundled theme.` } };
        if (result === 'exists') return { status: 409, body: { error: `${join(appearance.folder, `${id}.css`)} is there already; edit it.` } };
        changed();
        return { status: 200, body: { copied: true } };
      } catch (error) {
        return { status: 500, body: { error: `${id} was not copied to ${appearance.folder}: ${(error as Error).message}` } };
      }
    }),
  ];
}

/** index.html as `appearance` fills it, for the themes chosen now. */
export function withAppearance<T extends { body: Buffer | string }>(asset: T | null, appearance: Pick<Appearance, 'page'>): T | null {
  return asset === null ? null : { ...asset, body: appearance.page(String(asset.body)) };
}
