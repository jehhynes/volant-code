// The plugin frame check: the built server in an isolated home runs Week log, the fixture plugin, and headless Chromium opens the built page
// on its app. It checks the frame's sandbox and CSP, the port the page transfers with `init`, `init` once per frame element, and the call
// relay to the plugin's route. Needs `npm run build` first.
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
  const frameDocument = page.waitForResponse((response) => response.url().endsWith('/week-log/app.html'));

  await page.goto(link);
  await page.evaluate(() => (location.hash = '#app=week-log'));
  await page.locator('[data-action="icon-strip-app"][data-app="week-log"][aria-pressed="true"]').waitFor({ timeout: 15_000 });

  const csp = (await frameDocument).headers()['content-security-policy'] ?? '';

  assert.match(csp, /^sandbox allow-scripts; default-src 'none';/);
  assert.match(csp, /; connect-src 'none'$/);
  assert.equal(await page.locator('iframe.plugin-frame').getAttribute('sandbox'), 'allow-scripts');

  const app = page.frameLocator('iframe.plugin-frame');
  const lede = app.locator('#lede');

  // init came with the port, its ready went back, and the frame's call reached the plugin's route, which read its days setting.
  await lede.filter({ hasText: 'Nothing done in the last 3 days.' }).waitFor({ timeout: 15_000 });
  console.log('The frame took init with its port, and its call reached the plugin route.');

  const frame = page.frames().find((one) => one.url().endsWith('/week-log/app.html'));
  const inside = await frame.evaluate(async () => ({
    origin: self.origin,
    parent: (() => {
      try {
        return typeof parent.document;
      } catch {
        return 'refused';
      }
    })(),
    fetched: await fetch(location.href).then(() => 'fetched', () => 'refused'),
    undeclared: await volant.call('nope', {}).then(() => 'answered', (error) => error.message),
  }));

  assert.deepEqual(inside, { origin: 'null', parent: 'refused', fetched: 'refused', undeclared: 'The plugin week-log has no route nope.' });
  console.log('The frame has an opaque origin, cannot read the page or fetch, and a route its manifest does not declare is refused.');

  // A frame that navigates itself loses its port; Reload builds a new element, which gets its own init.
  await frame.evaluate(() => location.reload());
  await page.locator('.plugin-navigated').getByText('The plugin page navigated away.').waitFor({ timeout: 15_000 });
  await page.locator('[data-action="plugin-reload"]').click();
  await page.frameLocator('iframe.plugin-frame').locator('#lede').filter({ hasText: 'Nothing done in the last 3 days.' }).waitFor({ timeout: 15_000 });
  console.log('A frame that navigated lost its port, and Reload gave a new frame its own init.');
} finally {
  await browser?.close();
  cli('--stop');
  server.kill();
  await delay(500);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
