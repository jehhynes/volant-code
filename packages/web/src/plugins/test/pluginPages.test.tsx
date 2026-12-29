import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginSlots } from '@volant/shared/routes/pluginRoutes';
import * as pluginExports from '../exports.js';
import { Store } from '../../shell/store.js';
import { fakeDictation } from '../../test/fakeDictation.js';
import { gaugeParts, pluginPages, serverPageParts } from '../pluginPages.js';
import type { PluginHost, PluginPage } from '../pluginPages.js';

const OWN = { address: 'http://own.test', own: true, local: true, id: null };
const LAPTOP = { address: 'https://laptop.test', own: false, local: false, id: 'e2' };

/** The page's plugin pages over its own environment, which lists `slots`, with modules `modules` gives by URL. */
function pagesOf(modules: (url: string) => Promise<{ default?: unknown }>, slots: PluginSlots[] = []) {
  const listed = { slots };
  const own = { environment: OWN, link: { plugins: () => listed.slots, capabilities: () => [], connected: () => true } };
  const laptop = { environment: LAPTOP, link: { plugins: () => [{ id: 'meter', name: 'Meter', native: { hash: null, off: true as const } }], capabilities: () => ['native-plugins'], connected: () => true } };
  const all = [own, laptop];
  const store = new Store();
  const pages = pluginPages(store, {
    environments: { own, all: () => all, of: (address: string) => all.find((one) => one.environment.address === address) ?? null } as never,
    choices: () => [],
    openServer: () => {},
    openWorkItem: () => {},
    projects: () => [],
    phone: () => false,
    importModule: modules,
  });

  return { pages, store, listed };
}

const slot = (id: string, hash: string): PluginSlots => ({ id, name: id, native: { hash } });
const settle = () => new Promise((done) => setTimeout(done, 0));

const roots: HTMLElement[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) render(null, root);
});

describe('pluginPages', () => {
  it('gives a module every environment the page is connected to, though the picker offers none', async () => {
    let host!: PluginHost;
    const { pages } = pagesOf(async () => ({ default: (given: PluginHost): PluginPage => ((host = given), {}) }), [slot('meter', 'aa')]);

    pages.sync();
    await settle();
    expect(host.choices()).toEqual([]);
    expect(host.environments()).toEqual([OWN, LAPTOP]);
  });

  it("gives a module the events and hellos that came while it imported, then each as it comes, and tells it each environment's state", async () => {
    let finish!: (module: { default: unknown }) => void;
    const heard: unknown[] = [];
    let host!: PluginHost;
    const { pages } = pagesOf(() => new Promise((done) => (finish = done)), [slot('meter', 'aa')]);

    pages.sync();
    pages.hello(OWN, { key: 'k1', host: 'desk' });
    pages.event(OWN, 'meter', 1);
    pages.event(OWN, 'meter', 2);
    pages.event(OWN, 'notes', 'another plugin');
    finish({
      default: (given: PluginHost): PluginPage => {
        host = given;
        given.hello((environment, hello) => heard.push(['hello', environment.address, hello.key]));
        given.on((environment, data) => heard.push(['event', environment.address, data]));
        return {};
      },
    });
    await settle();
    pages.event(OWN, 'meter', 3);

    // The latest event before it started, after the latest hello.
    expect(heard).toEqual([['hello', OWN.address, 'k1'], ['event', OWN.address, 2], ['event', OWN.address, 3]]);
    expect([host.state(OWN.address), host.state(LAPTOP.address), host.state('https://gone.test')]).toEqual(['on', 'off', 'absent']);
  });

  it('drops an import that ends after the plugin went off, and restarts a module whose hash changed, keeping its slice and its style once', async () => {
    const imports: string[] = [];
    const stopped: string[] = [];
    const counts: number[] = [];
    let finish!: () => void;
    const started = (url: string) => ({
      default: (host: PluginHost): PluginPage => {
        const count = host.slice('count', 0);

        count.set(count.get() + 1);
        counts.push(count.get());
        host.style('.meter { color: red; }');
        return { stop: () => void stopped.push(url), gauge: { Strip: () => null, Line: () => null, note: () => undefined } };
      },
    });
    const { pages } = pagesOf((url) => (imports.push(url), url.endsWith('h=late') ? new Promise((done) => (finish = () => done(started(url)))) : Promise.resolve(started(url))));

    pages.sync([slot('meter', 'late')]);
    pages.sync([]);
    finish();
    await settle();
    expect([pages.page('meter'), pages.gauge()]).toEqual([null, null]);

    pages.sync([slot('meter', 'aa')]);
    await settle();
    pages.sync([slot('meter', 'bb')]);
    await settle();

    expect(imports).toEqual(['/page/plugin/meter.mjs?h=late', '/page/plugin/meter.mjs?h=aa', '/page/plugin/meter.mjs?h=bb']);
    expect(stopped).toEqual(['/page/plugin/meter.mjs?h=aa']);
    expect(pages.gauge()).not.toBeNull();
    expect(document.querySelectorAll('style[data-plugin="meter"]')).toHaveLength(1);
    // The late import never started; the slice the first start owned is the restart's too.
    expect(counts).toEqual([1, 2]);
    pages.sync([]);
    expect(document.querySelectorAll('style[data-plugin="meter"]')).toHaveLength(0);
  });

  it("starts a module with each environment's latest hello and its latest event since, whenever they came, and calls only an environment it names", async () => {
    const heard: unknown[] = [];
    let host!: PluginHost;
    const { pages } = pagesOf(async () => ({
      default: (given: PluginHost): PluginPage => {
        host = given;
        given.hello((environment, hello) => heard.push(['hello', environment.address, hello.key]));
        given.on((environment, data) => heard.push(['event', environment.address, data]));
        return {};
      },
    }));

    // A paired environment speaks before the page's own lists the plugin; a hello with the same key keeps its event, a new key drops the one before.
    pages.hello(LAPTOP, { key: 'l1', host: null });
    pages.event(LAPTOP, 'meter', 'kept');
    pages.hello(LAPTOP, { key: 'l1', host: null });
    pages.hello(OWN, { key: 'k1', host: 'desk' });
    pages.event(OWN, 'meter', 'dropped');
    pages.hello(OWN, { key: 'k2', host: 'desk' });
    pages.sync([slot('meter', 'aa')]);
    await settle();

    expect(heard).toEqual([['hello', LAPTOP.address, 'l1'], ['hello', OWN.address, 'k2'], ['event', LAPTOP.address, 'kept']]);
    await expect(host.call('summary', {}, 'https://gone.test')).rejects.toThrow('https://gone.test is not reachable now.');
  });

  it('collects every gauge plugin in load order and allows a strip-only gauge without Line or note', async () => {
    const { pages } = pagesOf(async (url) => ({
      default: (): PluginPage => (url.includes('quotas') ? { gauge: { Strip: () => <span data-g="q" /> } } : { gauge: { Strip: () => <span data-g="l" />, Line: () => <div data-l="1" />, note: () => <span data-n="1" /> } }),
    }));

    pages.sync([slot('quotas', 'aa'), slot('load', 'bb')]);
    await settle();

    const list = pages.gauges();

    expect(list.map((one) => one.plugin)).toEqual(['quotas', 'load']);
    const [first, second] = list.map((one) => gaugeParts(one, pages));

    expect([first!.line(OWN.address), first!.note(OWN.address)]).toEqual([null, undefined]);
    expect([second!.line(OWN.address), second!.note(OWN.address)]).toEqual([expect.anything(), expect.anything()]);

    // Reloading the first plugin (new hash) preserves slot order instead of moving it to the end.
    pages.sync([slot('quotas', 'cc'), slot('load', 'bb')]);
    await settle();
    expect(pages.gauges().map((one) => one.plugin)).toEqual(['quotas', 'load']);
  });

  it("records a contribution that throws as it draws, shows the gauge's failure in its places, and keeps a note's failure in the note", async () => {
    const Broken = (): null => {
      throw new Error('no reading');
    };
    const { pages } = pagesOf(async () => ({ default: (): PluginPage => ({ gauge: { Strip: Broken, Line: () => null, note: () => <Broken /> } }) }));

    pages.sync([slot('meter', 'aa')]);
    await settle();

    const found = pages.gauge()!;
    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<>{gaugeParts(found, pages).note(OWN.address)}</>, root));
    expect([root.innerHTML, Object.fromEntries(pages.failures())]).toEqual(['', { meter: 'no reading. Update the plugin.' }]);

    act(() => render(<>{gaugeParts(pages.gauge()!, pages).strip}</>, root));
    expect(root.querySelector('.plugin-gauge-error')?.getAttribute('data-tip')).toBe('no reading. Update the plugin.');
  });

  it("lists every plugin's Server page in load order, draws each for the address given, and keeps a throwing page's failure to its own entry", async () => {
    const Broken = (): null => {
      throw new Error('no reading');
    };
    const { pages } = pagesOf(async (url) => ({
      default: (): PluginPage =>
        url.includes('broken') ? { server: { label: 'Broken', Page: Broken } } : { server: { label: 'Quotas', Page: ({ address }) => <p data-quotas={address}>Quotas</p> } },
    }));

    pages.sync([slot('broken', 'aa'), slot('quotas', 'bb')]);
    await settle();

    const [broken, quotas] = serverPageParts(pages);
    const root = document.createElement('div');

    expect([broken!.page, broken!.label, quotas!.page, quotas!.label]).toEqual(['plugin:broken', 'Broken', 'plugin:quotas', 'Quotas']);
    roots.push(root);
    act(() => render(<>{broken!.draw(LAPTOP.address)}{quotas!.draw(LAPTOP.address)}</>, root));
    expect([root.querySelector('.error')?.textContent, root.querySelector('[data-quotas]')?.getAttribute('data-quotas')]).toEqual(['no reading. Update the plugin.', LAPTOP.address]);
    expect(Object.fromEntries(pages.failures())).toEqual({ broken: 'no reading. Update the plugin.' });

    // The failed plugin keeps its entry, which shows why; a plugin that goes away takes its entry with it.
    expect(serverPageParts(pages).map(({ label }) => label)).toEqual(['Broken', 'Quotas']);
    pages.sync([slot('quotas', 'bb')]);
    expect(pages.serverPages().map(({ plugin }) => plugin)).toEqual(['quotas']);
  });

  it('refuses a malformed Server page at start, as a failure of that plugin alone, stopping the module once', async () => {
    const stopped = vi.fn();
    const { pages } = pagesOf(async (url) => ({ default: (): PluginPage => (url.includes('odd') ? ({ server: null, stop: stopped } as never) : { server: { label: 'Quotas', Page: () => null } }) }));

    pages.sync([slot('odd', 'aa'), slot('quotas', 'bb')]);
    await settle();

    expect([Object.fromEntries(pages.failures()), serverPageParts(pages).map(({ label }) => label)]).toEqual([{ odd: 'The plugin\'s server page needs a label and a Page. Update the plugin.' }, ['Quotas']]);
    pages.sync([slot('quotas', 'bb')]);
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('refuses a malformed work item tab at start, and lists the well-formed ones in load order, keeping a failed one with why', async () => {
    const Tab = () => null;
    const odd: Record<string, unknown> = {
      nolabel: { icon: 'book', Tab },
      noicon: { label: 'Log', Tab },
      notab: { label: 'Log', icon: 'book' },
      badshows: { label: 'Log', icon: 'book', Tab, shows: true },
      string: 'tab',
    };
    let finish!: () => void;
    const { pages } = pagesOf(async (url) => {
      const id = /plugin\/([a-z-]+)\.mjs/.exec(url)![1]!;

      if (id === 'slow') await new Promise<void>((done) => (finish = done));
      return { default: (): PluginPage => (id in odd ? ({ workItem: odd[id] } as never) : { workItem: { label: id, icon: 'book', Tab, ...(id === 'week' ? { shows: () => true } : {}) } }) };
    });

    pages.sync(['nolabel', 'noicon', 'notab', 'badshows', 'string', 'week', 'notes', 'slow'].map((id, at) => slot(id, `h${at}`)));
    expect([pages.starting('week'), pages.starting('gone')]).toEqual([true, false]);
    await settle();

    const refused = 'The plugin\'s work item tab needs a label, an icon and a Tab. Update the plugin.';

    expect(Object.fromEntries(pages.failures())).toEqual({ nolabel: refused, noicon: refused, notab: refused, badshows: refused, string: refused });
    expect(pages.workItemTabs().map(({ plugin, tab, error }) => [plugin, tab.label, error])).toEqual([['week', 'week', null], ['notes', 'notes', null]]);
    expect([pages.starting('week'), pages.starting('nolabel'), pages.starting('slow')]).toEqual([false, false, true]);
    finish();
    await settle();
    expect(pages.starting('slow')).toBe(false);

    // A tab that throws while it draws fails its plugin, which keeps its tab with why.
    pages.failed('notes', 'no notes. Update the plugin.');
    expect(pages.workItemTabs().map(({ plugin, error }) => [plugin, error])).toEqual([['week', null], ['notes', 'no notes. Update the plugin.'], ['slow', null]]);
  });

  it("gives a started plugin's dictation provider, and none once it goes, for a module without one or for a plugin it does not run", async () => {
    const { pages } = pagesOf(async (url) => ({ default: () => (url.includes('speech') ? { dictation: fakeDictation } : {}) }));

    pages.sync([slot('speech', 'aa'), slot('quotas', 'bb')]);
    expect(pages.dictation('speech')).toBeNull();
    await settle();
    expect([pages.dictation('speech') === fakeDictation, pages.dictation('quotas'), pages.dictation('off')]).toEqual([true, null, null]);
    pages.sync([slot('quotas', 'bb')]);
    expect(pages.dictation('speech')).toBeNull();
  });

  it('keeps why a module failed to import or start, with "Update the plugin.", and drops the style a failed start added', async () => {
    const { pages } = pagesOf(async (url) => (url.includes('broken') ? { default: (host: PluginHost) => (host.style('.broken {}'), (() => { throw new Error('no host.thing'); })()) } : { default: 'not a function' }));

    pages.sync([slot('broken', 'aa'), slot('odd', 'bb')]);
    await settle();

    expect(Object.fromEntries(pages.failures())).toEqual({ broken: 'no host.thing. Update the plugin.', odd: 'The plugin\'s page module odd.mjs has no start function. Update the plugin.' });
    expect(document.querySelectorAll('style[data-plugin="broken"]')).toHaveLength(0);
  });

  it("renders an app built with tools/plugin-page.mjs with the page's own Preact, its hooks and context included", async () => {
    // Inside the package, where the test's module loader imports from.
    mkdirSync(join(import.meta.dirname, '../../../node_modules/.cache'), { recursive: true });
    const folder = mkdtempSync(join(import.meta.dirname, '../../../node_modules/.cache/plugin-page-'));

    try {
      writeFileSync(join(folder, 'page.tsx'), [
        "import { createContext } from 'preact';",
        "import { useContext, useState } from 'preact/hooks';",
        "import { copyText } from '@volant/page';",
        "const Label = createContext('none');",
        "function Count({ environment }) { const [count, setCount] = useState(1); const label = useContext(Label); return <button type=\"button\" data-copy={typeof copyText} onClick={() => setCount(count + 1)}>{label} {environment.address} {count}</button>; }",
        "export default function start() { return { App: (props) => <Label.Provider value=\"week\"><Count {...props} /></Label.Provider> }; }",
      ].join('\n'));
      // esbuild runs in Node, outside the test's DOM.
      const tool = pathToFileURL(resolve(import.meta.dirname, '../../../../../tools/plugin-page.mjs')).href;
      const built = spawnSync(process.execPath, ['--input-type=module', '-e', `import { buildPage } from ${JSON.stringify(tool)}; await buildPage(process.argv[1], process.argv[2]);`, join(folder, 'page.tsx'), join(folder, 'page.mjs')], { encoding: 'utf8' });

      expect([built.stderr, built.status, existsSync(join(folder, 'page.mjs'))]).toEqual(['', 0, true]);
      (globalThis as unknown as { volant: unknown }).volant = pluginExports;

      const { pages } = pagesOf(() => import(/* @vite-ignore */ pathToFileURL(join(folder, 'page.mjs')).href));

      pages.sync([slot('week-log', 'aa')]);
      await settle();
      await settle();

      await vi.waitFor(() => expect(pages.page('week-log')).not.toBeNull(), { timeout: 3000 });
      const loaded = pages.page('week-log');

      if (loaded !== null && 'error' in loaded) throw new Error(loaded.error);
      const App = loaded !== null && 'page' in loaded ? loaded.page.App : undefined;
      const root = document.createElement('div');

      roots.push(root);
      if (App === undefined) throw new Error('No app.');
      act(() => render(<App environment={OWN} projects={[]} phone={false} />, root));
      act(() => root.querySelector('button')!.click());
      expect([root.textContent, root.querySelector('button')!.dataset['copy']]).toEqual([`week ${OWN.address} 2`, 'function']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
