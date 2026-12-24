import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { cleanGitEnv } from '../git-guard.mjs';
import { unitTests } from '../run-checks.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = (JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { scripts: Record<string, string> }).scripts['test:unit']!;

// Vitest 5 stopped giving --exclude to web's nested projects, so its browser tests ran at the unit tests' limit and failed commits at random.
it.each([
  ['the hook and npm run verify', unitTests({ projects: ['@volant/web'] }).args],
  ['npm run test:unit', script.split(' ')],
])('%s run web\'s unit tests from both its pools and no integration test', (_, args) => {
  const [, , ...options] = args;
  const { status, stdout, stderr } = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly', ...options], { cwd: root, encoding: 'utf8', env: cleanGitEnv() });

  expect(status, stderr).toBe(0);
  expect(stdout).toContain('packages/web/src/shell/test/pageErrors.test.ts');
  expect(stdout).toMatch(/packages\/web\/src\/\S+\/viewer\.test\.ts/);
  expect(stdout).not.toContain('.int.test.');
}, 30_000);
