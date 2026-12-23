// Builds each module of src/ into dist/ as JavaScript. Its types come from the source, whose types of packages/web/src no build declares.
import { globSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import esbuild from 'esbuild';

const dist = join(import.meta.dirname, 'dist');

rmSync(dist, { recursive: true, force: true });
await esbuild.build({ entryPoints: globSync('src/*.ts', { cwd: import.meta.dirname }).map((file) => join(import.meta.dirname, file)), outdir: dist, format: 'esm', target: 'es2022', logLevel: 'warning' });
