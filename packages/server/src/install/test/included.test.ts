import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { includedFolder, installIncluded, pruneIncluded, readIncluded } from '../included.js';
import { tempHome } from '../../test/helpers.js';

const BUILD = 'aaaaaaaaaaaaaaaa';
let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

/** A build folder's `included`, as apps/server/carried.cjs writes it, holding one plugin. */
function carried(dir: string, build = BUILD): string {
  mkdirSync(join(dir, 'included', 'meter'), { recursive: true });
  writeFileSync(join(dir, 'included', 'meter', 'volant-plugin.json'), '{"id":"meter"}');
  writeFileSync(join(dir, 'included', 'manifest.json'), JSON.stringify({ build, files: ['meter/volant-plugin.json'] }));
  return join(dir, 'included');
}

it("finds the included build beside a build folder's bundle, and beside the installed bundle once installed, by the build the bundle names", () => {
  const dist = join(temp.home, 'dist');
  const volant = join(temp.home, '.volant');

  carried(dist);
  expect(includedFolder(dist, BUILD)).toBe(join(dist, 'included'));
  expect(includedFolder(dist, 'bbbbbbbbbbbbbbbb')).toBeNull();
  expect(includedFolder(dist, null)).toBeNull();

  expect(installIncluded(join(dist, 'included'), volant)).toBe(BUILD);
  expect(includedFolder(volant, BUILD)).toBe(join(volant, 'included', BUILD));
  expect(readIncluded(join(volant, 'included', BUILD))).toEqual({ build: BUILD, files: ['meter/volant-plugin.json'] });
});

it('keeps the build before at install, for the server running now, and the installed server prunes every build but its own', () => {
  const volant = join(temp.home, '.volant');

  installIncluded(carried(join(temp.home, 'one')), volant);
  installIncluded(carried(join(temp.home, 'two'), 'bbbbbbbbbbbbbbbb'), volant);
  expect(readdirSync(join(volant, 'included')).sort()).toEqual([BUILD, 'bbbbbbbbbbbbbbbb']);

  pruneIncluded(volant, 'bbbbbbbbbbbbbbbb');
  expect(readdirSync(join(volant, 'included'))).toEqual(['bbbbbbbbbbbbbbbb']);
  expect(existsSync(join(volant, 'included', 'bbbbbbbbbbbbbbbb', 'meter', 'volant-plugin.json'))).toBe(true);
});

it('refuses a manifest that names a file outside its folder, or no build', () => {
  const dir = join(temp.home, 'bad');

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ build: BUILD, files: ['../server.js'] }));
  expect(readIncluded(dir)).toBeNull();
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ files: [] }));
  expect(installIncluded(dir, join(temp.home, '.volant'))).toBeNull();
});
