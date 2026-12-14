// A headless Chromium for layout tests: jsdom lays nothing out, so a real browser measures boxes.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { chromium } from 'playwright-core';
import type { Browser } from 'playwright-core';

/**
 * The limit of the hooks that launch and close a test file's browser. Closing it waits for Chromium to exit, which took 20 to 65 s on a Windows
 * machine whose cores other checks kept busy (launching and the pages stayed under a second); Vitest's 10 s hook limit failed the file there.
 */
export const BROWSER_HOOK_MS = 120_000;

/** Playwright's own Chromium, or another revision it downloaded, or the Chrome or Edge installed, as GitHub's runners have. `check` names the test in the error. */
export async function launchChromium(check: string): Promise<Browser> {
  const pinned = chromium.executablePath();
  let revision = dirname(pinned);

  while (!/[/\\]chromium-\d+$/.test(revision) && dirname(revision) !== revision) revision = dirname(revision);

  const cached =
    dirname(revision) !== revision && existsSync(dirname(revision))
      ? readdirSync(dirname(revision))
          .filter((name) => /^chromium-\d+$/.test(name))
          .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
          .map((name) => join(dirname(revision), name, relative(revision, pinned)))
      : [];
  const file = [process.env['VOLANT_CHROME'], pinned, ...cached].find((one) => one !== undefined && existsSync(one));
  const tried: string[] = [];

  for (const options of [...(file === undefined ? [] : [{ executablePath: file }]), { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch({ ...options, headless: true });
    } catch (error) {
      tried.push(`${JSON.stringify(options)}: ${(error as Error).message.split('\n')[0]}`);
    }
  }

  throw new Error(`The ${check} needs Chromium, Chrome or Edge. Set VOLANT_CHROME or run npx playwright-core install chromium.\n${tried.join('\n')}`);
}
