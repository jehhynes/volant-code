import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundledPackages, packageJson, PLATFORMS, releaseProblem } from '../pack.mjs';

const ROOT = join(import.meta.dirname, '..', '..');

describe('the npm package', () => {
  it('names the repository trusted publishing checks, and installs nothing else', () => {
    const made = packageJson('1.2.3') as Record<string, unknown>;

    expect(made).toMatchObject({ name: 'volant-code', version: '1.2.3', repository: { url: 'git+https://github.com/jehhynes/volant-code.git' }, engines: { node: '>=24' } });
    expect(Object.keys(made)).not.toEqual(expect.arrayContaining(['dependencies']));
    expect(Object.keys(made)).not.toEqual(expect.arrayContaining(['scripts']));
  });

  it('refuses a release that lacks a platform or holds a module built here', () => {
    const all = PLATFORMS.map((platform) => `holder/node_modules/node-pty/prebuilds/${platform}/pty.node`);

    expect(releaseProblem(all)).toBeNull();
    expect(releaseProblem(all.slice(1))).toBe('node-pty has no prebuild for darwin-arm64.');
    expect(releaseProblem([...all, 'holder/node_modules/node-pty/build/Release/pty.node'])).toMatch(/built from source/);
  });

  it('lists the licenses of what the bundles hold, nested packages included, and of no tool', () => {
    const lock = { packages: {
      '': {}, 'packages/web': { devDependencies: { shown: '1', vitest: '1' } },
      'node_modules/shown': { dependencies: { inner: '1', outer: '1' } }, 'node_modules/shown/node_modules/inner': {},
      'node_modules/inner': {}, 'node_modules/outer': {}, 'node_modules/vitest': { dependencies: { only: '1' } }, 'node_modules/only': {},
    } };

    expect(bundledPackages(lock)).toEqual(['node_modules/outer', 'node_modules/shown', 'node_modules/shown/node_modules/inner']);
    expect(bundledPackages(JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')))).toEqual(expect.arrayContaining(['node_modules/preact', 'node_modules/mermaid', 'node_modules/node-pty', 'node_modules/ws', 'node_modules/@vscode/codicons']));
  });
});

describe('bin.js', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'volant-bin-'));
    mkdirSync(join(folder, 'release'));
    copyFileSync(join(ROOT, 'tools', 'npm', 'bin.js'), join(folder, 'bin.js'));
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ engines: { node: '>=24' } }));
    writeFileSync(join(folder, 'release', 'server.js'), 'const { PATH, Path, ...rest } = process.env; console.log(JSON.stringify({ args: process.argv.slice(2), path: PATH ?? Path, npm: Object.keys(rest).filter((name) => /^(npm_|INIT_CWD)/i.test(name)) })); process.exit(7);');
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const run = (args: string[], env: NodeJS.ProcessEnv = process.env) => spawnSync(process.execPath, [join(folder, 'bin.js'), ...args], { encoding: 'utf8', env });

  it('runs setup, or the command given, and answers its exit code', () => {
    const args = (given: string[]) => { const ran = run(given); expect(ran.status).toBe(7); return (JSON.parse(ran.stdout) as { args: string[] }).args; };

    expect(args([])).toEqual(['setup']);
    expect(args(['--no-open'])).toEqual(['setup', '--no-open']);
    expect(args(['--help'])).toEqual(['--help']);
    expect(args(['uninstall', '--yes'])).toEqual(['uninstall', '--yes']);
  });

  it("leaves npm's variables and the project's commands out of the server's environment", () => {
    const kept = join(folder, 'tools');
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^path$/i.test(name)));

    env['PATH'] = [join(folder, 'node_modules', '.bin'), join(folder, 'lib', 'node-gyp-bin'), kept].join(delimiter);
    env['npm_config_prefix'] = 'x';
    env['INIT_CWD'] = folder;
    expect(JSON.parse(run([], env).stdout)).toMatchObject({ path: kept, npm: [] });
  });

  it('says which Node.js is needed, and runs nothing, on an older one', () => {
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ engines: { node: '>=999' } }));

    const ran = run([]);

    expect(ran).toMatchObject({ status: 1, stdout: '' });
    expect(ran.stderr).toMatch(/needs Node\.js 999 or newer.*nodejs\.org/);
  });
});
