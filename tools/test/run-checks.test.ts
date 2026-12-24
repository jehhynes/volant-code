import { describe, expect, it } from 'vitest';
import { integrationTests, unitTests } from '../run-checks.mjs';

describe('unitTests', () => {
  it('allows no tests only when projects are named', () => {
    // apps/server has only integration tests, so a named project may have none; every workspace's run, or named files, must find some.
    expect(unitTests({ projects: ['@volant/server-app'] }).args).toEqual(['vitest', 'run', '--mode', 'unit', '--coverage.enabled=false', '--passWithNoTests', '--exclude', '**/*.int.test.ts', '--exclude', '**/node_modules/**', '--project', '@volant/server-app']);
    expect(unitTests().args).not.toContain('--passWithNoTests');
    expect(unitTests({ projects: ['@volant/web'], files: ['packages/web/test/page.test.ts'] }).args).not.toContain('--passWithNoTests');
  });
});

describe('integrationTests', () => {
  it('runs only integration test files, of the named projects or all, with CI set for its timeouts', () => {
    expect(integrationTests({ projects: ['@volant/web', '@volant/server'] })).toMatchObject({
      args: ['vitest', 'run', '--coverage.enabled=false', '--passWithNoTests', '--project', '@volant/web', '--project', '@volant/server', '.int.test.'],
      env: { CI: '1' },
    });
    expect(integrationTests().args).not.toContain('--project');
  });
});
