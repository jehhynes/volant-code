import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveError, extractArchive, readArchive } from '../archive.mjs';
import { CASES } from './archive/cases.mjs';
import { zip } from './archive/zip.mjs';

describe('the archive contract', () => {
  for (const one of CASES.filter((each) => each.rule === undefined)) {
    it(`accepts ${one.name}`, () => {
      const read = readArchive(zip(one.entries), one.limits);

      expect(read.entries.map((entry) => entry.path).sort()).toEqual(one.entries.map((entry) => String(entry.name).replace(/\/$/, '')).sort());
    });
  }

  for (const one of CASES.filter((each) => each.rule !== undefined)) {
    it(`refuses ${one.name}, naming the rule and the entry`, () => {
      let thrown: unknown = null;

      try {
        readArchive(zip(one.entries), one.limits);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(ArchiveError);
      expect({ rule: (thrown as ArchiveError).rule, entry: (thrown as ArchiveError).entry }).toEqual({ rule: one.rule, entry: one.entry });
      if (one.entry !== null && one.entry !== undefined) expect((thrown as Error).message).toContain(one.entry);
    });
  }

  it('names both paths of a case collision as the same on Windows and macOS', () => {
    const one = CASES.find((each) => each.name === 'paths that differ in case')!;

    expect(() => readArchive(zip(one.entries))).toThrow('dist/index.mjs and dist/Index.mjs are the same path on Windows and macOS.');
  });

  it('is the scanner\'s module, and its cases the scanner\'s, byte for byte', () => {
    // The plugin scan workflow (tools/plugin-scan) owns the contract; the server vendors it.
    const scanner = join(import.meta.dirname, '..', '..', '..', '..', '..', 'tools', 'plugin-scan');
    const same = (ours: string, theirs: string): void => expect(readFileSync(join(import.meta.dirname, ours), 'utf8')).toBe(readFileSync(join(scanner, theirs), 'utf8'));

    same('../archive.mjs', 'lib/archive.mjs');
    same('archive/cases.mjs', 'test/archive/cases.mjs');
    same('archive/zip.mjs', 'test/archive/zip.mjs');
  });

  it('refuses a file that is not a zip, and data after the archive', () => {
    expect(() => readArchive(Buffer.from('not a zip'))).toThrow(expect.objectContaining({ rule: 'format' }));
    expect(() => readArchive(Buffer.concat([zip(CASES[0]!.entries), Buffer.from('trailing')]))).toThrow(expect.objectContaining({ rule: 'format' }));
  });
});

describe('extractArchive', () => {
  const temp: string[] = [];
  const scratch = (): string => {
    const folder = mkdtempSync(join(tmpdir(), 'archive-'));

    temp.push(folder);
    return folder;
  };

  afterEach(() => {
    for (const folder of temp.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  it('writes every file and folder into a new folder, and answers the manifest and the files', () => {
    const root = scratch();
    const file = join(root, 'plugin.zip');
    const accepted = CASES[1]!;

    writeFileSync(file, zip(accepted.entries));
    const result = extractArchive(file, join(root, 'out'));

    expect(result.manifest['id']).toBe('week-log');
    expect(result.files.map((one) => one.path).sort()).toEqual(['dist/index.mjs', 'dist/page.mjs', 'ui/café.css', 'volant-plugin.json']);
    expect(readFileSync(join(root, 'out', 'ui', 'café.css'), 'utf8')).toBe('body {}');
    expect(existsSync(join(root, 'out', 'ui', 'fonts'))).toBe(true);
  });

  it('refuses a folder that exists, leaving it as it was', () => {
    const root = scratch();
    const file = join(root, 'plugin.zip');

    writeFileSync(file, zip(CASES[0]!.entries));
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'out', 'keep.txt'), 'mine');

    expect(() => extractArchive(file, join(root, 'out'))).toThrow(/EEXIST/);
    expect(readFileSync(join(root, 'out', 'keep.txt'), 'utf8')).toBe('mine');
  });

  it('makes no folder for a refused archive', () => {
    const root = scratch();
    const file = join(root, 'plugin.zip');

    writeFileSync(file, zip(CASES.find((each) => each.rule === 'path-component')!.entries));

    expect(() => extractArchive(file, join(root, 'out'))).toThrow(ArchiveError);
    expect(existsSync(join(root, 'out'))).toBe(false);
  });

  it('refuses a zip over the size limit before reading it', () => {
    const root = scratch();
    const file = join(root, 'plugin.zip');

    writeFileSync(file, zip(CASES[0]!.entries));

    expect(() => extractArchive(file, join(root, 'out'), { zipBytes: 10 })).toThrow(expect.objectContaining({ rule: 'size' }));
  });

  it('deletes the folder when a write fails', () => {
    const root = scratch();
    const file = join(root, 'plugin.zip');

    // A path the contract accepts but the file system cannot hold, as with a name too long for it.
    writeFileSync(file, zip([...CASES[0]!.entries, { name: `${'a'.repeat(300)}.js`, data: 'x' }]));

    expect(() => extractArchive(file, join(root, 'out'))).toThrow();
    expect(existsSync(join(root, 'out'))).toBe(false);
  });
});
