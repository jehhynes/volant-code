// npm run build in apps/server, after tsc: writes the carried builds to dist/install, from which npm run install-local runs server.js install.
const fs = require('node:fs');
const path = require('node:path');
const { buildCarried } = require('./carried.cjs');
const { version } = require('./package.json');

const outdir = path.join(__dirname, 'dist', 'install');

// A file left from an earlier build would be installed with the new one.
fs.rmSync(outdir, { recursive: true, force: true });
fs.mkdirSync(outdir, { recursive: true });
// The builds are CommonJS, and apps/server's package.json makes .js files modules, so npm run install-local could not run server.js here without this.
fs.writeFileSync(path.join(outdir, 'package.json'), '{ "type": "commonjs" }\n');

async function build() {
  // With --watch (npm run watch), keeps rebuilding the server and holder builds.
  if (process.argv.includes('--watch')) return buildCarried(outdir, { version, watch: true });

  const { buildWithSource } = await import('../../tools/source.mjs');

  return buildWithSource(path.join(__dirname, '..', '..'), JSON.parse(process.env.VOLANT_SOURCE ?? 'null'), (source) => buildCarried(outdir, { version, source }));
}

build().catch((error) => {
  console.error(error);
  process.exit(1);
});
