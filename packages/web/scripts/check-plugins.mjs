// The plugin page module check: the built server in an isolated home runs Week log, the fixture plugin, and headless Chromium opens the built
// page on its app. It checks that the page imports the module by its hash as JavaScript, that its app draws with the page's Preact and its call
// reaches the plugin's route, and that a browser not signed in gets no module. Needs `npm run build` first.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { isolatedHarnesses } from '../../../tools/isolated-harnesses.mjs';
import { extensionChromium } from './extension-chromium.mjs';

const repo = resolve(import.meta.dirname, '../../..');
const bundle = join(repo, 'apps/server/dist/install/server.js');
const fixture = join(repo, 'packages/server/src/plugins/test/fixtures/week-log');

/** A loopback port no one listens on now. */
const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer().once('error', fail);

    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();

      probe.close(() => done(port));
    });
  });

const root = mkdtempSync(join(tmpdir(), 'volant-plugins-'));
const home = join(root, 'home');
const config = join(root, 'config');
const port = await freePort();
const env = { ...process.env, ...isolatedHarnesses(home) };
const cli = (...args) => spawnSync(process.execPath, [bundle, ...args, `--home=${home}`], { env, encoding: 'utf8' });

mkdirSync(config, { recursive: true });
cpSync(fixture, join(home, 'plugins', 'week-log'), { recursive: true });
// The harnesses are off, so the server starts no agent program. Antigravity's path names no program, so detection never finds the operator's on
// the inherited PATH, and the server never writes to ~/.gemini.
writeFileSync(join(config, 'settings.json'), JSON.stringify({ plugins: { 'week-log': { path: '~/plugins/week-log', days: 3 } }, harnesses: { claude: { enabled: false }, codex: { enabled: false }, antigravity: { enabled: false, path: join(root, 'no-agy', 'agy') } } }));

const server = spawn(process.execPath, [bundle, `--home=${home}`, `--config=${config}`, `--page-port=${port}`, '--extension-port=0'], { env, stdio: 'ignore' });
let browser = null;

try {
  let link = '';

  for (const deadline = Date.now() + 30_000; link === ''; await delay(200)) {
    assert.ok(Date.now() < deadline, 'The server gave no sign-in link in 30 s.');
    link = /https?:\/\/\S+/.exec(cli('web').stdout ?? '')?.[0] ?? '';
  }

  browser = await chromium.launch({ executablePath: extensionChromium(), headless: true });
  const page = await browser.newPage();
  const module = page.waitForResponse((response) => /\/page\/plugin\/week-log\.mjs\?h=[0-9a-f]{16}$/.test(response.url()));

  await page.goto(link);
  await page.evaluate(() => (location.hash = '#app=week-log'));
  await page.locator('[data-action="icon-strip-app"][data-app="week-log"][aria-pressed="true"]').waitFor({ timeout: 15_000 });

  const served = await module;

  assert.equal(served.status(), 200);
  assert.match(served.headers()['content-type'] ?? '', /^text\/javascript/);

  // The app drew with the page's Preact, and its call reached the plugin's route, which read its days setting.
  await page.locator('.week-log #lede').filter({ hasText: 'Nothing done in the last 3 days.' }).waitFor({ timeout: 15_000 });
  console.log('The page imported the module by its hash, and its app drew what the plugin route answered.');

  // Reload draws the app anew, which calls the route again.
  await page.locator('[data-action="plugin-app-more"]').click();
  await page.locator('[data-action="plugin-app-reload"]').click();
  await page.locator('.week-log #lede').filter({ hasText: 'Nothing done in the last 3 days.' }).waitFor({ timeout: 15_000 });
  console.log('Reload drew the app anew.');

  const stranger = await browser.newContext();
  const refused = await stranger.request.get(served.url(), { maxRedirects: 0 });

  assert.notEqual(refused.status(), 200);
  assert.doesNotMatch(await refused.text(), /globalThis\.volant/);
  await stranger.close();
  console.log(`A browser not signed in got ${refused.status()} for the module.`);
} finally {
  await browser?.close();
  cli('--stop');
  server.kill();
  await delay(500);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
