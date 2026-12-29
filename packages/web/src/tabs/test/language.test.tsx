import type { ComponentChild } from 'preact';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { expect, it } from 'vitest';
import { mountConsole } from '../../console/console.js';
import type { ConsoleTerm } from '../../console/console.js';
import { consoleNote } from '../../console/consoleState.js';
import { ServerHead, ServerNav, ServerPane, ServerSideHead } from '../../console/heldSessions.js';
import { t } from '../../language/pageTexts.js';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { AppHead, AppPane } from '../../plugins/pluginApps.js';
import { failureText } from '../../plugins/pluginPages.js';
import { NOTHING, session } from '../../test/pageFixtures.js';
import { BrowserPane } from '../browserPane.js';
import { renderMaximize } from '../strip.js';
import { drawSideSwitch } from './strips.js';

/** Data, which no language file holds: digits, so that a word outside the brackets is a text. */
const D = '7';
/** A count with the memory used, whose units are not translated. */
const MEMORY = '.hs-count';
const nothing = (): void => {};
const none = () => null;
const texts = (lines: ReadonlyArray<string | null>) => lines.map((line) => <p>{line}</p>);

const link = { url: 'https://7/', label: D, name: D, icon: null };
const browser = (of: { ready: boolean; reload?: boolean; location?: object | null }) => (
  <BrowserPane {...({ iframe: { ready: of.ready, hosted: true, tabs: [link], selected: link.url, follow: nothing, slot: nothing }, links: { note: () => D, reload: () => of.reload === true, asking: () => false, drawn: nothing, location: () => of.location ?? null, zoom: () => 1, zoomTo: nothing }, row: null, review: false, external: nothing, getExtension: nothing, icons: () => ({}) } as never as Parameters<typeof BrowserPane>[0])} />
);
const at = (error: string | null) => browser({ ready: true, location: { at: 'https://8/', refused: true, error, controls: { back: true, forward: true, loading: false } } });

const environment = (address: string) => ({ address, name: D, icon: 'laptop', local: true, reached: true });
const row = (of: object) => ({ session: D, item: D, workItemId: 1, nativeSessionId: D, cwd: D, state: '7', idle: '7m', memory: '7 B', clients: 1, orphan: false, exited: false, environment: environment('https://1/'), ...of });
const held = (of: object) => ({ get: () => ({ page: 'sessions', rows: null, error: null, listErrors: [], busy: false, stopping: null, ...of }), shown: () => [environment('https://1/'), environment('https://2/')], show: nothing, back: nothing, refresh: nothing, ask: nothing, cancel: nothing, stop: none }) as never;
const server = (of: object, phone = false) => <ServerPane held={held(of)} load={() => <i>{D}</i>} fetch={none as never} onOpenWorkItem={nothing} phone={phone} />;

const apps = (of: { slots?: object | null; key?: string | null; here?: boolean; page?: object | null; connected?: boolean }) => (
  <AppPane {...({ apps: { client: () => ({ environment: environment('https://1/'), link: { connected: () => of.connected === true, key: () => (of.key === undefined ? D : of.key) } }), slots: () => (of.slots === undefined ? { name: D } : of.slots), shown: () => D, apps: () => [{ id: D, name: D }], runsHere: () => of.here === true, loads: () => 1 }, pages: { get: none, subscribe: () => nothing, page: () => of.page ?? null, failed: nothing }, projects: [] } as never as Parameters<typeof AppPane>[0])} />
);

/** The console in a host of its own, after its stream sent `events`. */
function consoleAfter(events: ReadonlyArray<[type: string, data: object]>): HTMLElement {
  const host = document.createElement('div');
  const listeners = new Map<string, (event: { data: string }) => void>();
  const term = { cols: 80, rows: 24, buffer: { active: { cursorY: 0, baseY: 0, viewportY: 0 } }, options: {}, parser: { registerCsiHandler: () => ({ dispose: nothing }) }, open: nothing, write: nothing, resize: nothing, scrollLines: nothing, scrollToBottom: nothing, reset: nothing, focus: nothing, dispose: nothing, hasSelection: () => false, getSelection: () => '', onData: () => ({ dispose: nothing }), onWriteParsed: () => ({ dispose: nothing }), attachCustomKeyEventHandler: nothing } as unknown as ConsoleTerm;

  class Source {
    addEventListener(type: string, listener: (event: { data: string }) => void): void {
      listeners.set(type, listener);
    }
    close(): void {}
  }

  document.body.append(host);
  mountConsole(host, () => term, { t, url: '', EventSource: Source as never, type: async () => null });
  for (const [type, data] of events) listeners.get(type)!({ data: JSON.stringify(data) });
  return host;
}

it.each<[string, () => ComponentChild[]]>([
  ['the tab strip', () => [drawSideSwitch('history', { ...NOTHING, connected: true, artifacts: [1, 2, 3].map((n) => ({ path: `${n}`, owner: 'chat', kind: 'note', title: D, ext: 'md', type: 'markdown' as const, updatedAt: n })) }, true, { history: true, openArtifactPath: null, fit: { width: 150, more: 50, plain: 100, closable: 100, measured: {} }, now: 9 }, true), renderMaximize(true, nothing), renderMaximize(false, nothing)]],
  ['the browser tab', () => [browser({ ready: false }), browser({ ready: false, reload: true }), browser({ ready: true }), ...[null, '7', 'net::ERR_BLOCKED_BY_RESPONSE', 'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_TIMED_OUT', 'net::ERR_CERT_7'].map(at)]],
  ['the Server page', () => [<ServerSideHead />, <ServerNav held={held({})} />, <ServerHead held={held({})} />, server({}), server({ rows: [] }), server({ rows: [row({}), row({ session: '8', parent: { id: D, name: D } })] }), server({ rows: [], stopping: row({}) })]],
  ['a plugin app', () => [<AppHead apps={{ apps: () => [], shown: () => D, choice: { client: () => ({ environment: environment('https://1/') }), choices: () => [] } } as never} />, apps({ slots: null }), apps({ slots: null, connected: true }), apps({ slots: { name: D, problem: D } }), apps({ key: null }), apps({ here: true }), apps({}), apps({ page: { page: {} } }), ...texts([failureText(D)])]],
  ['the console', () => texts([consoleNote(null), consoleNote(session({ conversation: 'none', reason: null }))])],
])('takes all text of %s from the language files', (_name, drawn) => {
  showPseudo();

  const root = document.createElement('div');

  document.body.replaceChildren(root);
  act(() => render(<>{drawn().map((one, key) => <div key={key}>{one}</div>)}</>, root));
  expect(untranslated(document.body, MEMORY)).toEqual([]);
  for (let index = 0; index < root.querySelectorAll('button[aria-haspopup]').length; index++) {
    act(() => root.querySelectorAll<HTMLElement>('button[aria-haspopup]')[index]!.click());
    expect(untranslated(document.body, MEMORY)).toEqual([]);
  }
  expect(document.body.textContent).not.toMatch(/\b(?:console|tabs|plugins|common)\.\w+\./);
});

it('gives the console, a script of its own, the texts of the page', () => {
  showPseudo();
  document.body.replaceChildren();
  for (const [type, data] of [['exited', { exitCode: 1 }], ['closed', {}], ['unavailable', {}], ['terminal', { lightColors: 1 }], ['error', {}]] as const) {
    const host = consoleAfter([[type, data]]);

    expect(host.querySelector<HTMLElement>('.console-note')!.textContent).toMatch(/^\[.*\]$/);
    expect(untranslated(host, 'style')).toEqual([]);
  }
});
