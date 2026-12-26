import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const { copyIncluded, copySkills } = createRequire(import.meta.url)('../../carried.cjs') as { copyIncluded(outdir: string, version: string, root: string): string; copySkills(target: string): void };
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A checkout with `plugins/<id>` workspaces, each built to `dist` with its manifest. */
function checkout(plugins: Record<string, Record<string, unknown> | null>): { root: string; out: string } {
  const root = mkdtempSync(join(tmpdir(), 'volant-carried-'));

  folders.push(root);
  for (const [id, manifest] of Object.entries(plugins)) {
    mkdirSync(join(root, 'plugins', id, 'dist'), { recursive: true });
    writeFileSync(join(root, 'plugins', id, 'package.json'), '{}');
    if (manifest !== null) writeFileSync(join(root, 'plugins', id, 'dist', 'volant-plugin.json'), JSON.stringify(manifest));
  }

  return { root, out: join(root, 'out') };
}

it("carries each included plugin's build with Volant Code's version, names the build by its files, and an empty list with none", () => {
  const empty = checkout({});
  const none = copyIncluded(empty.out, '1.2.3', empty.root);

  expect(JSON.parse(readFileSync(join(empty.out, 'included', 'manifest.json'), 'utf8'))).toEqual({ build: none, files: [] });

  const one = checkout({ meter: { id: 'meter', name: 'Meter', version: '0.0.0' } });
  const build = copyIncluded(one.out, '1.2.3', one.root);

  expect(build).toMatch(/^[0-9a-f]{16}$/);
  expect(build).not.toBe(none);
  expect(JSON.parse(readFileSync(join(one.out, 'included', 'meter', 'volant-plugin.json'), 'utf8'))).toEqual({ id: 'meter', name: 'Meter', version: '1.2.3' });
  expect(JSON.parse(readFileSync(join(one.out, 'included', 'manifest.json'), 'utf8')).files).toEqual(['meter/volant-plugin.json']);

  // A change to the plugin alone is a new build, which the server bundle names, so the install restarts the server onto it.
  writeFileSync(join(one.root, 'plugins', 'meter', 'dist', 'page.mjs'), 'export default 1;');
  expect(copyIncluded(one.out, '1.2.3', one.root)).not.toBe(build);
});

it('fails the build for a plugin with no built manifest, or one of another ID', () => {
  const unbuilt = checkout({ meter: null });

  expect(() => copyIncluded(unbuilt.out, '1.2.3', unbuilt.root)).toThrow(/^plugins\/meter has no built volant-plugin\.json in dist/);

  const misnamed = checkout({ meter: { id: 'gauge', name: 'Gauge', version: '0.0.0' } });

  expect(() => copyIncluded(misnamed.out, '1.2.3', misnamed.root)).toThrow('plugins/meter/dist/volant-plugin.json has the id gauge; name its folder plugins/gauge.');
});

it('carries the skills, whose change alone is a new build', () => {
  const { root, out } = checkout({});
  const write = (file: string, text: string): void => {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  };

  write('skills/setup/SKILL.md', 'one');
  write('docs/guide/plugins.md', 'guide');
  write('packages/domain/src/contract/source.ts', 'contract');

  const build = copyIncluded(out, '1.2.3', root);

  expect(JSON.parse(readFileSync(join(out, 'included', 'manifest.json'), 'utf8'))).toEqual({ build, files: ['skills/plugin/reference/plugins.md', 'skills/plugin/reference/source.ts', 'skills/setup/SKILL.md'] });
  write('skills/setup/SKILL.md', 'two');
  expect(copyIncluded(out, '1.2.3', root)).not.toBe(build);
});

it("ships every file this checkout's skills link", () => {
  const { out } = checkout({});

  copySkills(out);

  const files = readdirSync(out, { recursive: true, encoding: 'utf8' }).filter((file) => /^(setup|plugin)[\\/][\w-]+\.md$/.test(file));
  const missing = files.flatMap((file) => [...readFileSync(join(out, file), 'utf8').matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map((match) => join(out, file, '..', match[1]!)).filter((link) => !existsSync(link)));

  expect(files.length).toBeGreaterThanOrEqual(3);
  expect(missing).toEqual([]);
});
