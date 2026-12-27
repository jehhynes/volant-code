import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const { buildCarried } = createRequire(import.meta.url)('../../carried.cjs') as { buildCarried(outdir: string, options: { version: string; source?: { checkout: string; commit: string | null }; released?: number }): Promise<void> };

it("carries a source build's checkout and commit in server.js, and the release's time in the npm package's", async () => {
  const out = mkdtempSync(join(tmpdir(), 'volant-carried-'));
  const carried = async (options: Parameters<typeof buildCarried>[1]): Promise<string | undefined> => {
    await buildCarried(out, options);
    return /\{ checkout: "[^"]*", commit: [^ ]* \}/.exec(readFileSync(join(out, 'server.js'), 'utf8'))?.[0];
  };
  const checkout = '/home/alex/volant-code';
  const commit = 'a'.repeat(40);

  try {
    expect(await carried({ version: '0.0.0', source: { checkout, commit } })).toBe(`{ checkout: "${checkout}", commit: "${commit}" }`);
    // tools/pack.mjs names no source.
    expect(await carried({ version: '1.2.3', released: 1766238300123 })).toBeUndefined();
    expect(readFileSync(join(out, 'server.js'), 'utf8')).toMatch(/1766238300123/);
  } finally {
    rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 60_000);
