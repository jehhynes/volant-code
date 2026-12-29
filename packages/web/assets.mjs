// The web page's files, which build.mjs writes to dist/index.js and source.mjs gives tests without a build.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extraIconCss, ICON_FONT, ICONS_DIR } from '@volant/core/list/icons';
import { PSEUDO } from '@volant/shared/language/language';
import { ENGLISH_MESSAGES } from '@volant/shared/language/messages';
import { pseudoText } from '@volant/shared/language/pseudo';
import { adaptTheme, builtInTheme } from '@volant/domain/theme/adapter';
import { readThemeMap } from '@volant/domain/theme/themeMap';

const require = createRequire(import.meta.url);
const DIR = dirname(fileURLToPath(import.meta.url));
/** Reads a file by its path from this package's folder, whatever the working folder. */
const read = (file, encoding) => readFileSync(resolve(DIR, file), encoding);
/** The Volant Code icon set, kept whole (assets/brand/README.md). */
const BRAND = '../../assets/brand';

/**
 * The work item icons as the page and the server read them (`WorkIconFile` in @volant/shared/list/workLook): Lucide's icons, each as its SVG's
 * shapes and its search words, and its license.
 */
function workIconFile() {
  const nodes = JSON.parse(readFileSync(require.resolve('lucide-static/icon-nodes.json'), 'utf8'));
  const tags = JSON.parse(readFileSync(require.resolve('lucide-static/tags.json'), 'utf8'));
  const icons = Object.fromEntries(Object.keys(nodes).sort().map((name) => [name, [nodes[name].map(([tag, attributes]) => [tag, Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, String(value)]))]), (tags[name] ?? []).join(',')]]));

  return JSON.stringify({ license: readFileSync(require.resolve('lucide-static/LICENSE'), 'utf8'), icons });
}

/** The bundled themes: popular VS Code themes from @shikijs/themes (MIT), whatever their contrast, which Settings lists with its failures. */
const PRESETS = [
  'github-dark-default', 'github-light-default', 'github-dark-high-contrast', 'github-light-high-contrast',
  'catppuccin-mocha', 'catppuccin-macchiato', 'catppuccin-frappe', 'catppuccin-latte',
  'gruvbox-dark-medium', 'gruvbox-light-medium', 'solarized-dark', 'solarized-light',
  'nord', 'dracula', 'one-dark-pro', 'tokyo-night', 'rose-pine', 'rose-pine-dawn', 'monokai',
];

/**
 * The theme map read from theme.css's annotations, and the bundled themes by ID (`PageThemes` in dist/index.d.ts): 2026 Light and 2026 Dark,
 * theme.css's halves, then each preset run through the adapter, with its token file.
 */
export async function pageThemes() {
  const map = readThemeMap(read('src/theme.css', 'utf8'), read('src/tokens.css', 'utf8'));
  const version = JSON.parse(readFileSync(join(dirname(require.resolve('@shikijs/themes')), '..', 'package.json'), 'utf8')).version;
  const presets = {
    '2026-light': { label: '2026 Light', scheme: 'light', css: builtInTheme(map, 'light'), tokens: null },
    '2026-dark': { label: '2026 Dark', scheme: 'dark', css: builtInTheme(map, 'dark'), tokens: null },
  };

  for (const id of PRESETS) {
    const theme = (await import(`@shikijs/themes/${id}`)).default;
    const { label, scheme, css, tokens } = adaptTheme(theme, map, id, `${id} in @shikijs/themes ${version} (MIT)`);

    presets[id] = { label, scheme, css, tokens };
  }

  return { map, presets };
}

/**
 * The start screen's text, which index.html and boot.js name as `{{text.<name>}}`. It shows before the page's script runs, or when a file does not
 * load, so it is in English whatever the page's language.
 */
const START_TEXTS = {
  connecting: 'app.start.connecting.status',
  unreachable: 'app.connection.unreachable.label',
  tryNow: 'app.connection.tryNow.label',
  incomplete: 'app.start.incomplete.error',
  reload: 'app.start.reload.label',
};

/**
 * The page's files by their name under /page/, and the CSP sources of its inline scripts. `bundle(entry, define)` answers the script an
 * entry in src bundles to, with `define`'s globals replaced; `diffBuild` names the diff viewer build the page loads, and `texts` holds the start screen's.
 */
export async function pageAssets(bundle, diffBuild, texts = ENGLISH_MESSAGES) {
  const codicons = dirname(require.resolve('@vscode/codicons/dist/codicon.css'));
  const theme = read('src/theme.css', 'utf8');
  // The installed page's window and splash take the color of the page's bars and header, the side bar's: 2026 Dark's, the default, and in
  // the pages' theme-color also 2026 Light's while the operating system is set to light. A manifest has no light variant.
  const [, themeColorLight, themeColor] = /--vc-chrome:\s*light-dark\((#[0-9a-fA-F]{6}),\s*(#[0-9a-fA-F]{6})\)/.exec(theme);
  const html = (file) => read(file, 'utf8').replaceAll('{{themeColorLight}}', themeColorLight).replaceAll('{{themeColor}}', themeColor);
  const text = (mime, body) => ({ mime, body, base64: false });
  const binary = (mime, file) => ({ mime, body: read(file).toString('base64'), base64: true });
  const manifest = {
    id: '/page/',
    name: 'Volant Code',
    short_name: 'Volant Code',
    description: "Volant Code's work items and conversations.",
    start_url: '/page/',
    scope: '/page/',
    display: 'standalone',
    background_color: themeColor,
    theme_color: themeColor,
    // The icon set's own manifest icons, with its sizes and purposes: the pointed tile, drawn for each size, as `any` for Windows, macOS,
    // Linux and ChromeOS, and the full-bleed tile as `maskable` for Android (assets/brand/README.md). Each is served under /page/icons/.
    icons: JSON.parse(read(`${BRAND}/pwa/manifest.webmanifest`, 'utf8')).icons.map((icon) => ({ ...icon, src: icon.src.replace(/^\//, '') })),
  };
  const hashOf = (body) => createHash('sha256').update(body).digest('hex').slice(0, 16);
  /** A shell file's name with its content's hash, as `page-<hash>.js`: the server serves it gzipped for good under that name. */
  const hashedName = (name, body) => name.replace(/(\.[a-z]+)$/, `-${hashOf(body)}$1`);
  const ttf = read(join(codicons, 'codicon.ttf'));
  // Volant Code's extra icons: their font is a second face of the codicon family, added to codicon.css.
  const extraTtf = read(join(ICONS_DIR, ICON_FONT));
  const shell = { 'codicon.ttf': hashedName('codicon.ttf', ttf), [ICON_FONT]: hashedName(ICON_FONT, extraTtf) };
  const codiconCss = read(join(codicons, 'codicon.css'), 'utf8').replace(/url\("\.\/codicon\.ttf(\?[^"]*)?"\)/, `url("./${shell['codicon.ttf']}")`) + extraIconCss(`./${shell[ICON_FONT]}`);
  // The console's script and xterm.js's styles, loaded only when a console first shows, by the hashed names of this build, so a page open
  // across a server update fails to load them rather than load another build's.
  const consoleJs = await bundle('src/console/consoleEntry.ts');
  const consoleName = hashedName('console.js', consoleJs);
  const xtermCss = read(require.resolve('@xterm/xterm/css/xterm.css'), 'utf8');
  const xtermName = hashedName('xterm.css', xtermCss);
  // The QR reader (jsQR), loaded only when Scan QR code… first shows, by the hashed name of this build.
  const qrJs = await bundle('src/list/qrEntry.ts');
  const qrName = hashedName('qr.js', qrJs);
  // The work item icons, loaded only when the icon picker opens, by the hashed name of this build.
  const workIcons = workIconFile();
  const workIconsName = hashedName('work-icons.json', workIcons);
  // The languages but English, which is in page.js, each loaded before the page starts in it, by the hashed name of this build.
  const languages = { [PSEUDO]: JSON.stringify(Object.fromEntries(Object.entries(ENGLISH_MESSAGES).map(([key, text]) => [key, pseudoText(text)]))) };
  const languageNames = Object.fromEntries(Object.entries(languages).map(([language, body]) => [language, hashedName(`language-${language}.json`, body)]));
  // The page imports the diff viewer, the console, the QR reader, the work item icons and its language from the build it was built with (`__DIFF_BUILD__`,
  // `__CONSOLE_JS__`, `__XTERM_CSS__`, `__QR_JS__`, `__WORK_ICONS__`, `__LANGUAGES__`).
  const pageJs = await bundle('src/entry.ts', { __DIFF_BUILD__: JSON.stringify(diffBuild), __CONSOLE_JS__: JSON.stringify(consoleName), __XTERM_CSS__: JSON.stringify(xtermName), __QR_JS__: JSON.stringify(qrName), __WORK_ICONS__: JSON.stringify(workIconsName), __LANGUAGES__: JSON.stringify(languageNames) });
  const pageCss = ['src/tokens.css', 'src/shell/shell.css', 'src/conversation/bubbles.css', 'src/conversation/composer.css', 'src/conversation/picker.css', 'src/shell/menu.css', 'src/conversation/questionCard.css', 'src/shell/emptyState.css', 'src/list/list.css', 'src/list/rowCard.css', 'src/list/newSession.css', 'src/models/modelPicker.css', 'src/dialogs/dialogs.css', 'src/setup/setup.css', 'src/conversation/header.css', 'src/tabs/tabs.css', 'src/conversation/timeline.css', 'src/markdown/markdown.css', 'src/conversation/lightbox.css', 'src/files/files.css', 'src/log/log.css', 'src/console/heldSessions.css', 'src/console/console.css', 'src/history/history.css', 'src/shell/toast.css', 'src/shell/tip.css', 'src/pwa/installInvite.css', 'src/connection/connection.css', 'src/shell/opening.css', 'src/tabs/browser.css', 'src/settings/settings.css', 'src/changes/changes.css', 'src/worktrees/worktrees.css', 'src/plugins/plugins.css'].map((name) => read(name, 'utf8')).join('');

  shell['codicon.css'] = hashedName('codicon.css', codiconCss);
  shell['theme.css'] = hashedName('theme.css', theme);
  shell['page.css'] = hashedName('page.css', pageCss);
  shell['page.js'] = hashedName('page.js', pageJs);

  // The boot script, inline in index.html so it runs before any file loads, which the page's CSP allows by its hash: it shows Can't reach
  // Volant Code when page.js or a stylesheet fails to load, or the page has not started within 8 s.
  const withTexts = (body, escaped) => Object.entries(START_TEXTS).reduce((all, [name, key]) => all.replaceAll(`{{text.${name}}}`, () => escaped(texts[key])), body);
  const boot = withTexts(read('src/pwa/boot.js', 'utf8').trim(), (text) => JSON.stringify(text).slice(1, -1).replaceAll("'", "\\'"));
  const indexHtml = Object.entries(shell).reduce((page, [name, hashed]) => page.replaceAll(`{{${name}}}`, hashed), withTexts(html('src/pwa/index.html'), (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')).replace('{{boot}}', () => boot));
  // What the service worker keeps for each build (src/pwa/sw.ts): the page and its shell's files, the icons and the manifest.
  // Every PNG of the set's installed-app folder, the manifest's icons and the Apple touch icons, and its favicon with 16, 32 and 48 px.
  const icons = {
    'favicon.ico': binary('image/x-icon', `${BRAND}/pwa/favicon.ico`),
    ...Object.fromEntries(readdirSync(resolve(DIR, BRAND, 'pwa/icons')).sort().map((file) => [`icons/${file}`, binary('image/png', `${BRAND}/pwa/icons/${file}`)])),
  };
  const precache = ['/page/', ...[...Object.values(shell), 'manifest.webmanifest', ...Object.keys(icons)].map((name) => `/page/${name}`)];
  const shellVersion = hashOf(indexHtml + JSON.stringify(shell) + JSON.stringify(icons));
  /** A shell file under its plain name, and the hashed name the page loads it by. */
  const shellText = (name, mime, body) => ({ ...text(mime, body), hashed: shell[name] });
  const assets = {
    'index.html': text('text/html; charset=utf-8', indexHtml),
    'page.js': shellText('page.js', 'text/javascript; charset=utf-8', pageJs),
    // The console's script and xterm.js's styles, loaded only when a console first shows.
    'console.js': { ...text('text/javascript; charset=utf-8', consoleJs), hashed: consoleName },
    'xterm.css': { ...text('text/css; charset=utf-8', xtermCss), hashed: xtermName },
    // The QR reader, with jsQR's license notice, loaded only when Scan QR code… first shows.
    'qr.js': { ...text('text/javascript; charset=utf-8', qrJs), hashed: qrName },
    // Lucide's icons for work items (`WorkIconFile`), with its license; the server reads it too, to check an icon's name and draw it in rows.
    'work-icons.json': { ...text('application/json', workIcons), hashed: workIconsName },
    ...Object.fromEntries(Object.entries(languages).map(([language, body]) => [`language-${language}.json`, { ...text('application/json', body), hashed: languageNames[language] }])),
    'page.css': shellText('page.css', 'text/css; charset=utf-8', pageCss),
    'theme.css': shellText('theme.css', 'text/css; charset=utf-8', theme),
    'codicon.css': shellText('codicon.css', 'text/css; charset=utf-8', codiconCss),
    'codicon.ttf': { ...binary('font/ttf', join(codicons, 'codicon.ttf')), hashed: shell['codicon.ttf'] },
    [ICON_FONT]: { ...binary('font/ttf', join(ICONS_DIR, ICON_FONT)), hashed: shell[ICON_FONT] },
    // VS Code's Seti file icons (src/seti/LICENSE.txt), which the page loads the first time it draws a file's icon (src/files/fileIcons.tsx).
    'file-icons.json': text('application/json', JSON.stringify({ ...JSON.parse(read('src/seti/file-icons.json', 'utf8')), license: read('src/seti/LICENSE.txt', 'utf8') })),
    'seti.woff': binary('font/woff', 'src/seti/seti.woff'),
    'manifest.webmanifest': text('application/manifest+json', JSON.stringify(manifest)),
    'sw.js': text('text/javascript; charset=utf-8', await bundle('src/pwa/swEntry.ts', { __SHELL__: JSON.stringify(precache), __SHELL_VERSION__: JSON.stringify(shellVersion) })),
    ...icons,
  };

  return { PAGE_ASSETS: assets, PAGE_SCRIPT_HASHES: [`'sha256-${createHash('sha256').update(boot).digest('base64')}'`] };
}
