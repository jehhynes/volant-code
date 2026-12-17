import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';
import { ciTimeouts } from '../../tools/vitest-timeouts.js';

lowPriority();

export default defineConfig({
  ...sourceResolution,
  test: {
    name: '@volant/plugin-zoho',
    env: { ...testTemp(), TZ: TEST_TIME_ZONE },
    ...ciTimeouts,
    setupFiles: ['../../tools/vitest-wait.ts'],
    include: ['src/**/test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/test/**'],
      thresholds: { lines: 85, branches: 85, functions: 85, statements: 85 },
    },
  },
});
