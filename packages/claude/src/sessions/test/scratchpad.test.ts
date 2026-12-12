import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeTempName, scratchpadRoots } from '../scratchpad.js';

let temp: string;
let claude: string;

beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'claude-scratchpad-')));
  claude = join(temp, claudeTempName());
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

/** Makes `<Claude's temporary folder>/<project>/<id>/scratchpad` and returns its path. */
function scratchpad(project: string, id: string): string {
  const path = join(claude, project, id, 'scratchpad');

  mkdirSync(path, { recursive: true });
  return path;
}

describe("a Claude session's scratchpads", () => {
  it("names Claude Code's temporary folder per platform, as each keeps it", () => {
    expect(claudeTempName('win32', undefined)).toBe('claude');
    expect(claudeTempName('win32', 1000)).toBe('claude');
    expect(claudeTempName('linux', 1000)).toBe('claude-1000');
    expect(claudeTempName('darwin', 501)).toBe('claude-501');
  });

  it("are those of its current and retired native IDs in every project, and no other session's", async () => {
    const current = scratchpad('proj-a', 'native-1');
    const retired = scratchpad('proj-b', 'native-0');

    scratchpad('proj-a', 'native-9');
    mkdirSync(join(claude, 'proj-b', 'native-1'), { recursive: true });

    expect((await scratchpadRoots({ nativeSessionId: 'native-1', retiredIds: ['native-0'] }, temp)).sort()).toEqual([current, retired].sort());
  });

  it('skip IDs that would name another folder, and a session with no native ID', async () => {
    scratchpad('proj-a', 'native-1');
    mkdirSync(join(claude, 'scratchpad'), { recursive: true });

    expect(await scratchpadRoots({ nativeSessionId: null, retiredIds: ['', '.', '..', '../proj-a/native-1', 'proj-a\\native-1'] }, temp)).toEqual([]);
  });

  it('skip a scratchpad that is a link out of the layout', async () => {
    const outside = join(temp, 'outside');

    mkdirSync(outside);
    mkdirSync(join(claude, 'proj-a', 'native-1'), { recursive: true });
    symlinkSync(outside, join(claude, 'proj-a', 'native-1', 'scratchpad'), 'junction');

    expect(await scratchpadRoots({ nativeSessionId: 'native-1', retiredIds: [] }, temp)).toEqual([]);
  });

  it("are none while Claude's temporary folder does not exist", async () => {
    expect(await scratchpadRoots({ nativeSessionId: 'native-1', retiredIds: [] }, temp)).toEqual([]);
  });
});
