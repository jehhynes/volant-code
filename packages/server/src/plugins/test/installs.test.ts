import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { tempHome } from '../../test/helpers.js';
import { installsFolder, inventoryChanges, inventoryOf, ownFolder, pruneInstalls, readInstall } from '../installs.js';

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

it("names each file changed, added or missing since the inventory, and a link in the folder", () => {
  const folder = join(temp.home, 'release');

  mkdirSync(join(folder, 'ui'), { recursive: true });
  writeFileSync(join(folder, 'index.mjs'), 'one');
  writeFileSync(join(folder, 'ui', 'app.html'), '<p>');
  writeFileSync(join(folder, 'gone.js'), '');

  const inventory = inventoryOf(folder);

  expect(inventory.map((file) => [file.path, file.size])).toEqual([['gone.js', 0], ['index.mjs', 3], ['ui/app.html', 3]]);
  expect(inventoryChanges(folder, inventory)).toBeNull();

  // The same size with other bytes is a change.
  writeFileSync(join(folder, 'index.mjs'), 'two');
  writeFileSync(join(folder, 'extra.js'), '');
  rmSync(join(folder, 'gone.js'));
  expect(inventoryChanges(folder, inventory)).toBe('gone.js missing, index.mjs changed, extra.js added');

  symlinkSync(join(temp.home), join(folder, 'ui', 'home'), 'junction');
  expect(inventoryChanges(folder, inventory)).toBe('ui/home is a link or a special file');
  expect(inventoryChanges(join(temp.home, 'none'), inventory)).toBe('the folder is missing');
});

it('makes its own folders, and refuses one that is a junction or a file', () => {
  expect(existsSync(ownFolder(temp.home, 'plugins', 'week-log'))).toBe(true);

  mkdirSync(join(temp.home, 'elsewhere'));
  symlinkSync(join(temp.home, 'elsewhere'), join(temp.home, '.volant', 'plugins', 'notes'), 'junction');
  writeFileSync(join(temp.home, '.volant', 'staging'), '');
  expect(() => ownFolder(temp.home, 'plugins', 'notes')).toThrow('~/.volant/plugins/notes is a link or a file. Volant Code installs plugins only into its own folders.');
  expect(() => ownFolder(temp.home, 'staging')).toThrow('~/.volant/staging is a link or a file');
});

it('reads an install record, none, or one that is damaged', () => {
  expect(readInstall(temp.home, 'week-log')).toBeNull();

  mkdirSync(installsFolder(temp.home, 'week-log'), { recursive: true });
  const damaged = { error: 'the plugin\'s install record ~/.volant/plugins/week-log/install.json is damaged. Install the plugin again.' };

  writeFileSync(join(installsFolder(temp.home, 'week-log'), 'install.json'), '{ "source": "release" }');
  expect(readInstall(temp.home, 'week-log')).toEqual(damaged);
  writeFileSync(join(installsFolder(temp.home, 'week-log'), 'install.json'), JSON.stringify({ id: 'week-log', source: 'release', release: { tag: 'v1.0.0', sha256: 'a'.repeat(64), inventory: [null] } }));
  expect(readInstall(temp.home, 'week-log')).toEqual(damaged);
});

it('deletes the installs of plugins settings.json no longer pins, only folders with a record, never through a linked folder', () => {
  for (const id of ['week-log', 'notes', 'forum', 'other']) mkdirSync(installsFolder(temp.home, id), { recursive: true });
  for (const id of ['week-log', 'notes', 'forum']) writeFileSync(join(installsFolder(temp.home, id), 'install.json'), '{}');

  // forum's entry is present but holds a pin the parser refuses; it is not a removal.
  pruneInstalls(temp.home, { 'week-log': { release: {} }, notes: { path: '~/notes' }, forum: { release: 'typo' } });
  expect(['week-log', 'notes', 'forum', 'other'].map((id) => existsSync(installsFolder(temp.home, id)))).toEqual([true, false, true, true]);

  const elsewhere = join(temp.home, 'elsewhere');

  mkdirSync(join(elsewhere, 'kept'), { recursive: true });
  writeFileSync(join(elsewhere, 'kept', 'install.json'), '{}');
  rmSync(join(temp.home, '.volant', 'plugins'), { recursive: true });
  symlinkSync(elsewhere, join(temp.home, '.volant', 'plugins'), 'junction');
  pruneInstalls(temp.home, {});
  expect(existsSync(join(elsewhere, 'kept', 'install.json'))).toBe(true);
});
