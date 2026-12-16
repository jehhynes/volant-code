import { describe, expect, it } from 'vitest';
import { ArchiveError, readArchive } from '../lib/archive.mjs';
import { CASES } from './archive/cases.mjs';
import { zip } from './archive/zip.mjs';

describe('the archive contract', () => {
  for (const one of CASES) {
    it(one.rule === undefined ? `accepts ${one.name}` : `refuses ${one.name}, naming the rule and the entry`, () => {
      let thrown: unknown = null;

      try {
        readArchive(zip(one.entries), one.limits);
      } catch (error) {
        thrown = error;
      }

      if (one.rule === undefined) expect(thrown).toBeNull();
      else expect({ error: thrown instanceof ArchiveError, rule: (thrown as ArchiveError).rule, entry: (thrown as ArchiveError).entry }).toEqual({ error: true, rule: one.rule, entry: one.entry });
    });
  }
});
