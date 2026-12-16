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

/** The revision folders Playwright downloaded whose name matches `name`, newest first, each with its path. */
function downloaded(root: string, name: RegExp): string[] {
  return existsSync(root)
    ? readdirSync(root, { withFileTypes: true })
        .filter((one) => one.isDirectory() && name.test(one.name))
        .map((one) => one.name)
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
        .map((one) => join(root, one))
    : [];
}

/**
 * Playwright's headless shell, else its full Chromium (its pinned revision or another it downloaded), else the Chrome or Edge installed, as
 * GitHub's runners have. The shell comes first: the full browser runs more processes and writes about four times as many profile files, and closed
 * about three times slower (120 against 40 ms idle; the eight browser files took 14 against 10.5 s). `check` names the test in the error.
 */
export async function launchChromium(check: string): Promise<Browser> {
  const pinned = chromium.executablePath();
  let revision = dirname(pinned);

  while (!/[/\\]chromium-\d+$/.test(revision) && dirname(revision) !== revision) revision = dirname(revision);

  const root = dirname(revision) === revision ? null : dirname(revision);
  // A shell's folder holds one build folder with the executable, on every platform.
  const shells =
    root === null
      ? []
      : downloaded(root, /^chromium_headless_shell-\d+$/).flatMap((shell) =>
          readdirSync(shell, { withFileTypes: true })
            .filter((build) => build.isDirectory())
            .map((build) => join(shell, build.name, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell')),
        );
  const full = root === null ? [] : downloaded(root, /^chromium-\d+$/).map((one) => join(one, relative(revision, pinned)));
  const files = new Set([process.env['VOLANT_CHROME'], ...shells, pinned, ...full].filter((one): one is string => one !== undefined && existsSync(one)));
  const tried: string[] = [];

  for (const options of [...[...files].map((executablePath) => ({ executablePath })), { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch({ ...options, headless: true });
    } catch (error) {
      tried.push(`${JSON.stringify(options)}: ${(error as Error).message.split('\n')[0]}`);
    }
  }

  throw new Error(`The ${check} needs Chromium, Chrome or Edge. Set VOLANT_CHROME or run npx playwright-core install chromium.\n${tried.join('\n')}`);
}
