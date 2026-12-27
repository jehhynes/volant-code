// The builds server.js install copies into the Volant Code folder: the server bundle, the terminal holder with its
// native module, Mermaid, the web page's diff viewer and the browser extension, listed in release.json. apps/server/build.cjs writes them to
// apps/server/dist/install for npm run install-local.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..', '..');

/** Every file under a folder, relative with forward slashes, sorted. */
function filesUnder(root, dir = root) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(root, path.join(dir, entry.name)) : [path.relative(root, path.join(dir, entry.name)).replaceAll('\\', '/')]))
    .sort();
}

/** Copies the files of a package folder that `wanted` keeps into a target folder. */
function copyFiles(source, target, wanted) {
  for (const file of filesUnder(source).filter(wanted)) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
}

/**
 * Copies the files node-pty loads at run time: its package.json, its lib scripts without tests, and its binaries without debug symbols: the
 * prebuilds of every platform, so one release installs on each, and build/Release where npm built it from source here.
 */
function copyNodePty(holderDir) {
  let source;

  try {
    source = path.dirname(require.resolve('node-pty/package.json'));
  } catch {
    // An optional dependency npm could not build here; the release then lacks the holder's native module, and server.js install refuses it.
    console.warn('node-pty is not installed, so the release has no terminal host native module and cannot be installed.');
    return;
  }

  const files = filesUnder(source);
  // node-pty's own install leaves conpty.dll in build/Release beside no module, a copy of the prebuild's.
  const built = files.some((file) => file.startsWith('build/Release/') && file.endsWith('.node'));
  const wanted = (file) =>
    file === 'package.json' ||
    (file.startsWith('lib/') && file.endsWith('.js') && !file.endsWith('.test.js')) ||
    ((file.startsWith('prebuilds/') || (built && file.startsWith('build/Release/'))) && !/\.(pdb|lib|exp|iobj|ipdb|obj|tlog|lastbuildstate|recipe)$/.test(file) && !file.includes('/obj/'));

  if (!built && !files.some((file) => file.startsWith(`prebuilds/${process.platform}-${process.arch}/`) && file.endsWith('.node'))) {
    console.warn(`node-pty has no binary for ${process.platform}-${process.arch}, so the release cannot be installed here.`);
  }

  copyFiles(source, path.join(holderDir, 'node_modules', 'node-pty'), wanted);
}

/** Names a holder build by a hash of every file's path and content, so any change installs a new folder. */
function writeManifest(dir) {
  const files = filesUnder(dir).filter((file) => file !== 'manifest.json');
  const hash = crypto.createHash('sha256');

  for (const file of files) {
    hash.update(file).update('\0').update(fs.readFileSync(path.join(dir, file))).update('\0');
  }

  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ build: hash.digest('hex').slice(0, 16), files }, null, 2));
}

/** The release manifest's file name; packages/server/src/install/release.ts reads it. */
const RELEASE_FILE = 'release.json';

/**
 * Writes the release manifest: each part the build folder carries, with the SHA-256 of each of its files, so an install can tell a complete
 * release from an incomplete one. A part the build could not make is left out, and an install refuses the release.
 */
function writeRelease(outdir) {
  const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(outdir, file))).digest('hex');
  const under = (dir) => (fs.existsSync(path.join(outdir, dir)) ? filesUnder(path.join(outdir, dir)).map((file) => `${dir}/${file}`) : []);
  const holder = under('holder');
  const parts = {
    server: ['server.js'],
    holder: holder.filter((file) => !file.endsWith('.node')),
    holderNative: holder.filter((file) => file.endsWith('.node')),
    mermaid: ['mermaid/mermaid.min.js'],
    diffViewer: under('diff'),
    browserExtension: under('chrome'),
    includedPlugins: under('included'),
  };
  const release = { parts: {} };

  for (const [name, files] of Object.entries(parts)) {
    const present = files.filter((file) => fs.existsSync(path.join(outdir, file)));

    if (present.length > 0) {
      release.parts[name] = Object.fromEntries(present.map((file) => [file, sha256(file)]));
    }
  }

  fs.writeFileSync(path.join(outdir, RELEASE_FILE), `${JSON.stringify(release, null, 2)}\n`);
}

/**
 * Copies the files the Volant Code folder's web folder takes: Mermaid's self-contained build, which sets `globalThis.mermaid`, so diagrams draw offline;
 * the web page's diff viewer, built by packages/web into its own folder with a manifest; and the browser extension's unpacked build, which the
 * web page offers for download.
 */
function copyWebAssets(outdir) {
  fs.mkdirSync(path.join(outdir, 'mermaid'), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(require.resolve('mermaid/package.json')), 'dist', 'mermaid.min.js'), path.join(outdir, 'mermaid', 'mermaid.min.js'));

  const diff = path.join(ROOT, 'packages', 'web', 'dist', 'diff');

  if (fs.existsSync(path.join(diff, 'manifest.json'))) {
    fs.cpSync(diff, path.join(outdir, 'diff'), { recursive: true });
  } else {
    console.warn('packages/web has not built its diff viewer, so the release cannot be installed. Build packages/web first.');
  }

  const chrome = path.join(ROOT, 'extensions', 'chrome', 'dist');

  if (fs.existsSync(path.join(chrome, 'manifest.json'))) {
    fs.cpSync(chrome, path.join(outdir, 'chrome'), { recursive: true });
  } else {
    console.warn('extensions/chrome has not been built, so the release cannot be installed. Build extensions/chrome first.');
  }
}

/** Copies the skills (`skills/`) into `target`, with the plugin guide and the source contract the plugin skill reads, so neither has a copy to keep in step. */
function copySkills(target, root = ROOT) {
  const reference = path.join(target, 'plugin', 'reference');

  fs.cpSync(path.join(root, 'skills'), target, { recursive: true });
  fs.mkdirSync(reference, { recursive: true });
  fs.copyFileSync(path.join(root, 'docs', 'guide', 'plugins.md'), path.join(reference, 'plugins.md'));
  fs.copyFileSync(path.join(root, 'packages', 'domain', 'src', 'contract', 'source.ts'), path.join(reference, 'source.ts'));
}

/**
 * Copies each included plugin's build (`plugins/<id>/dist`, its workspace's build) into `included/<id>`, with Volant Code's version in its
 * manifest, and the skills (`skills/`), and writes `included/manifest.json` naming the build by a hash of every file, with an empty list when no plugin is included.
 * Answers the build. A plugin folder without a built manifest of its own ID fails the build, since a release without it would show the plugin
 * as missing everywhere.
 */
function copyIncluded(outdir, version, root = ROOT) {
  const target = path.join(outdir, 'included');
  const plugins = path.join(root, 'plugins');

  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });

  for (const id of fs.existsSync(plugins) ? fs.readdirSync(plugins).filter((name) => fs.existsSync(path.join(plugins, name, 'package.json'))) : []) {
    const dist = path.join(plugins, id, 'dist');
    let manifest;

    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dist, 'volant-plugin.json'), 'utf8'));
    } catch (error) {
      throw new Error(`plugins/${id} has no built volant-plugin.json in dist (${error.message}); build it first.`);
    }

    if (manifest.id !== id) throw new Error(`plugins/${id}/dist/volant-plugin.json has the id ${manifest.id}; name its folder plugins/${manifest.id}.`);

    fs.cpSync(dist, path.join(target, id), { recursive: true });
    fs.writeFileSync(path.join(target, id, 'volant-plugin.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
  }

  // The skills the page's own sessions follow (docs/product.md, Connect your process); without a plugin manifest, no plugin is listed for them.
  if (fs.existsSync(path.join(root, 'skills'))) copySkills(path.join(target, 'skills'), root);

  writeManifest(target);
  return JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).build;
}

/**
 * The esbuild configs of the server bundle and the terminal holder, written under `outdir`. Every config builds from
 * apps/server, so the server bundle is the same file, and the same build, wherever it is written.
 */
function carriedConfigs(outdir, version, included, source, released) {
  const out = path.resolve(outdir);
  // jsonc-parser's main, a UMD build, requires its parts at run time, which a bundle cannot follow; its ESM build is bundled instead.
  const common = { absWorkingDir: __dirname, bundle: true, format: 'cjs', platform: 'node', target: 'node22', logLevel: 'info', alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' } };
  const holderDir = path.join(out, 'holder');
  const after = (name, done) => ({ name, setup: (build) => build.onEnd((result) => { if (result.errors.length === 0) done(); }) });
  // In watch mode each rebuild rewrites the release manifest, so the folder stays installable.
  const release = after('release', () => writeRelease(out));

  return [
    { ...common, entryPoints: { server: 'src/main.ts' }, define: { __VOLANT_VERSION__: JSON.stringify(version), __VOLANT_INCLUDED__: JSON.stringify(included), __VOLANT_SOURCE__: JSON.stringify(source), __VOLANT_RELEASED__: JSON.stringify(released) }, outdir: out, sourcemap: true, plugins: [release] },
    // The terminal holder runs on the operator's Node.js because node-pty is a native module.
    // node-pty stays outside the bundle: it loads its binaries, a worker script and a console-list agent from its own folder.
    // After each build, watch mode included, the folder gets node-pty and a new manifest, so it can be installed.
    { ...common, entryPoints: { holder: '../../packages/holder/src/main.ts' }, external: ['node-pty'], outdir: holderDir, plugins: [after('holder-files', () => { copyNodePty(holderDir); writeManifest(holderDir); }), release] },
  ];
}

/**
 * Writes the carried builds and their release manifest into `outdir`, in the layout installRelease reads (packages/server/src/install/release.ts). The server bundle names `source`, the
 * checkout and commit of a build from source (tools/source.mjs), or `released`, when an npm release was packed. With `watch`, keeps rebuilding the server and holder builds until the process ends.
 */
async function buildCarried(outdir, { version, source = null, released = null, watch = false }) {
  copyWebAssets(outdir);

  const configs = carriedConfigs(outdir, version, copyIncluded(outdir, version), source, released);

  if (watch) {
    for (const config of configs) {
      await (await esbuild.context(config)).watch();
    }

    return;
  }

  await Promise.all(configs.map((config) => esbuild.build(config)));
  // Once both builds have ended, since each build's own rewrite can read the other's files mid-write.
  writeRelease(outdir);
}

module.exports = { buildCarried, copyIncluded, copySkills };
