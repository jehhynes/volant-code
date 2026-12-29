import { IframeHostAccess } from './iframeHostAccess.js';
import { readRoutes, REMOTE_FILE } from '../bridge/server.js';
import { iframePage, iframeProbe } from './iframe.js';
import { HostFocus } from './hostFocus.js';
import { consumeSelection, selectionOf } from './iframeSelection.js';
import { IframeFrames } from './iframeFrames.js';
import { IframeHostController } from './iframeHostController.js';
import type { FrameEvent } from './frameHistory.js';
import type { HostMessage } from '@volant/shared/routes/embedding';
const app = document.querySelector<HTMLIFrameElement>('#app')!;
const tab = chrome.tabs.getCurrent();
const frames = new IframeFrames(document.body, async (frameId, what) => {
  const target = { tabId: (await tab)!.id!, frameIds: [frameId] };
  // Else the script waits until the document has loaded, which is what Stop is to end.
  await chrome.scripting.executeScript({ target, injectImmediately: true, func: what === 'reload' ? () => location.reload() : () => window.stop() });
});
const note = document.querySelector<HTMLElement>('#note')!;
const origin = new URL(location.href).searchParams.get('origin');
let hostAccess: IframeHostAccess | null = null;
const post = (message: HostMessage): void => { if (origin !== null) app.contentWindow?.postMessage(message, origin); };
const controller = new IframeHostController({
  origin: origin ?? '',
  appWindow: () => app.contentWindow,
  now: Date.now,
  viewport: () => ({ width: innerWidth, height: innerHeight }),
  title: (value) => {
    document.title = value;
  },
  leave: () => void hostAccess?.leave(),
  scheme: (value) => {
    if (value === null) document.documentElement.removeAttribute('data-scheme');
    else document.documentElement.setAttribute('data-scheme', value);
  },
  show: (view) => frames.show(view),
  reconcile: (workItemId, urls, keep) => frames.reconcile(workItemId, urls, keep),
  tell: (message) => post(message),
  moved: (frameId, url, event) => frames.moved(frameId, url, event),
  history: (url) => frames.history(url),
  go: (url, to) => frames.go(url, to),
  // A stopped load may give no event.
  step: (url, step) => void frames.step(url, step).then(() => { if (step === 'stop') tell(controller.place(url)); }),
});
// Where each link tab's frame is now, for the page's address bar: the browser reports every tab's navigations, of which this tab's are taken.
const tell = (message: HostMessage | null): void => { if (message !== null) post(message); };
const located = (details: chrome.webNavigation.Details, event: FrameEvent): void => void tab.then((current) => {
  if (current?.id === details.tabId) tell(controller.located(details.frameId, details.url, event));
});
const adds = (details: chrome.webNavigation.Shown): boolean => details.transitionType === 'manual_subframe';
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  void tab.then((current) => {
    if (current?.id === details.tabId && details.parentFrameId === 0) frames.starting(details.frameId, details.url);
  });
  located(details, { type: 'begins' });
});
chrome.webNavigation.onCommitted.addListener((details) => located(details, { type: 'shows', adds: adds(details) }));
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => located(details, { type: 'moves', adds: adds(details) }));
chrome.webNavigation.onReferenceFragmentUpdated.addListener((details) => located(details, { type: 'moves', adds: adds(details) }));
chrome.webNavigation.onErrorOccurred.addListener((details) => located(details, { type: 'fails', error: details.error }));
chrome.webNavigation.onCompleted.addListener((details) => located(details, { type: 'ends' }));
let appLoaded = false;
function selectFromHash(): void {
  if (origin === null || !appLoaded) return;
  consumeSelection(location.href, (selection) => post({ type: 'volant-iframe-select', ...selection }), (url) => history.replaceState(null, '', url));
}
app.addEventListener('load', () => {
  if (app.getAttribute('src') === null) return;
  appLoaded = true;
  selectFromHash();
  reportFocus(true);
});
window.addEventListener('hashchange', selectFromHash);
window.addEventListener('message', (event) => controller.message(event));
setInterval(() => controller.tick(), 5_000);
const focus = new HostFocus(
  () => appLoaded && !app.hidden && document.visibilityState !== 'hidden' && document.hasFocus(),
  (focused) => post({ type: 'volant-iframe-focus', focused }),
);
const reportFocus = (force = false): void => focus.report(force);
setInterval(() => reportFocus(), 250);
window.addEventListener('focus', () => reportFocus());
window.addEventListener('blur', () => setTimeout(() => reportFocus(), 0));
document.addEventListener('visibilitychange', () => reportFocus());
const resume = (): void => {
  if (document.visibilityState !== 'hidden') post({ type: 'volant-iframe-resume' });
};
window.addEventListener('focus', resume);
document.addEventListener('visibilitychange', resume);
void (async () => {
  const routes = await readRoutes((url) => fetch(url), chrome.runtime.getURL(REMOTE_FILE));
  if (origin === null || iframePage(`${origin}/page/`, routes.origin) !== origin) {
    note.textContent = 'This is not a configured Volant Code server. Open the app from the signed-in Volant Code page.';
    return;
  }
  const saved = `iframe-host:${origin}`;
  hostAccess = new IframeHostAccess({
    probe: () => iframeProbe((url) => fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(3_000) }), origin, routes.origin),
    remembered: async () => (await chrome.storage.local.get(saved))[saved] === true,
    remember: async (value) => value ? chrome.storage.local.set({ [saved]: true }) : chrome.storage.local.remove(saved),
    authority: (enabled) => enabled ? controller.allow() : controller.block(),
    shell: (visible) => {
      if (visible && app.getAttribute('src') === null) {
        const selection = selectionOf(location.href);
        app.src = `${origin}/page/${selection === null ? '' : `#w=${selection.workItemId}&t=browser`}`;
      }
      app.hidden = !visible;
    },
    note: (text) => { note.textContent = text ?? ''; note.hidden = text === null; },
    leave: () => location.replace(`${origin}/page/`),
  });
  await hostAccess.refresh();
  setInterval(() => void hostAccess?.refresh(), 5_000);
  window.addEventListener('online', () => void hostAccess?.refresh());
})();
