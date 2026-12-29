import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findVsCodeThemes, readVsCodeTheme } from '../vsCodeThemes.js';

let root: string;
// Discovery also checks system install folders; only this test's fixture filesystem exists.
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();

  return { ...fs, existsSync: (path: Parameters<typeof fs.existsSync>[0]) => (String(path) === root || String(path).startsWith(root + sep)) && fs.existsSync(path) };
});

const write = (path: string, text: string): string => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
  return join(root, path);
};
/** An extension folder as VS Code lays it out: package.json contributing `themes`, with its labels in package.nls.json as the built-ins keep them. */
const extension = (folder: string, name: string, themes: { label: string; uiTheme: string; path: string; id?: string }[], nls?: Record<string, string>): void => {
  write(join(folder, 'package.json'), JSON.stringify({ name, publisher: 'vscode', version: '1.150.0', contributes: { themes } }));
  if (nls !== undefined) write(join(folder, 'package.nls.json'), JSON.stringify(nls));
  for (const theme of themes) write(join(folder, theme.path), '{ "colors": {} }');
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vscode-themes-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('findVsCodeThemes', () => {
  it("lists Windows VS Code's installed and newest built-in themes, those its settings choose first, and skips an extension left behind by an update", () => {
    const home = join(root, 'home');
    const programs = join(root, 'local', 'Programs', 'Microsoft VS Code');

    // The installed folder: extensions.json names the current version only.
    write('home/.vscode/extensions/extensions.json', JSON.stringify([{ identifier: { id: 'acme.night' }, version: '2.0.0', relativeLocation: 'acme.night-2.0.0' }]));
    extension('home/.vscode/extensions/acme.night-2.0.0', 'night', [{ label: 'Night', uiTheme: 'vs-dark', path: './themes/night.json' }, { label: 'Day', uiTheme: 'vs', path: './themes/day.json' }]);
    extension('home/.vscode/extensions/acme.night-1.0.0', 'night', [{ label: 'Night (old)', uiTheme: 'vs-dark', path: './themes/night.json' }]);
    // Built-ins under the versioned folders a Windows build keeps: the newer one is read.
    extension(join('local', 'Programs', 'Microsoft VS Code', 'b26542a094', 'resources', 'app', 'extensions', 'theme-monokai'), 'theme-monokai', [{ label: '%themeLabel%', uiTheme: 'vs-dark', path: './themes/old.json' }], { themeLabel: 'Monokai (old build)' });
    utimesSync(join(programs, 'b26542a094', 'resources', 'app'), new Date(2026, 0, 1), new Date(2026, 0, 1));
    extension(join('local', 'Programs', 'Microsoft VS Code', 'c1c08d4bc3', 'resources', 'app', 'extensions', 'theme-monokai'), 'theme-monokai', [{ label: '%themeLabel%', uiTheme: 'vs-dark', path: './themes/monokai-color-theme.json' }], { themeLabel: 'Monokai' });
    extension(join('local', 'Programs', 'Microsoft VS Code', 'c1c08d4bc3', 'resources', 'app', 'extensions', 'theme-solarized-light'), 'theme-solarized-light', [{ label: '%themeLabel%', uiTheme: 'vs', path: './themes/solarized-light-color-theme.json' }], { themeLabel: 'Solarized Light' });
    write('roaming/Code/User/settings.json', '{\n  // mine\n  "workbench.colorTheme": "Solarized Light",\n  "workbench.preferredDarkColorTheme": "Night",\n}\n');

    const found = findVsCodeThemes(home, { LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'roaming'), PATH: '' }, 'win32');

    expect(found.themes.map(({ label, scheme, extension: id, product, group }) => [group, label, scheme, id, product])).toEqual([
      ['used', 'Night', 'dark', 'vscode.night', 'VS Code'],
      ['used', 'Solarized Light', 'light', 'vscode.theme-solarized-light', 'VS Code'],
      ['installed', 'Day', 'light', 'vscode.night', 'VS Code'],
      ['built-in', 'Monokai', 'dark', 'vscode.theme-monokai', 'VS Code'],
    ]);
    expect(found.themes[3]!.path).toBe(join(programs, 'c1c08d4bc3', 'resources', 'app', 'extensions', 'theme-monokai', 'themes', 'monokai-color-theme.json'));
    expect(found.searched).toEqual([join(home, '.vscode', 'extensions'), join(programs, 'c1c08d4bc3', 'resources', 'app', 'extensions')]);
  });

  it("finds VSCodium's built-ins on Linux through its command on PATH, and lists nothing where no VS Code is", () => {
    const install = join(root, 'opt', 'vscodium');

    extension(join('opt', 'vscodium', 'resources', 'app', 'extensions', 'theme-red'), 'theme-red', [{ label: 'Red', uiTheme: 'vs-dark', path: './themes/red.json' }]);
    write('opt/vscodium/bin/codium', '#!/bin/sh\n');

    expect(findVsCodeThemes(join(root, 'home'), { PATH: join(install, 'bin') }, 'linux').themes).toMatchObject([{ label: 'Red', product: 'VSCodium', group: 'built-in' }]);
    expect(findVsCodeThemes(join(root, 'nobody'), {}, 'linux')).toEqual({ themes: [], searched: [] });
  });
});

describe('readVsCodeTheme', () => {
  it("reads JSONC, follows includes relative to each file with a child's colors over its parent's and its parent's token colors first", () => {
    write('ext/themes/base/grand.json', '{ "type": "dark", "colors": { "editor.background": "#000000", "focusBorder": "#111111" }, "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#555555" } }] }');
    write('ext/themes/parent.json', '{ "include": "./base/grand.json", /* over grand */ "colors": { "editor.background": "#101010", }, "tokenColors": [{ "scope": "string", "settings": { "foreground": "#aaaaaa" } }] }');
    const path = write('ext/themes/child.json', '// child\n{ "name": "Child", "include": "parent.json", "colors": { "sideBar.background": "#202020" } }');

    expect(readVsCodeTheme(path)).toEqual({
      theme: {
        name: 'Child',
        type: 'dark',
        colors: { 'editor.background': '#101010', 'focusBorder': '#111111', 'sideBar.background': '#202020' },
        tokenColors: [{ scope: 'comment', settings: { foreground: '#555555' } }, { scope: 'string', settings: { foreground: '#aaaaaa' } }],
      },
      label: 'Child',
      source: path,
      tokens: true,
      notes: [],
    });
  });

  it("takes the scheme and label its extension contributes it with when the file has no type, as VS Code's Dark Modern has none", () => {
    extension('ext', 'theme-defaults', [{ label: '%lightModern%', uiTheme: 'vs', path: './themes/light_modern.json' }], { lightModern: 'Light Modern' });
    const path = write('ext/themes/light_modern.json', '{ "name": "Light Modern", "colors": {}, "tokenColors": "./light.tmTheme" }');

    expect(readVsCodeTheme(path)).toMatchObject({
      theme: { type: 'light', tokenColors: [] },
      label: 'Light Modern',
      source: `vscode.theme-defaults 1.150.0, ${path}`,
      tokens: false,
      notes: ["The theme's token colors are in ./light.tmTheme, a .tmTheme file, which \"Import\" does not read. Code will show the colors of the 2026 theme."],
    });
  });

  it('refuses a missing file, a missing include, an include cycle and a syntax error, naming the file', () => {
    const a = write('a.json', '{ "include": "b.json" }');
    const b = write('b.json', '{ "include": "a.json" }');
    const lost = write('lost.json', '{ "include": "nowhere.json" }');
    const broken = write('broken.json', '{\n  "colors": {\n    "focusBorder" "#000000"\n  }\n}');

    expect(() => readVsCodeTheme(join(root, 'none.json'))).toThrow(`${join(root, 'none.json')} does not exist.`);
    expect(() => readVsCodeTheme(a)).toThrow(`${a} includes itself: ${a} → ${b} → ${a}.`);
    expect(() => readVsCodeTheme(lost)).toThrow(`${join(root, 'nowhere.json')} does not exist. ${lost} includes that file.`);
    expect(() => readVsCodeTheme(broken)).toThrow(`${broken}, line 3: ColonExpected.`);
  });
});
