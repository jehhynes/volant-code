// Builds Follow main into dist/: its manifest and its server module.
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import esbuild from 'esbuild';

const dist = join(import.meta.dirname, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
copyFileSync(join(import.meta.dirname, 'volant-plugin.json'), join(dist, 'volant-plugin.json'));
await esbuild.build({ entryPoints: [join(import.meta.dirname, 'src/server.ts')], outfile: join(dist, 'server.mjs'), bundle: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'warning' });
