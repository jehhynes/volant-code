import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyAppearance } from '../../shell/appearance.js';
import { codeThemes, mountFile } from '../viewer.js';

// Pierre, recorded: the token themes registered, the options each view is set with, and the workers' render options.
const recorded = vi.hoisted(() => ({ registered: new Map<string, () => Promise<unknown>>(), options: [] as Array<Record<string, unknown>>, rendered: [] as unknown[] }));

vi.mock('@pierre/diffs', async (actual) => ({
  ...(await actual<typeof import('@pierre/diffs')>()),
  registerCustomTheme: (name: string, loader: () => Promise<unknown>) => recorded.registered.set(name, loader),
  CodeView: class {
    constructor(options: Record<string, unknown>) {
      recorded.options.push(options);
    }

    setup(): void {}
    setItems(): void {}
    setOptions(options: Record<string, unknown>): void {
      recorded.options.push(options);
    }
    cleanUp(): void {}
  },
}));
vi.mock('@pierre/diffs/worker', () => ({ getOrCreateWorkerPoolSingleton: () => ({ setRenderOptions: (options: unknown) => recorded.rendered.push(options) }) }));

afterEach(() => {
  document.getElementById('appearance')?.remove();
  vi.unstubAllGlobals();
});

describe("the diff viewer's code colours", () => {
  it("takes 2026's with no theme chosen, and a chosen theme's token file, registered once under a name of its hash and named for it", async () => {
    expect(codeThemes()).toEqual({ dark: 'vc-dark-2026', light: 'vc-light-2026' });

    applyAppearance({ href: null, tokens: { light: null, dark: 'appearance-tokens-0123456789abcdef.json' }, failures: [] });
    expect(codeThemes()).toEqual({ dark: 'vc-theme-0123456789abcdef', light: 'vc-light-2026' });
    codeThemes();
    expect([...recorded.registered.keys()].filter((name) => name.startsWith('vc-theme-'))).toEqual(['vc-theme-0123456789abcdef']);

    const fetched: string[] = [];

    vi.stubGlobal('fetch', async (url: URL) => {
      fetched.push(url.pathname);
      return new Response(JSON.stringify({ name: 'monokai', type: 'dark', tokenColors: [{ scope: 'comment', settings: { foreground: '#75715e' } }] }));
    });
    expect(await recorded.registered.get('vc-theme-0123456789abcdef')!()).toMatchObject({ name: 'vc-theme-0123456789abcdef', tokenColors: [{ scope: 'comment' }] });
    expect(fetched).toEqual(['/appearance-tokens-0123456789abcdef.json']);
  });

  it("colours code with 2026's when the token file does not load", async () => {
    applyAppearance({ href: null, tokens: { light: 'appearance-tokens-1111111111111111.json', dark: null }, failures: [] });
    codeThemes();
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));

    expect(await recorded.registered.get('vc-theme-1111111111111111')!()).toMatchObject({ name: 'vc-theme-1111111111111111', type: 'light' });
  });

  it('recolours the workers and each open view when a new theme applies', () => {
    const mounted = mountFile(document.createElement('div'), { path: 'a.ts', contents: 'one\n', binary: false, tooLarge: null } as never, 'v1', { wrap: false, line: null });

    expect(recorded.options.at(-1)!['theme']).toEqual({ dark: 'vc-dark-2026', light: 'vc-light-2026' });
    applyAppearance({ href: null, tokens: { light: null, dark: 'appearance-tokens-2222222222222222.json' }, failures: [] });
    expect(recorded.rendered.at(-1)).toEqual({ theme: { dark: 'vc-theme-2222222222222222', light: 'vc-light-2026' } });
    expect(recorded.options.at(-1)!['theme']).toEqual({ dark: 'vc-theme-2222222222222222', light: 'vc-light-2026' });
    mounted.dispose();
  });
});
