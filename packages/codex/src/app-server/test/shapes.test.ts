import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CODEX_IGNORED, CODEX_READ } from '../shapes.js';

describe('the app-server shape audit', () => {
  it("reads or ignores every notification and server request method of Codex's schema, and no method is both", () => {
    const methods = readFileSync(new URL('../../test/fixtures/app-server-methods.txt', import.meta.url), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));

    expect(methods.length).toBeGreaterThan(90);
    expect(methods.filter((method) => !CODEX_READ.has(method) && !Object.hasOwn(CODEX_IGNORED, method))).toEqual([]);
    expect([...CODEX_READ].filter((method) => Object.hasOwn(CODEX_IGNORED, method))).toEqual([]);
  });
});
