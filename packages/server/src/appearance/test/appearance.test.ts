import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PAGE_ASSETS, PAGE_THEMES } from '@volant/web';
import { Appearance, themeId, themeRoutes, withAppearance } from '../appearance.js';

let folder: string;
let chosen: { light: string; dark: string };
const appearance = () => new Appearance(folder, () => chosen);
/** Writes a theme file into the folder, its modified time a second on from the last write, so a rewrite in the same tick reads as changed. */
let tick = 0;
const write = (name: string, text: string): void => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), text);
  utimesSync(join(folder, name), new Date(), new Date(Date.now() + ++tick * 1000));
};
const dark = (lines: string) => `/* Mine. */\n:root {\n  color-scheme: dark;\n${lines}\n}\n`;

beforeEach(() => {
  folder = join(mkdtempSync(join(tmpdir(), 'appearance-')), 'themes');
  chosen = { light: '', dark: '' };
});

afterEach(() => rmSync(join(folder, '..'), { recursive: true, force: true }));

describe('Appearance', () => {
  it('serves no stylesheet and leaves index.html as built while both schemes show 2026', () => {
    const themes = appearance();
    const html = PAGE_ASSETS['index.html']!.body;

    expect(themes.current()).toMatchObject({ href: null, tokens: { light: null, dark: null }, failures: [] });
    expect(themes.page(html)).toBe(html.replace('{{appearance}}', ''));
  });

  it("links a bundled theme's stylesheet and token file, and paints the first frame and the browser's bars in its side bar color", () => {
    chosen = { light: '', dark: 'monokai' };
    const themes = appearance();
    const { href, tokens } = themes.current();
    const page = themes.page(PAGE_ASSETS['index.html']!.body);

    expect(href).toMatch(/^appearance-[0-9a-f]{16}\.css$/);
    expect(themes.asset(href!)!.body).toContain('  --vc-content: light-dark(#FFFFFF, #272822);\n');
    expect(JSON.parse(themes.asset(tokens.dark!)!.body).name).toBe('monokai');
    expect(page).toContain(`<link rel="stylesheet" href="page-`);
    expect(page).toContain(`\n<link rel="stylesheet" id="appearance" href="${href}" data-tokens-dark="${tokens.dark}">\n`);
    expect(page).toContain('<meta name="theme-color" content="#1e1f1c">');
    expect(page).toContain('background: light-dark(#FAFAFD, #1e1f1c);');
    expect(withAppearance({ mime: 'text/html', body: PAGE_ASSETS['index.html']!.body }, themes)!.body).toBe(page);
  });

  it('takes a file in the themes folder over the bundled theme of its ID, and reads a hand edit again on the next load', () => {
    chosen = { light: '', dark: 'monokai' };
    write('monokai.css', dark('  --vc-chrome: #101010;'));
    const themes = appearance();

    expect(themes.asset(themes.current().href!)!.body).toBe(':root {\n  --vc-chrome: light-dark(#FAFAFD, #101010);\n}\n');
    expect(themes.list().filter((theme) => theme.id === 'monokai')).toMatchObject([{ preset: false, path: join(folder, 'monokai.css'), coverage: { set: 1 } }]);
    write('monokai.css', dark('  --vc-chrome: #202020;\n  --vc-font-size: 15px;'));
    expect(themes.asset(themes.current().href!)!.body).toBe(':root {\n  --vc-chrome: light-dark(#FAFAFD, #202020);\n  --vc-font-size: 15px;\n}\n');
  });

  it('shows 2026 for a missing, rejected or other-scheme theme, says why on page load, and lists a skipped line only in Settings', () => {
    write('broken.css', dark('  --vc-chrome: #1e1f1c;\n  --vc-border: #414339  /* panel.border */\n  --vc-content: #272822;'));
    write('skips.css', dark('  --vc-forground: #ffffff;\n  --vc-content: #272822;'));
    chosen = { light: 'nowhere', dark: 'broken' };
    const themes = appearance();

    expect(themes.current()).toEqual({
      href: null,
      tokens: { light: null, dark: null },
      failures: [`The light theme nowhere is not in ${folder} or among the bundled themes. The page shows 2026 Light.`, `${join(folder, 'broken.css')}, line 5: --vc-border has no ; at its end. The page shows 2026 Dark.`],
      chrome: { light: null, dark: null },
    });
    chosen = { light: 'monokai', dark: 'skips' };
    expect(themes.current()).toMatchObject({ failures: [`monokai is a dark theme, not a light theme. The page shows 2026 Light.`] });
    expect(themes.current().href).not.toBeNull();
    expect(themes.list().find((theme) => theme.id === 'skips')).toMatchObject({ error: null, problems: [{ line: 4, message: expect.stringMatching(/^--vc-forground is not a theme variable/) }] });
  });

  it("applies a theme whose token file does not read, or holds a rule Shiki cannot take, with code in 2026's colors, and says so", () => {
    write('rules.tokens.json', '{ "tokenColors": [null] }');
    write('rules.css', dark('  --vc-content: #272822;'));
    chosen = { light: '', dark: 'rules' };
    expect(appearance().current()).toMatchObject({ tokens: { dark: null }, failures: ["Could not read rules.tokens.json (the theme's tokenColors is not a list of rules with settings). Code will show the colors of the 2026 theme."] });
    write('mine.tokens.json', '{ "tokenColors": ');
    write('mine.css', dark('  --vc-content: #272822;'));
    chosen = { light: '', dark: 'mine' };
    const shown = appearance().current();

    expect(shown.href).not.toBeNull();
    expect(shown.tokens.dark).toBeNull();
    expect(shown.failures).toEqual([expect.stringMatching(/^Could not read mine\.tokens\.json \(.*\)\. Code will show the colors of the 2026 theme\.$/)]);
  });

  it("lists every theme with its scheme, coverage and contrast failures, and 2026's with none", () => {
    const list = appearance().list();

    expect(list.map((theme) => theme.id)).toEqual(Object.keys(PAGE_THEMES.presets));
    expect(list.find((theme) => theme.id === '2026-dark')).toMatchObject({ scheme: 'dark', preset: true, error: null, problems: [], contrast: [] });
    expect(list.find((theme) => theme.id === 'solarized-light')!.contrast.find((failure) => failure.label === 'Button label')).toMatchObject({ min: 4.5, text: '--vc-button-foreground', background: '--vc-button' });
  });

  it('copies a bundled theme and its token file into the folder once, and refuses an unknown ID', async () => {
    const themes = appearance();
    let copied = 0;
    const copy = themeRoutes(themes, () => copied++, () => ({ themes: [], searched: [] })).find((route) => route.route.path.endsWith('theme-copy'));
    const answer = (id: string) => copy!.answer({ id }, { key: 'p1', remote: false } as never);

    expect(await answer('nord')).toMatchObject({ status: 200, body: { copied: true } });
    expect(readFileSync(join(folder, 'nord.css'), 'utf8')).toBe(PAGE_THEMES.presets['nord']!.css);
    expect(readFileSync(join(folder, 'nord.tokens.json'), 'utf8')).toBe(PAGE_THEMES.presets['nord']!.tokens);
    expect(themes.list().find((theme) => theme.id === 'nord')).toMatchObject({ preset: false });
    const before = statSync(join(folder, 'nord.css')).mtimeMs;

    expect(await answer('nord')).toMatchObject({ status: 409 });
    expect(statSync(join(folder, 'nord.css')).mtimeMs).toBe(before);
    expect(await answer('2026-light')).toMatchObject({ status: 200 });
    expect(await answer('nope')).toMatchObject({ status: 404 });
    expect(copied).toBe(2);
  });

  it('imports a VS Code theme file into the folder as a theme file and token file, asks before replacing one, and removes it', async () => {
    const source = join(folder, '..', 'vscode', 'themes');
    const path = join(source, 'faded-dusk-color-theme.json');
    const themes = appearance();
    let changed = 0;
    const routes = themeRoutes(themes, () => changed++, () => ({ themes: [], searched: [] }));
    const route = (name: string) => (input: Record<string, unknown>) => routes.find((one) => one.route.path.endsWith(name))!.answer(input, { key: 'p1', remote: false } as never);

    mkdirSync(source, { recursive: true });
    writeFileSync(path, '// Faded Dusk\n{ "name": "Faded Dusk", "type": "light", "colors": { "sideBar.background": "#f0e8dd", "editor.background": "#fbf6ef", }, "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#8a8170" } }] }');

    const first = await route('theme-import')({ path, replace: false });

    expect(first).toMatchObject({ status: 200, body: { theme: { id: 'faded-dusk', label: 'Faded Dusk', scheme: 'light', preset: false, path: join(folder, 'faded-dusk.css'), error: null, problems: [] }, notes: [] } });
    const header = readFileSync(join(folder, 'faded-dusk.css'), 'utf8').split('\n')[1]!;

    expect(header.startsWith(` * Faded Dusk (light), from ${path}, on `)).toBe(true);
    expect(header).toMatch(/, on \d{4}-\d{2}-\d{2}\.$/);
    expect(readFileSync(join(folder, 'faded-dusk.css'), 'utf8')).toContain('  --vc-chrome: #f0e8dd; /* sideBar.background */\n');
    expect(JSON.parse(readFileSync(join(folder, 'faded-dusk.tokens.json'), 'utf8')).tokenColors).toEqual([{ scope: 'comment', settings: { foreground: '#8a8170' } }]);
    expect(await route('theme-import')({ path, replace: false })).toMatchObject({ status: 409, body: { id: 'faded-dusk' } });
    // Replaced by a version whose token colors are a .tmTheme: the old token file goes, so code shows 2026's colors.
    writeFileSync(path, '{ "name": "Faded Dusk", "type": "light", "colors": {}, "tokenColors": "./dusk.tmTheme" }');
    expect(await route('theme-import')({ path, replace: true })).toMatchObject({ status: 200, body: { notes: [expect.stringContaining('.tmTheme')] } });
    expect(readdirSync(folder)).toEqual(['faded-dusk.css']);
    expect(await route('theme-import')({ path: join(source, 'none.json'), replace: false })).toMatchObject({ status: 400, body: { error: `Could not import ${join(source, 'none.json')}: ${join(source, 'none.json')} does not exist.` } });
    expect(await route('theme-remove')({ id: 'faded-dusk' })).toEqual({ status: 200, body: { removed: true, bundled: false } });
    expect(readdirSync(folder)).toEqual([]);
    expect(await route('theme-remove')({ id: 'monokai' })).toMatchObject({ status: 404 });
    // A copy of a bundled theme: the bundled one shows in its place.
    write('nord.css', dark('  --vc-chrome: #101010;'));
    expect(await route('theme-remove')({ id: 'nord' })).toEqual({ status: 200, body: { removed: true, bundled: true } });
    expect(themes.list().find((theme) => theme.id === 'nord')).toMatchObject({ preset: true });
    expect(changed).toBe(4);
  });

  it("makes a theme's ID from its label", () => {
    expect(['Solarized Light', 'Rosé Pine Dawn', 'GitHub Dark (Dimmed)', '???'].map(themeId)).toEqual(['solarized-light', 'rose-pine-dawn', 'github-dark-dimmed', 'theme']);
  });
});
