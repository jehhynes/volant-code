import { describe, expect, it } from 'vitest';
import { HOST_PLATFORM, platformReads, RULE_TABLES, WIRING } from '../platform-reads.mjs';

describe('platformReads', () => {
  it('refuses every platform read in business code, in any spelling', () => {
    const text = [
      "if (process.platform === 'win32') {}",
      "const a = process?.platform;",
      "const b = process['platform'];",
      "const c = (globalThis as { process?: { platform?: string } }).process?.platform;",
      "const d = (process as NodeJS.Process).platform;",
      "// process.platform in a comment, and 'process.platform' in a string, are not reads",
      "const e = os.platform;",
      "const { platform } = process;",
      "import { platform as os } from 'node:os';",
      "import * as system from 'node:os';",
      "const f = system.platform();",
      "import proc from 'node:process';",
      "const g = proc.platform;",
    ].join('\n');

    expect(platformReads('packages/server/src/changes/changes.ts', text)).toEqual([1, 2, 3, 4, 5, 8, 9, 11, 13]);
  });

  it('lets a rule table default a parameter to it, and nothing else', () => {
    const table = RULE_TABLES[0]!;
    const text = ["export function rule(path: string, platform: NodeJS.Platform = process.platform): string { return path; }", "const now = process.platform;"].join('\n');

    expect(platformReads(table, text)).toEqual([2]);
    expect(platformReads('packages/server/src/other.ts', text)).toEqual([1, 2]);
  });

  it('lets the startup wiring read it anywhere, and the domain read the host platform in hostPlatform alone', () => {
    expect(platformReads(WIRING[0]!, "if (process.platform === 'win32') {}")).toEqual([]);

    const host = ['export function hostPlatform() { return globalThis.process?.platform; }', 'const other = globalThis.process?.platform;'].join('\n');

    expect(platformReads(HOST_PLATFORM.path, host)).toEqual([2]);
  });
});
