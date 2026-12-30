// Part of the packaged extension check: the built page in the extension's host starts a pool ticket, whose website must stay as it is, on every
// frame drawn, while its work item opens. The fixture stands for the server and holds each stream event back until the check sends it.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { PAGE_ASSETS } from '@volant/web';
import { waitForExtension } from './extension-browser.mjs';

const assets = new Map(Object.entries(PAGE_ASSETS).flatMap(([name, asset]) => [[name, asset], ...(asset.hashed === undefined ? [] : [[asset.hashed, asset]])]));
const answers = {
  ping: { build: '', signedIn: true },
  select: { scopeGen: 4 },
  'pool-start-draft': { playbook: 'dev:fix', playbooks: [{ name: 'dev:fix', runAs: { harness: 'claude' } }], own: null, prompt: 'Fix the ticket.', files: true },
  harnesses: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'M1 1h22v22H1z' }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {} },
  'pool-action': { done: true },
};
const requested = [];
let stream = null;
/** The `hello` each stream gets as it opens, as the server's do: the page can open its stream again as it starts. */
let greeting = null;

/** Answers the page's own requests of `origin`; false for any other. */
export function respondApp(origin, request, response) {
  if (!request.url.startsWith(origin + '/')) return false;
  const name = new URL(request.url).pathname;
  if (name.startsWith('/page/') && !name.endsWith('/ping')) {
    const asset = assets.get(name.slice('/page/'.length) || 'index.html');
    if (asset === undefined) return response.writeHead(404).end(), true;
    response.setHeader('Content-Type', asset.mime);
    response.end(asset.base64 ? Buffer.from(asset.body, 'base64') : asset.body.replace(/\{\{\w+\}\}/g, ''));
  } else if (name === '/v1/conversation/events') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
    stream = response;
    if (greeting !== null) emit('hello', greeting);
  } else {
    const last = name.split('/').at(-1);
    requested.push(last);
    response.writeHead(last in answers ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(answers[last] ?? { error: 'Not in this check.' }));
  }
  return true;
}

const emit = (type, data) => stream.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
const row = (patch) => ({ workItemId: null, ticketId: null, title: 'Pool ticket', priority: null, time: null, ticket: 'gh 9', sourceKind: 'github', url: '', playbook: 'dev:fix', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: { ticketId: 9, key: 'gh 9' }, ...patch });
const group = (key, rows) => ({ key, title: key, glyph: '\u{ea70}', empty: null, rows });

/** `host` is the extension's host page, which has just opened with the built page in it; `link` and `next` are pages the fixture serves. */
export async function checkStart(host, link, next) {
  await host.setViewportSize({ width: 1600, height: 900 });
  const app = host.frameLocator('#app');
  const hello = { key: 'k', settings: { iframeBrowser: true }, sessions: [], items: [], more: false, state: null, artifacts: [], unread: 0, header: { notices: [], sources: [], repos: [], autoStart: true, harnesses: answers.harnesses.harnesses } };
  const start = { id: 'start', label: 'Start', icon: 'play', group: 'main', form: null };
  greeting = { ...hello, scope: null, groups: [group('unstarted', [row({ ticketId: 9, url: link, actions: [start], main: 'start' })])] };
  if (stream !== null) emit('hello', greeting);
  await app.locator('[data-action="open-pool"]').click();
  await waitForExtension('The ticket\'s website', () => host.frames().some((one) => one.url() === link));
  await host.frames().find((one) => one.url() === link).evaluate((url) => { location.href = url; }, next);
  await waitForExtension('The page the ticket\'s tab went to', () => host.frames().some((one) => one.url() === next));
  const site = host.frames().find((one) => one.url() === next);
  await waitForExtension('Its scroll place', () => site.evaluate(() => { window.kept = true; scrollTo(0, 1234); return scrollY === 1234; }));
  await app.locator('.address-bar button.address', { hasText: '/c' }).click();
  await app.locator('.address-bar input').fill('half typed');

  // Where the website shows, on each frame the host draws, from before Start until the work item has opened.
  await host.evaluate(() => {
    window.places = new Set();
    window.drawn = 0;
    const read = () => {
      const shown = [...document.querySelectorAll('.browser')].filter((one) => one.style.visibility === 'visible');
      window.places.add(JSON.stringify(shown.map((one) => { const { left, top, width, height } = one.getBoundingClientRect(); return [left, top, width, height]; })));
      window.drawn++;
      window.reading = requestAnimationFrame(read);
    };
    read();
  });
  await app.locator('.pool-head .row-main').click();
  await waitForExtension('The start', () => requested.includes('pool-action'));
  const groups = [group('progress', [row({ workItemId: 42, url: link })])];
  const scope = { kind: 'page', key: 'k', folder: '/w', title: 'Pool ticket', scopeGen: 4, workItem: { workItemId: 42, title: 'Pool ticket', sessionId: null, state: 'idle', conversation: 'full', unread: 0 }, workItemId: 42, cwd: '/w', worktrees: ['/w'], sessionFolder: '/w', sessionId: null };
  emit('list', { groups });
  // The placeholder shows after a moment; the page reports the website's place again meanwhile.
  await app.locator('.opening-note').first().waitFor();
  await delay(1_000);
  emit('scope', { scope });
  await delay(300);
  emit('hello', { ...hello, scope, groups });
  await app.locator('.opening-head').waitFor({ state: 'detached' });
  await delay(1_000);
  const { places, drawn } = await host.evaluate(() => { cancelAnimationFrame(window.reading); return { places: [...window.places].map((one) => JSON.parse(one)), drawn: window.drawn }; });

  assert.ok(drawn > 30, 'The host must draw while the work item opens');
  assert.deepEqual([places.length, places[0].length], [1, 1], 'The website must stay shown at one place: ' + JSON.stringify(places));
  assert.deepEqual(await site.evaluate(() => [window.kept, scrollY, location.href]), [true, 1234, next], 'The website must keep its document and its scroll place');
  assert.equal(await app.locator('.address-bar input').inputValue(), 'half typed');
  console.log(`A pool ticket's website stays in place while its work item opens, on all ${drawn} frames drawn.`);
}
