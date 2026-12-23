import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';
import { ciTimeouts } from '../../tools/vitest-timeouts.js';

lowPriority();

// The page module's parts render with the page's own exports, which the page puts on globalThis.volant and the build reads from there.
export default defineConfig({
  ...sourceResolution,
  resolve: { alias: { '@volant/page': fileURLToPath(new URL('../../packages/web/src/plugins/exports.ts', import.meta.url)) } },
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  test: {
    name: '@volant/plugin-browser-dictation',
    env: { ...testTemp(), TZ: TEST_TIME_ZONE },
    ...ciTimeouts,
    environment: 'jsdom',
    include: ['src/**/test/**/*.test.{ts,tsx}'],
  },
});
