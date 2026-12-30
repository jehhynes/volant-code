import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { BROWSER_EXTENSION_ID, EXTENSION_PORT } from '@volant/shared/folders/serverRecord';
import { extensionChromium } from './extension-chromium.mjs';
import { waitForExtension, withExtensionBrowser } from './extension-browser.mjs';
import { checkStart, respondApp } from './check-extension-start.mjs';

const dist = resolve(import.meta.dirname, '../../../extensions/chrome/dist');
const origin = 'http://127.0.0.1:32101';
const website = 'http://localhost:32102/article';
// A host with no header rule, as a sign-in redirect's: it refuses framing.
const refusing = 'http://login.contoso.example/authorize?client_id=4f1c';
// A host with no link of its own, as one the operator types: it refuses framing too, and one of its pages redirects to `refusing`.
const typed = 'http://wiki.contoso.example/launch';
const second = 'http://docs.contoso.example/start';
const slow = 'http://localhost:32102/slow';
const bridge = 'http://127.0.0.1:' + EXTENSION_PORT;
let enabled = false;
/** Whether the built page answers at `origin`, in place of the plain one. */
let built = false;
/** Requests of `slow` held until the check releases them. */
let held = [];
let verifiedOrigins = [origin];

function respond(request, response) {
  const url = request.url;
  response.setHeader('Cache-Control', 'no-store');
  if (url === bridge + '/iframe' || url === origin + '/v1/browser/iframe') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(url.startsWith(bridge) ? { enabled: true, origins: verifiedOrigins } : { enabled }));
  } else if (built && respondApp(origin, request, response)) {
    // Answered.
  } else if (url === origin + '/page/') {
    response.setHeader('Content-Type', 'text/html');
    response.end('<title>Test page</title><p>Volant Code child</p>');
  } else if (url === refusing) {
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('X-Frame-Options', 'DENY');
    response.end('<p>Sign in</p>');
  } else if (url === 'http://wiki.contoso.example/redirect') {
    response.writeHead(302, { Location: refusing }).end();
  } else if (url === website + '/nest') {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<iframe src="${refusing}"></iframe>`);
  } else if (url === website + '/stuck') {
    response.setHeader('Content-Type', 'text/html');
    response.end('<p>Shown</p><script src="/slow?script"></script>');
  } else if (url.startsWith(slow)) {
    held.push(response);
  } else if ([website + '/b', website + '/c', typed, second, second + '/2'].includes(url)) {
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('X-Frame-Options', 'DENY');
    response.end('<div style="height: 3000px">Page</div><p id="end">End</p><div style="height: 2000px"></div>');
  } else if (url === website) {
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('X-Frame-Options', 'DENY');
    response.end('<label>Draft <input></label>');
  } else {
    response.writeHead(404).end();
  }
}

function message(frame, payload) {
  return frame.evaluate(([id, data]) => chrome.runtime.sendMessage(id, data), [BROWSER_EXTENSION_ID, payload]);
}

async function check(context) {
  context.setDefaultTimeout(8_000);
  const page = await context.newPage();
  await page.goto(origin + '/page/');
  assert.match((await message(page, { type: 'iframe-check' })).error, /is off, or .*signed out/);
  enabled = true;
  assert.deepEqual(await message(page, { type: 'iframe-check' }), { ok: true });
  console.log('Messaging answers the page through the packaged worker.');

  const [host, answer] = await Promise.all([context.waitForEvent('page'), message(page, { type: 'iframe-launch', workItemId: null, url: null })]);
  assert.deepEqual(answer, { ok: true });
  const app = host.frameLocator('#app');
  await app.getByText('Volant Code child').waitFor();
  const child = host.frame({ url: origin + '/page/' });
  await child.evaluate(() => {
    window.locations = [];
    window.addEventListener('message', (event) => { if (event.data?.type === 'volant-iframe-location') window.locations.push(event.data); });
  });
  const located = (at, refused) => waitForExtension(`The location ${at}${refused ? ', refused' : ''}`, async () =>
    (await child.evaluate(() => window.locations)).some((one) => one.url === website && one.at === at && one.refused === refused));
  assert.deepEqual(await message(child, { type: 'iframe-enable', urls: [website] }), { ok: true });
  const report = (seq, visible) => child.evaluate((data) => parent.postMessage(data, '*'), {
    type: 'volant-iframe', item: 1, tabs: [website], epoch: 'check', seq,
    ...(visible ? { url: website, left: 0, top: 0, width: 250, height: 100, holes: [], dim: 0, modal: false } : {}),
  });
  await report(1, true);
  const draft = host.frameLocator('.browser').getByLabel('Draft');
  await draft.fill('unsaved text');
  verifiedOrigins = [];
  await host.evaluate(() => window.dispatchEvent(new Event('online')));
  await host.getByText(/Sign in to Volant Code and turn on "Embedded browser tabs"/).waitFor();
  assert.equal(await host.locator('#app').isVisible(), false);
  const frame = host.locator('.browser');
  assert.equal(await frame.isVisible(), false, 'Revoking host authority must hide the open website');

  // Wait for the host to receive the new report before checking the effect of its message listener.
  await host.evaluate(() => {
    window.reportDelivered = new Promise((done) => {
      function received(event) {
        if (event.source !== document.querySelector('#app').contentWindow || event.data?.seq !== 2) return;
        window.removeEventListener('message', received);
        done();
      }
      window.addEventListener('message', received);
    });
  });
  await report(2, true);
  await host.evaluate(() => window.reportDelivered);
  assert.equal(await frame.isVisible(), false, 'A report after revocation must leave the website hidden');
  verifiedOrigins = [origin];
  enabled = false;
  await host.evaluate(() => window.dispatchEvent(new Event('online')));
  await host.getByText(/"Embedded browser tabs" is off/).waitFor();
  assert.equal(await host.locator('#app').isVisible(), false);
  enabled = true;
  await host.evaluate(() => window.dispatchEvent(new Event('online')));
  await app.getByText('Volant Code child').waitFor();
  console.log('The host hides the child on refusal and restores it after verification.');

  await report(3, true);
  await draft.waitFor();
  await report(4, false);
  await host.locator('.browser').waitFor({ state: 'hidden' });
  await report(5, true);
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'unsaved text');
  console.log('The hosted frame retains its document across tab switches.');

  // Another work item with the same link, by way of a report of none as while it opens, and back.
  const item = (seq, id, keep, visible = true) => child.evaluate((data) => parent.postMessage(data, '*'), {
    type: 'volant-iframe', item: id, tabs: id === null ? [] : [website], keep, epoch: 'check', seq,
    ...(visible ? { url: website, left: 0, top: 0, width: 250, height: 100, holes: [], dim: 0, modal: false } : {}),
  });
  const shownDraft = () => host.evaluate(() => [...document.querySelectorAll('.browser')].findIndex((one) => one.style.visibility === 'visible'));
  await item(6, null, [1], false);
  await item(7, 2, [1]);
  await waitForExtension('The second work item\'s frame', async () => await host.locator('.browser').count() === 2 && await shownDraft() === 1);
  await host.frameLocator('.browser >> nth=1').getByLabel('Draft').waitFor();
  assert.equal(await host.frameLocator('.browser >> nth=1').getByLabel('Draft').inputValue(), '');
  await item(8, 1, []);
  await waitForExtension('The first work item\'s frame alone', async () => await host.locator('.browser').count() === 1 && await shownDraft() === 0);
  assert.equal(await draft.inputValue(), 'unsaved text');
  console.log('A work item left keeps its document and its text until the page names it no more.');

  // A launch with no link brings the open host to the front without navigating it.
  assert.deepEqual(await message(page, { type: 'iframe-launch', workItemId: null, url: null }), { ok: true });
  assert.equal(context.pages().filter((one) => one.url().startsWith(host.url().split('?')[0])).length, 1);
  assert.equal(await draft.inputValue(), 'unsaved text');
  console.log('A launch with no link reuses the open host as it is.');

  // The host tells the page where the frame is now: its first load, a pushState, and a page of another host that refuses framing.
  await located(website, false);
  const site = host.frame({ url: website });
  await site.evaluate(() => history.pushState(null, '', '/article?page=2'));
  await located(website + '?page=2', false);
  await site.evaluate((url) => { location.href = url; }, refusing);
  await located(refusing, true);
  // Back to the link: the page asks the host to load the link in place of the refused page.
  await child.evaluate((data) => parent.postMessage(data, '*'), { type: 'volant-iframe-go', url: website, to: website });
  await waitForExtension('The link loaded again', async () => (await child.evaluate(() => window.locations)).at(-1)?.at === website);
  await draft.waitFor();
  console.log('The host reports the frame\'s location and refusal, and loads the link again for the page.');

  await checkControls(host, child);

  // An unleased rule marks the end of the live sweep, even when all the leased rules survive.
  const { active, marker } = await host.evaluate(async () => {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    const { iframeLeases } = await chrome.storage.session.get('iframeLeases');
    const leases = Object.values(iframeLeases);
    if (leases.length !== 1 || leases[0].until <= Date.now()) throw new Error('Expected one live lease');
    if (!rules.length) throw new Error('Missing active frame rules');
    if (!await chrome.alarms.get('iframe-cleanup')) throw new Error('Missing cleanup alarm');
    const marker = Math.max(...rules.map((rule) => rule.id)) + 1;
    await chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ ...rules[0], id: marker }] });
    await chrome.alarms.create('iframe-cleanup', { when: Date.now() });
    return { active: rules.map((rule) => rule.id).sort(), marker };
  });
  const rules = () => host.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  await waitForExtension('Sweep of the unleased rule', async () => !(await rules()).some((rule) => rule.id === marker));
  // The worker handles this check after the sweep has saved its leases.
  assert.deepEqual(await message(child, { type: 'iframe-check' }), { ok: true });
  assert.deepEqual((await rules()).map((rule) => rule.id).sort(), active, 'The live lease must keep its frame rules');

  await host.evaluate(async () => {
    const { iframeLeases } = await chrome.storage.session.get('iframeLeases');
    Object.values(iframeLeases)[0].until = Date.now() - 1;
    await chrome.storage.session.set({ iframeLeases });
    await chrome.alarms.create('iframe-cleanup', { when: Date.now() });
  });
  await waitForExtension('Removal of expired frame rules', async () =>
    (await rules()).length === 0);
  console.log('The cleanup alarm removes the expired frame rules.');

  await host.close();
  built = true;
  const [appHost] = await Promise.all([context.waitForEvent('page'), message(page, { type: 'iframe-launch', workItemId: null, url: null })]);
  await checkStart(appHost, website + '/b', website + '/c');
}

/** The address bar's controls: each command is sent as the page sends it, then the host's next answer and the frame's own state are read. */
async function checkControls(host, child) {
  let seq = 100;
  const post = (data) => child.evaluate((sent) => { window.locations = []; parent.postMessage(sent, '*'); }, data);
  const show = (url, tabs) => post({ type: 'volant-iframe', item: 1, tabs, epoch: 'check', seq: ++seq, url, left: 0, top: 0, width: 250, height: 100, holes: [], dim: 0, modal: false });
  const place = (extra) => post({ type: 'volant-iframe', item: 1, tabs: [website], epoch: 'check', seq: ++seq, url: website, left: 100, top: 50, width: 400, height: 300, holes: [], dim: 0, modal: false, ...extra });
  const step = (to, url = website) => post({ type: 'volant-iframe-step', url, step: to });
  const go = (to) => post({ type: 'volant-iframe-go', url: website, to });
  const settled = async (label, expected, url = website) => {
    let last;
    await waitForExtension(label + ' ' + JSON.stringify(expected), async () => {
      last = (await child.evaluate(() => window.locations)).filter((one) => one.url === url).at(-1);
      return last !== undefined && Object.entries({ loading: false, ...expected }).every(([key, value]) => last[key] === value);
    }).catch((error) => { throw new Error(error.message + '; last: ' + JSON.stringify(last)); });
  };
  const frame = (url) => host.frames().find((one) => one.url() === url);
  const follow = async (from, to) => {
    await child.evaluate(() => { window.locations = []; });
    await frame(from).evaluate((url) => { location.href = url; }, to);
  };
  const b = website + '/b';
  const c = website + '/c';

  await go(website + '#start');
  await settled('A fresh start', { at: website + '#start' });
  await follow(website + '#start', b);
  await settled('A link', { at: b, back: true, forward: false });
  await follow(b, c);
  await settled('A second link', { at: c, back: true, forward: false });
  // Another link tab navigates later, after which the browser's own history of the frame goes nowhere.
  assert.deepEqual(await message(child, { type: 'iframe-enable', urls: [website, second, typed] }), { ok: true });
  await show(second, [website, second]);
  await settled('The second tab', { at: second, back: false }, second);
  await follow(second, second + '/2');
  await settled('The second tab went on', { at: second + '/2', back: true }, second);
  await show(website, [website, second]);
  await step('back');
  await settled('Back', { at: b, back: true, forward: true });
  assert.ok(frame(b) && frame(second + '/2'), 'Back must move its own tab alone');
  await step('forward');
  await settled('Forward', { at: c, forward: false });
  await show(second, [website]);
  await show(website, [website]);

  // The page's own Back, which works while no other tab went on.
  await follow(c, c + '#end');
  await settled('A fragment', { at: c + '#end', back: true, forward: false });
  await child.evaluate(() => { window.locations = []; });
  await frame(c + '#end').evaluate(() => history.back());
  await settled("The page's own Back", { at: c, back: true, forward: true });
  await step('forward');
  await settled("Forward after the page's own Back", { at: c + '#end', forward: false });
  console.log('Back and Forward move their own link tab alone, and follow the page\'s own Back.');

  const scrolled = await frame(c + '#end').evaluate(() => { scrollTo(0, 1234); window.before = true; return scrollY; });
  await step('reload');
  await settled('Reload', { at: c + '#end', back: true, forward: false });
  assert.deepEqual(await frame(c + '#end').evaluate(() => [window.before, scrollY]), [undefined, scrolled], 'Reload must load the page again at its place');
  // An older page's Reload.
  await frame(c + '#end').evaluate(() => { window.before = true; });
  await go(c);
  await settled("An older page's Reload", { at: c });
  await go(c);
  await settled("An older page's second Reload", { at: c, back: true });
  assert.equal(await frame(c).evaluate(() => window.before), undefined);

  await follow(c, refusing);
  await settled('A refusal', { at: refusing, refused: true, error: 'net::ERR_BLOCKED_BY_RESPONSE', back: true });
  await step('back');
  await settled('Back from a refusal', { at: c, refused: false, forward: true });
  await go(typed);
  await settled('A typed address', { at: typed, refused: false });
  await message(child, { type: 'iframe-enable', urls: [website, typed] });
  await step('reload');
  await settled('A typed address after a renewal', { at: typed, refused: false });
  await follow(typed, 'http://wiki.contoso.example/redirect');
  await settled("A typed site's redirect", { at: refusing, refused: true });
  await step('back');
  await settled('Back to the typed address', { at: typed, forward: true });
  // The page follows its link tab to a site that refused it: it has the site embedded and loads the address again.
  await follow(typed, 'http://wiki.contoso.example/redirect');
  await settled('The redirect refused again', { at: refusing, refused: true });
  assert.deepEqual(await message(child, { type: 'iframe-enable', urls: [website, typed, refusing] }), { ok: true });
  await go(refusing);
  await settled('The site the tab went to', { at: refusing, refused: false });
  await frame(refusing).getByText('Sign in').waitFor();
  // Framed inside another site's page, the same site still refuses.
  await go(website + '/nest');
  await settled('A page that frames that site', { at: website + '/nest', refused: false });
  await waitForExtension('The nested frame refused', async () => frame(website + '/nest').childFrames()[0]?.url() === 'chrome-error://chromewebdata/');
  await go(typed);
  await settled('The typed address again', { at: typed, refused: false });
  console.log('A link tab follows a redirect to a site that refuses framing, which stays refused inside another site.');
  await go('http://login.contoso.example:1/');
  await settled('A page that is not there', { refused: true, back: true });
  assert.notEqual((await child.evaluate(() => window.locations)).at(-1).error, 'net::ERR_BLOCKED_BY_RESPONSE');
  await step('back');
  await settled('Back from it', { at: typed, forward: true });
  console.log('A page that did not load gives its cause, Back leaves it, and a typed site keeps its rule.');

  const load = async (label) => {
    await waitForExtension(label, async () => held.length > 0);
    await settled(label, { loading: true });
  };
  await go(slow);
  await load('A slow page');
  await step('stop');
  await settled('Stop', { at: typed, forward: true });
  held.splice(0).forEach((response) => response.destroy());
  await step('forward');
  await settled('Forward after Stop', { back: true, forward: false });
  // A page that shows, with a script that never comes.
  await go(website + '/stuck');
  await waitForExtension('The stuck script', async () => held.length > 0);
  await settled('A stuck page', { at: website + '/stuck', loading: true });
  await step('stop');
  await settled('Stop of a stuck page', { at: website + '/stuck', back: true });
  assert.equal(await frame(website + '/stuck').evaluate(() => document.readyState), 'complete', 'Stop must end the load');
  held.splice(0).forEach((response) => response.destroy());
  await show(slow + '?first', [website, slow + '?first']);
  await waitForExtension('A slow first page', async () => held.length > 0);
  await step('stop', slow + '?first');
  await settled('Stop of a first load', { at: slow + '?first' }, slow + '?first');
  held.splice(0).forEach((response) => response.destroy());
  await step('reload', slow + '?first');
  await waitForExtension('The first page again', async () => held.length > 0);
  held.splice(0).forEach((response) => response.end('Here'));
  await settled('Reload after Stop', { at: slow + '?first', refused: false, back: false }, slow + '?first');
  assert.equal(await frame(slow + '?first').evaluate(() => document.body.textContent), 'Here');
  console.log('Stop keeps the page and its history, and the address of a first load.');

  await go(b);
  await settled('A page to zoom', { at: b });
  await place({ zoom: 2, holes: [{ left: 300, top: 60, width: 100, height: 50, radius: 0 }] });
  await waitForExtension('Zoom', async () => await frame(b).evaluate(() => innerWidth) === 200);
  assert.deepEqual(await host.evaluate(() => {
    const shown = [...document.querySelectorAll('.browser')].find((one) => one.style.visibility === 'visible');
    const { left, top, width, height } = shown.getBoundingClientRect();
    return { box: [left, top, width, height], layer: document.elementFromPoint(350, 80).id, beside: document.elementFromPoint(290, 80) === shown && document.elementFromPoint(410, 80) === shown };
  }), { box: [100, 50, 400, 300], layer: 'app', beside: true }, 'Zoom must keep the frame and the cut in place');
  await place({});
  await waitForExtension('Zoom reset', async () => await frame(b).evaluate(() => innerWidth) === 400);
  host.once('dialog', (dialog) => void dialog.accept());
  assert.equal(await frame(b).evaluate(() => confirm('Discard changes?')), true, 'A site\'s confirm() must show');
  console.log('Zoom keeps the frame and its cut in place, and a site\'s dialog shows.');
}

const command = extensionChromium();
if (process.argv.includes('--find-chromium')) {
  console.log(command);
  process.exit(0);
}
await withExtensionBrowser({
  command,
  // Ubuntu 24.04 forbids the unprivileged user namespaces Chromium's sandbox needs, and Chromium aborts there; Playwright's own launches drop the
  // sandbox for the same reason.
  args: (profile, port) => [
    '--no-sandbox', '--headless=new', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--no-first-run', '--disable-default-apps', '--remote-debugging-port=0', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:' + port, '--proxy-bypass-list=<-loopback>',
    '--user-data-dir=' + profile, '--disable-extensions-except=' + dist, '--load-extension=' + dist, 'about:blank',
  ],
  respond, portFile: 'DevToolsActivePort', readPort: (text) => Number(text.split('\n')[0]),
  connect: (port) => chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 8_000 }),
}, async (browser, onClose) => {
  onClose(async () => (await browser.newBrowserCDPSession()).send('Browser.close'));
  await check(browser.contexts()[0]);
});
