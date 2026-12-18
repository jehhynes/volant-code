// The plugin page module check: the built server in an isolated home runs Week log, the fixture plugin, and headless Chromium opens the built
// page on its app. It checks that the page imports the module by its hash as JavaScript, that its app draws with the page's Preact and its call
// reaches the plugin's route, and that a browser not signed in gets no module. Needs `npm run build` first.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { withPreview } from '../../../tools/preview.mjs';
import { extensionChromium } from './extension-chromium.mjs';

await withPreview(async (link) => {
  const browser = await chromium.launch({ executablePath: extensionChromium(), headless: true });

  try {
    const page = await browser.newPage();
    const module = page.waitForResponse((response) => /\/page\/plugin\/week-log\.mjs\?h=[0-9a-f]{16}$/.test(response.url()));

    await page.goto(link);
    await page.getByRole('button', { name: 'Sample tickets' }).click();
    await page.getByText('Keep the selected project when the page reloads', { exact: true }).first().waitFor({ timeout: 15_000 });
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
    await browser.close();
  }
});
