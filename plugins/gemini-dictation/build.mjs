// Builds the Gemini dictation plugin into dist/: its manifest, its server module and its page module (tools/plugin-page.mjs).
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import esbuild from 'esbuild';
import { buildPage } from '../../tools/plugin-page.mjs';

const dist = join(import.meta.dirname, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
copyFileSync(join(import.meta.dirname, 'volant-plugin.json'), join(dist, 'volant-plugin.json'));
await esbuild.build({ entryPoints: [join(import.meta.dirname, 'src/server.ts')], outfile: join(dist, 'server.mjs'), bundle: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'warning' });
await buildPage(join(import.meta.dirname, 'src/page.ts'), join(dist, 'page.mjs'));
