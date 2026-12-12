import { describe, expect, it } from 'vitest';
import { folderEventMeansRemoved, watchStartsLate } from '../watchRules.js';

describe('watch rules', () => {
  it("takes macOS's watch to start late and its events naming the folder for changes of the folder's own entry", () => {
    expect(['darwin', 'linux', 'win32'].map((platform) => watchStartsLate(platform as NodeJS.Platform))).toEqual([true, false, false]);
    expect(['darwin', 'linux', 'win32'].map((platform) => folderEventMeansRemoved(platform as NodeJS.Platform))).toEqual([false, true, true]);
  });
});
