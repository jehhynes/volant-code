#!/usr/bin/env node
// npm run package -- <x.y.z>: writes the npm package `volant-code` of that version into dist/npm from the built workspaces: the release
// apps/server's build carries, for every platform, bin.js (tools/npm/bin.js), and the licenses of the packages its bundles hold.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The platforms the package installs on: node-pty's prebuilds. */
export const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'];

/** The workspaces' direct dependencies no bundle holds. One missing here only adds a license. */
const TOOLS = /^(@types\/.*|@vitest\/.*|@volant\/.*|esbuild|jsdom|playwright-core|stylelint|svg2ttf|svgpath|typescript|vitest|web-ext|yazl)$/;

/** The package.json of the npm package. Trusted publishing refuses one whose `repository.url` is not the repository that publishes it. */
export function packageJson(version) {
  return {
    name: 'volant-code',
    version,
    description: 'Control plane for coding agents: runs on your machine, triages tickets into playbooks and launches sessions in Claude Code, Codex and Antigravity.',
    keywords: ['claude-code', 'codex', 'antigravity', 'coding-agents', 'ai-agents', 'agent-orchestration', 'control-plane', 'developer-tools'],
    license: 'MIT',
    homepage: 'https://volantcode.dev',
    repository: { type: 'git', url: 'git+https://github.com/jehhynes/volant-code.git' },
    bin: { 'volant-code': 'bin.js' },
    files: ['bin.js', 'release', 'THIRD-PARTY-LICENSES'],
    engines: { node: '>=24' },
  };
}

/** The installed packages the bundles may hold, as package-lock.json paths: the workspaces' dependencies but the tools, and theirs. */
export function bundledPackages(lock) {
  const { packages } = lock;
  const found = new Set();
  const visit = (from, name) => {
    // As Node.js looks a package up: in the node_modules of the folder, then of each above it.
    for (let base = from; ; base = base.slice(0, Math.max(0, base.lastIndexOf('/')))) {
      const at = `${base === '' ? '' : `${base}/`}node_modules/${name}`;
      const entry = packages[at];

      if (entry !== undefined) {
        if (entry.link === true || found.has(at)) return;
        found.add(at);
        for (const next of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) visit(at, next);
        return;
      }

      if (base === '') return;
    }
  };

  for (const [at, entry] of Object.entries(packages)) {
    if (at === '' || at.includes('node_modules/')) continue;

    for (const name of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies, ...entry.devDependencies })) {
      if (!TOOLS.test(name)) visit(at, name);
    }
  }

  return [...found].sort();
}

/** The license texts of `paths`, installed under `root`; a package without a license file is listed with the license it declares. */
function licenses(root, paths) {
  return paths
    .filter((at) => existsSync(join(root, at, 'package.json')))
    .map((at) => {
      const { name, version, license } = JSON.parse(readFileSync(join(root, at, 'package.json'), 'utf8'));
      const texts = readdirSync(join(root, at)).filter((file) => /^(licen[cs]e|notice|copying)/i.test(file)).map((file) => readFileSync(join(root, at, file), 'utf8').trim());

      return `${name} ${version} (${typeof license === 'string' ? license : 'see below'})\n\n${texts.join('\n\n')}`.trim();
    })
    .join(`\n\n${'-'.repeat(80)}\n\n`);
}

/** What keeps a release folder from installing on every platform, or null. */
export function releaseProblem(files) {
  if (files.some((file) => file.includes('/build/Release/'))) return 'node-pty was built from source here, so its module runs only on this platform; install it with its prebuilds.';

  const missing = PLATFORMS.filter((platform) => !files.some((file) => file.startsWith(`holder/node_modules/node-pty/prebuilds/${platform}/`) && file.endsWith('.node')));

  return missing.length === 0 ? null : `node-pty has no prebuild for ${missing.join(', ')}.`;
}

/** Writes the npm package of `version` into `out`, from the built checkout `root`. */
export async function pack(root, out, version) {
  const { buildCarried } = createRequire(import.meta.url)('../apps/server/carried.cjs');
  const release = join(out, 'release');

  rmSync(out, { recursive: true, force: true });
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, 'package.json'), '{ "type": "commonjs" }\n');
  // The package cannot know when npm publishes it, which the release workflow does after its checks.
  await buildCarried(release, { version, released: Date.now() });
  rmSync(join(release, 'server.js.map'));

  const problem = releaseProblem(Object.values(JSON.parse(readFileSync(join(release, 'release.json'), 'utf8')).parts).flatMap((part) => Object.keys(part)));

  if (problem !== null) throw new Error(problem);

  writeFileSync(join(out, 'package.json'), `${JSON.stringify(packageJson(version), null, 2)}\n`);
  copyFileSync(join(root, 'tools', 'npm', 'bin.js'), join(out, 'bin.js'));
  for (const file of ['README.md', 'LICENSE']) copyFileSync(join(root, file), join(out, file));
  writeFileSync(join(out, 'THIRD-PARTY-LICENSES'), `${licenses(root, bundledPackages(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))))}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const version = process.argv[2] ?? '';

  if (!/^\d+\.\d+\.\d+$/.test(version) || version === '0.0.0') {
    console.error('Usage: npm run package -- <x.y.z>, above 0.0.0, which names a source build');
    process.exit(1);
  }

  await pack(root, join(root, 'dist', 'npm'), version);
  console.log(`Wrote volant-code ${version} into dist/npm.`);
}
