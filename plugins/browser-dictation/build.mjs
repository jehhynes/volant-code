// Builds browser dictation into dist/: its manifest and its page module (tools/plugin-page.mjs).
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildPage } from '../../tools/plugin-page.mjs';

const dist = join(import.meta.dirname, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
copyFileSync(join(import.meta.dirname, 'volant-plugin.json'), join(dist, 'volant-plugin.json'));
await buildPage(join(import.meta.dirname, 'src/page.ts'), join(dist, 'page.mjs'));
