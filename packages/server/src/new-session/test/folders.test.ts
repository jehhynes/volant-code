import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowedFolder, canonicalFolder } from '../folders.js';
import { useTempDir, dir } from '../../conversation/test/conversationFixtures.js';

useTempDir();

describe('canonicalFolder', () => {
  it('gives every spelling of a folder, by a link or in another case, its one real path, and none to a path that is no folder or is named like a workspace file', () => {
    const support = join(dir, 'Support');
    const link = join(dir, 'support-link');

    mkdirSync(support);
    symlinkSync(support, link, 'junction');

    const real = canonicalFolder(support)!;

    for (const spelling of [link, `${support}${sep}`, ...(process.platform === 'win32' ? [support.toUpperCase(), support.toLowerCase()] : [])]) {
      expect(canonicalFolder(spelling)).toBe(real);
    }

    writeFileSync(join(dir, 'a.txt'), '');
    mkdirSync(join(dir, 'odd.code-workspace'));
    expect(canonicalFolder(join(dir, 'missing'))).toBeNull();
    expect(canonicalFolder(join(dir, 'a.txt'))).toBeNull();
    expect(canonicalFolder(join(dir, 'odd.code-workspace'))).toBeNull();
  });
});

describe('allowedFolder', () => {
  it("gives a paired device its roots' folders and those under them, by real path, and refuses a sibling, a parent and a link out", () => {
    const repo = join(dir, 'Repo');
    const outside = join(dir, 'Repo2');

    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, join(repo, 'out'), 'junction');

    expect(allowedFolder(join(repo, 'src'), [repo])).toEqual({ folder: canonicalFolder(join(repo, 'src')) });
    expect(allowedFolder(repo, [`${repo}${sep}`])).toEqual({ folder: canonicalFolder(repo) });

    for (const refused of [outside, dir, join(repo, 'out')]) {
      expect(allowedFolder(refused, [repo])).toHaveProperty('error');
    }
  });

  // A case-sensitive volume, as Linux's and some macOS ones are, holds folders whose names differ only in case, and a backslash is a name character.
  it.skipIf(process.platform === 'win32')('refuses a folder whose real path differs from a root only in case or by a backslash read as a separator', () => {
    const repo = join(dir, 'Repo');
    const lower = join(dir, 'repo');
    const slashed = join(dir, 'a\\b');

    mkdirSync(repo);
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    mkdirSync(slashed);

    // A volume that ignores case, as macOS's usually does, already holds `repo` as `Repo`: one folder, which is allowed; else they are two.
    const distinct = (() => {
      try {
        mkdirSync(lower);
        return true;
      } catch (error) {
        expect((error as NodeJS.ErrnoException).code).toBe('EEXIST');
        return false;
      }
    })();

    expect(allowedFolder(lower, [repo])).toEqual(distinct ? { error: expect.any(String) } : { folder: canonicalFolder(repo) });
    expect(allowedFolder(join(dir, 'a', 'b'), [slashed])).toHaveProperty('error');
    expect(allowedFolder(slashed, [slashed])).toEqual({ folder: canonicalFolder(slashed) });
  });
});
