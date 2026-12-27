import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';

lowPriority();

// The tests run git and npm on scratch repositories.
export default defineConfig({
  ...sourceResolution,
  test: { name: '@volant/plugin-follow-main', env: { ...testTemp(), TZ: TEST_TIME_ZONE }, include: ['src/**/test/**/*.test.ts'], setupFiles: ['../../tools/vitest-wait.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
});
