// The page's themes (Settings' Appearance): what each theme the selects offer is, the stylesheet the page links for the light and the dark
// theme chosen, Copy to themes folder, which makes a bundled theme a file the operator edits, and Import VS Code theme… and Remove.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema } from './schema.js';
import type { Schema } from './schema.js';
import { BACKGROUND_SCHEMES } from '../settings/backgroundScheme.js';
import type { BackgroundScheme } from '../settings/backgroundScheme.js';

/** A problem with a theme file, at its line. */
export interface ThemeProblemView {
  line: number;
  message: string;
}

/** A pair of the theme's colours under its contrast minimum: what it is, its ratio and minimum, and the two variables. */
export interface ThemeContrastView {
  label: string;
  ratio: number;
  min: number;
  text: string;
  background: string;
}

/**
 * A theme a select offers: its ID, name and scheme; `preset` for a bundled one, else a file in the themes folder at `path`, which a bundled one
 * of the same ID gives way to; how many of the page's VS Code colours it sets; the error that rejects it, the lines skipped, its token file's
 * problem, and its contrast failures.
 */
export interface ThemeView {
  id: string;
  label: string;
  scheme: BackgroundScheme | null;
  preset: boolean;
  path: string | null;
  coverage: { set: number; total: number };
  error: ThemeProblemView | null;
  problems: ThemeProblemView[];
  tokensProblem: string | null;
  contrast: ThemeContrastView[];
}

const problemSchema = objectOf<ThemeProblemView>({ line: numberSchema, message: stringSchema });

export const themeSchema: Schema<ThemeView> = objectOf<ThemeView>({
  id: stringSchema,
  label: stringSchema,
  scheme: nullOr(oneOf<BackgroundScheme>(...BACKGROUND_SCHEMES)),
  preset: booleanSchema,
  path: nullOr(stringSchema),
  coverage: objectOf<{ set: number; total: number }>({ set: numberSchema, total: numberSchema }),
  error: nullOr(problemSchema),
  problems: arrayOf(problemSchema),
  tokensProblem: nullOr(stringSchema),
  contrast: arrayOf(objectOf<ThemeContrastView>({ label: stringSchema, ratio: numberSchema, min: numberSchema, text: stringSchema, background: stringSchema })),
});

/**
 * The stylesheet the page links after its own for the themes chosen, null for 2026's; each scheme's token file for code, null for 2026's; and
 * each failure to show on page load: a theme missing or rejected, or a token file unread.
 */
export interface PageAppearance {
  href: string | null;
  tokens: Record<BackgroundScheme, string | null>;
  failures: string[];
}

export const pageAppearanceSchema: Schema<PageAppearance> = objectOf<PageAppearance>({
  href: nullOr(stringSchema),
  tokens: objectOf<Record<BackgroundScheme, string | null>>({ light: nullOr(stringSchema), dark: nullOr(stringSchema) }),
  failures: arrayOf(stringSchema),
});

/** Writes a bundled theme and its token file into the themes folder under its ID, where it is edited and wins over the bundled one; 409 when a file of that ID is there. */
export const THEME_COPY: Route<{ id: string }, { copied: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}theme-copy`,
  input: expecting('Expected id.', objectOf<{ id: string }>({ id: stringSchema })),
  response: objectOf<{ copied: true }>({ copied: trueSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** A colour theme found in VS Code's extensions on the environment's computer: what Import VS Code theme… lists. */
export interface VsCodeThemeView {
  label: string;
  /** The theme file's path, which Import reads. */
  path: string;
  scheme: BackgroundScheme;
  /** The extension contributing it, as `<publisher>.<name>`. */
  extension: string;
  /** VS Code, VS Code Insiders or VSCodium. */
  product: string;
  /** `used` for a theme VS Code's settings choose, `installed` for an extension the operator added, `built-in` for one VS Code ships. */
  group: 'used' | 'installed' | 'built-in';
}

/** The themes in VS Code's extensions on the environment's computer, those VS Code uses first, and the folders read. */
export const THEME_SOURCES: Route<Record<string, never>, { themes: VsCodeThemeView[]; searched: string[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}theme-sources`,
  input: { parse: () => ({ value: {} }) },
  response: objectOf<{ themes: VsCodeThemeView[]; searched: string[] }>({
    themes: arrayOf(
      objectOf<VsCodeThemeView>({ label: stringSchema, path: stringSchema, scheme: oneOf<BackgroundScheme>(...BACKGROUND_SCHEMES), extension: stringSchema, product: stringSchema, group: oneOf('used', 'installed', 'built-in') }),
    ),
    searched: arrayOf(stringSchema),
  }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/**
 * Imports the VS Code theme file at `path` on the environment's computer into the themes folder as `<id>.css` and `<id>.tokens.json`, and
 * answers the theme as the selects list it, with what the import could not take; 409 when a theme of its ID is there and `replace` is false.
 */
export const THEME_IMPORT: Route<{ path: string; replace: boolean }, { theme: ThemeView; notes: string[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}theme-import`,
  input: expecting('Expected path and replace.', objectOf<{ path: string; replace: boolean }>({ path: stringSchema, replace: booleanSchema })),
  response: objectOf<{ theme: ThemeView; notes: string[] }>({ theme: themeSchema, notes: arrayOf(stringSchema) }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** Deletes a theme's file and token file from the themes folder, `bundled` when a bundled theme of its ID shows in its place; 404 for an ID with no file there. */
export const THEME_REMOVE: Route<{ id: string }, { removed: true; bundled: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}theme-remove`,
  input: expecting('Expected id.', objectOf<{ id: string }>({ id: stringSchema })),
  response: objectOf<{ removed: true; bundled: boolean }>({ removed: trueSchema, bundled: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};
