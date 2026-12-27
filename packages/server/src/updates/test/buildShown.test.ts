import { expect, it } from 'vitest';
import { buildShown } from '../buildShown.js';

it('names a release by its version and time, a build from source by its commit and that commit\'s time, and one of no single commit by its hash', () => {
  const build = '4e1b07c2d9a35f60';
  const checkout = '/home/alex/volant-code';
  const unknown = { build: 'Built from source, commit unknown (build 4e1b07c2d9a35f60)' };

  expect(buildShown({ release: { version: '1.2.0', released: 5 }, source: null, build })).toEqual({ build: '1.2.0', buildAt: 5 });
  expect(buildShown({ release: null, source: { checkout, commit: '38f952d2c0123456789012345678901234567890', committedAt: 7 }, build })).toEqual({ build: 'Built from source, commit 38f952d2c', buildAt: 7 });
  // A checkout that changed during its build keeps the time of the commit it no longer names.
  expect(buildShown({ release: null, source: { checkout, commit: null, committedAt: 7 }, build })).toEqual(unknown);
  expect(buildShown({ release: null, source: null, build })).toEqual(unknown);
});
