import { t } from '../../language/pageTexts.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeViewDiffItem } from '@pierre/diffs';
import type { Intent, IntentPart } from '@volant/shared/routes/changeRoutes';

/** Every CodeView the viewer makes, with what it was given. */
const views: FakeView[] = [];

class FakeView {
  items: CodeViewDiffItem<undefined>[] = [];
  updates: CodeViewDiffItem<undefined>[] = [];
  scrolls: unknown[] = [];
  options: Record<string, unknown>;
  tops = new Map<string, number>();
  scrollTop = 0;
  scrollListener: (() => void) | null = null;
  cleaned = false;

  constructor(options: Record<string, unknown>) {
    this.options = options;
    views.push(this);
  }

  setup(): void {}
  setItems(items: CodeViewDiffItem<undefined>[]): void {
    this.items = [...items];
  }
  updateItem(item: CodeViewDiffItem<undefined>): boolean {
    this.updates.push(item);
    this.items = this.items.map((one) => (one.id === item.id ? item : one));
    return true;
  }
  setOptions(options: Record<string, unknown>): void {
    this.options = options;
  }
  scrollTo(target: unknown): void {
    this.scrolls.push(target);
  }
  subscribeToScroll(listener: () => void): () => void {
    this.scrollListener = listener;
    return () => (this.scrollListener = null);
  }
  getTopForItem(id: string): number | undefined {
    return this.tops.get(id);
  }
  getScrollTop(): number {
    return this.scrollTop;
  }
  getScrollHeight(): number {
    return 3000;
  }
  rendered: Array<{ id: string; element: HTMLElement }> = [];
  getRenderedItems(): Array<{ id: string; element: HTMLElement }> {
    return this.rendered;
  }
  cleanUp(): void {
    this.cleaned = true;
  }
  selected: unknown[] = [];
  setSelectedLines(range: unknown): void {
    this.selected.push(range);
  }
}

vi.mock('@pierre/diffs', async (original) => ({ ...(await original<typeof import('@pierre/diffs')>()), CodeView: FakeView }));
vi.mock('@pierre/diffs/worker', () => ({ getOrCreateWorkerPoolSingleton: () => ({}) }));

const { kinds, mountChanges, mountIntents, placeholderLines, placeholderPatch, syntheticItem, visibleRange, PLACEHOLDER_MAX_LINES } = await import('../viewer.js');
const { processFile } = await import('@pierre/diffs');

const patch = ['diff --git a/b.ts b/b.ts', 'index 1111111..2222222 100644', '--- a/b.ts', '+++ b/b.ts', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three', ''].join('\n');
const row = (path: string, status = 'M', additions: number | null = 3, deletions: number | null = 1) => ({ path, status, additions, deletions, binary: additions === null });

beforeEach(() => {
  views.length = 0;
});

describe("the Changes tab's placeholders", () => {
  it('adds context per hunk to placeholder line counts and caps them at 400', () => {
    expect(placeholderLines({ additions: 3, deletions: 1 })).toBe(4 + 6);
    expect(placeholderLines({ additions: 100, deletions: 0 })).toBe(100 + 6 * 3);
    expect(placeholderLines({ additions: null, deletions: null })).toBe(6);
    expect(placeholderLines({ additions: 5000, deletions: 5000 })).toBe(PLACEHOLDER_MAX_LINES);
  });

  it('makes a placeholder patch for each status parse as that kind with the given lines', () => {
    const parse = (status: string, from?: string) => processFile(placeholderPatch({ path: 'dir/a b.ts', status, ...(from === undefined ? {} : { from }) }, 7), { isGitDiff: true })!;
    // A path git would quote parses too, since the patch does not carry it.
    const odd = syntheticItem({ ...row('a\tb\nc.ts', 'R'), from: 'x\ny.ts' }, 'placeholder', '', 3, 1)!;

    expect(odd.fileDiff).toMatchObject({ name: 'a\tb\nc.ts', prevName: 'x\ny.ts', type: 'rename-changed', unifiedLineCount: 3 });

    expect(parse('A')).toMatchObject({ type: 'new', unifiedLineCount: 7 });
    expect(parse('U')).toMatchObject({ type: 'new' });
    expect(parse('D')).toMatchObject({ type: 'deleted', unifiedLineCount: 7 });
    expect(parse('M')).toMatchObject({ type: 'change', unifiedLineCount: 7, splitLineCount: 7 });
    expect(parse('R', 'old/a.ts')).toMatchObject({ type: 'rename-changed' });
  });

  it('makes a whole synthetic item for a placeholder or note, named by its row and marked', () => {
    const shown = syntheticItem({ ...row('x.ts', 'R'), from: 'y.ts' }, 'placeholder', '', 12, 4)!;

    expect(shown).toMatchObject({ id: 'x.ts', type: 'diff', version: 4, fileDiff: { name: 'x.ts', prevName: 'y.ts', isPartial: false } });
    expect(kinds.get(shown.fileDiff)).toMatchObject({ kind: 'placeholder' });

    const note = syntheticItem(row('x.ts'), 'note', 'Binary file not shown.', 1, 5)!;

    expect(note.fileDiff.additionLines.join('')).toContain('Binary file not shown.');
    expect(kinds.get(note.fileDiff)).toMatchObject({ kind: 'note' });
  });
});

describe('visibleRange', () => {
  const tops = [0, 100, 300, 600];
  const top = (index: number) => tops[index]!;

  it('names the rows a scrolled view meets', () => {
    expect(visibleRange(4, top, 0, 50, 1000)).toEqual({ first: 0, last: 0 });
    expect(visibleRange(4, top, 150, 200, 1000)).toEqual({ first: 1, last: 2 });
    expect(visibleRange(4, top, 650, 200, 1000)).toEqual({ first: 3, last: 3 });
    expect(visibleRange(4, top, 99, 2, 1000)).toEqual({ first: 0, last: 1 });
  });

  it('returns no visible range when there are no rows', () => {
    expect(visibleRange(0, top, 0, 100, 0)).toBeNull();
  });
});

describe('mountChanges', () => {
  const mounted = (rows = [row('a.ts'), row('b.ts'), row('c.png', 'M', null, null)], host = document.createElement('div')) => {
    const onHeader = vi.fn();
    const headerPrefix = (path: string) => Object.assign(document.createElement('span'), { textContent: `prefix ${path}` });
    const loadSides = vi.fn(async (path: string) => ({ path, status: 'M', patch, old: 'one\ntwo\nthree\n', new: 'one\nTWO\nthree\n', binary: false, tooLarge: null }));
    const onLine = vi.fn();
    const mount = mountChanges(host, rows, { t, layout: 'split', wrap: false, loadSides, onLine, onHeader, headerPrefix });

    return { mount, view: views.at(-1)!, loadSides, onLine, onHeader, host };
  };

  it('draws each changes row as a placeholder in order', () => {
    const { view } = mounted();

    expect(view.items.map((item) => item.id)).toEqual(['a.ts', 'b.ts', 'c.png']);
    expect(view.items.every((item) => kinds.get(item.fileDiff)?.kind === 'placeholder')).toBe(true);
    expect(view.items[0]!.fileDiff.unifiedLineCount).toBe(placeholderLines({ additions: 3, deletions: 1 }));
  });

  it('bumps a row\'s version each time it is set to a diff, a note or null', () => {
    const { mount, view } = mounted();
    const first = view.items[1]!.version!;

    mount.setRow('b.ts', { data: { path: 'b.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: null, partial: true } });
    mount.setRow('b.ts', { note: 'Binary file not shown.' });
    mount.setRow('b.ts', null, 30);
    mount.setRow('gone.ts', null);

    expect(view.updates.map((item) => [item.id, kinds.get(item.fileDiff)?.kind])).toEqual([
      ['b.ts', 'diff'],
      ['b.ts', 'note'],
      ['b.ts', 'placeholder'],
    ]);
    // Each a later version than the one before, from the count every view shares.
    expect(view.updates.map((item) => item.version! - first).every((ahead, index, all) => ahead > (all[index - 1] ?? 0))).toBe(true);
    expect(view.updates[0]!.fileDiff.isPartial).toBe(true);
    expect(view.updates[2]!.fileDiff.unifiedLineCount).toBe(30);
  });

  it('says why in a row\'s place when its patch does not parse', () => {
    const { mount, view } = mounted();

    mount.setRow('a.ts', { data: { path: 'a.ts', status: 'M', patch: 'not a patch', old: null, new: null, binary: false, tooLarge: null } });
    expect(kinds.get(view.updates[0]!.fileDiff)?.kind).toBe('note');
    expect(view.updates[0]!.fileDiff.additionLines.join('')).toContain("Could not read git's patch for this file.");
  });

  it('keeps a row collapsed across later content', () => {
    const { mount, view } = mounted();

    mount.setCollapsed('a.ts', true);
    mount.setCollapsed('a.ts', true);
    expect(view.updates).toHaveLength(1);
    expect(view.updates[0]).toMatchObject({ id: 'a.ts', collapsed: true });

    mount.setRow('a.ts', { note: 'x' });
    expect(view.updates[1]).toMatchObject({ id: 'a.ts', collapsed: true });

    mount.setCollapsed('a.ts', false);
    expect(view.updates[2]).toMatchObject({ id: 'a.ts', collapsed: false });
  });

  it('keeps known rows and adds placeholders when the row list changes', () => {
    const { mount, view } = mounted();

    mount.setRow('a.ts', { note: 'kept' });

    const kept = view.items[0];

    mount.setRows([row('z.ts'), row('a.ts')]);
    expect(view.items.map((item) => item.id)).toEqual(['z.ts', 'a.ts']);
    expect(view.items[1]).toBe(kept);
  });

  it('reads both sides of a row for a partial diff', async () => {
    const { mount, view, loadSides } = mounted();

    mount.setRow('b.ts', { data: { path: 'b.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: null, partial: true } });

    const load = view.options['loadDiffFiles'] as (fileDiff: unknown) => Promise<unknown>;

    await expect(load(view.updates[0]!.fileDiff)).resolves.toEqual({ oldFile: { name: 'b.ts', contents: 'one\ntwo\nthree\n' }, newFile: { name: 'b.ts', contents: 'one\nTWO\nthree\n' } });
    expect(loadSides).toHaveBeenCalledWith('b.ts');

    // A pure rename's loader gives its new side alone, which Pierre's hydration takes.
    const { hydratePartialDiff } = await import('@pierre/diffs');
    const pure = processFile(['diff --git a/old.ts b/b.ts', 'similarity index 100%', 'rename from old.ts', 'rename to b.ts', ''].join('\n'), { isGitDiff: true })!;
    const loaded = (await load(pure)) as never;

    expect(loaded).toEqual({ oldFile: null, newFile: { name: 'b.ts', contents: 'one\nTWO\nthree\n' } });
    expect(() => hydratePartialDiff('merge', pure, loaded)).not.toThrow();

    loadSides.mockResolvedValueOnce(null as never);
    await expect(load(view.updates[0]!.fileDiff)).rejects.toThrow('could not be read');
  });

  it('names the row and marks its kind in callbacks from Pierre', () => {
    const { mount, view, onLine } = mounted();
    const node = document.createElement('div');
    const placeholder = view.items[0]!.fileDiff;

    (view.options['onPostRender'] as (node: HTMLElement, instance: unknown) => void)(node, { fileDiff: placeholder });
    expect(node.getAttribute('data-vc-item')).toBe('placeholder');
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element)(placeholder).textContent).toBe('+3 · −1 · Loading…');
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element)(placeholder).querySelector('.codicon-modifier-spin')!.nextSibling!.textContent).toBe('Loading…');
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element | null)(view.items[2]!.fileDiff)!.textContent).toBe('binary · Loading…');
    // A collapsed file is not read, so it does not say it is loading.
    mount.setCollapsed('a.ts', true);
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element)(view.updates.at(-1)!.fileDiff).textContent).toBe('+3 · −1');
    mount.setCollapsed('a.ts', false);

    mount.setRow('a.ts', { note: 'x' });
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element | null)(view.updates.at(-1)!.fileDiff)).toBeNull();

    (view.options['onLineNumberClick'] as (props: unknown, context: unknown) => void)({ lineNumber: 4, annotationSide: 'deletions' }, { item: { id: 'b.ts' } });
    expect(onLine).toHaveBeenCalledWith('b.ts', 'old', 4);
  });

  it('asks what to read again after the layout that a set or collapsed row, or a layout change, queues', () => {
    const queued = new Map<number, () => void>();
    let id = 0;

    vi.stubGlobal('requestAnimationFrame', (run: () => void) => (queued.set(++id, run), id));
    vi.stubGlobal('cancelAnimationFrame', (one: number) => queued.delete(one));

    try {
      const { mount, view } = mounted();
      const order: string[] = [];
      const update = view.updateItem.bind(view);
      const flush = (): string[] => {
        const runs = [...queued.values()];

        queued.clear();
        runs.forEach((run) => run());
        return order.splice(0);
      };

      // As Pierre does: the row's new height is laid out in the next frame.
      view.updateItem = (item) => (requestAnimationFrame(() => order.push('layout')), update(item));
      mount.onWant(() => order.push('want'));

      mount.setCollapsed('a.ts', true);
      expect(flush()).toEqual(['layout', 'want']);
      mount.setRow('b.ts', { note: 'x' });
      expect(flush()).toEqual(['layout', 'want']);
      mount.set('split', false);
      expect(flush()).toEqual(['want']);
      // A frame asked for before, as by a scroll, waits for the layout too.
      view.scrollListener!();
      mount.setRow('b.ts', { note: 'y' });
      expect(flush()).toEqual(['layout', 'want']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('follows Pierre\'s row tops when navigating', () => {
    const { mount, view } = mounted();

    view.tops = new Map([['a.ts', 0], ['b.ts', 500], ['c.png', 900]]);
    view.scrollTop = 600;
    expect(mount.current()).toBe('b.ts');
    expect(mount.heightOf('b.ts')).toBe(400);
    expect(mount.heightOf('c.png')).toBe(2100);
    expect(mount.heightOf('nope')).toBeUndefined();

    mount.scrollToFile('c.png');
    mount.scrollToFile('nope');
    expect(view.scrolls).toEqual([{ type: 'item', id: 'c.png', align: 'start', behavior: 'instant' }]);
    expect(mount.linesFor(52 + 19 * 10)).toBe(10);

    mount.set('stacked', true);
    expect(view.options).toMatchObject({ diffStyle: 'unified', overflow: 'wrap' });
    mount.dispose();
    expect(view.cleaned).toBe(true);
  });

  it('names the file when its header is clicked away from the page\'s controls', () => {
    const { view, onHeader, host, mount } = mounted();
    const element = document.createElement('div');
    const header = document.createElement('div');
    const button = document.createElement('button');
    const body = document.createElement('div');

    header.setAttribute('data-diffs-header', 'default');
    header.append(button);
    element.append(header, body);
    host.append(element);
    view.rendered = [{ id: 'b.ts', element }];

    header.click();
    button.click();
    body.click();
    expect(onHeader.mock.calls).toEqual([['b.ts']]);
    expect((view.options['renderHeaderPrefix'] as (diff: unknown) => Element | null)(view.items[1]!.fileDiff)!.textContent).toBe('prefix b.ts');

    mount.dispose();
    header.click();
    expect(onHeader).toHaveBeenCalledTimes(1);
  });

  it('returns no visible range with no height and cuts it when taller than the window', () => {
    const host = document.createElement('div');
    const { mount, view } = mounted(undefined, host);

    view.tops = new Map([['a.ts', 0], ['b.ts', 500], ['c.png', 900]]);
    // Not laid out yet: nothing is on screen, so nothing is read.
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 0 });
    expect(mount.visible()).toBeNull();
    // A host as tall as its content counts only what the window shows.
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 3000 });
    vi.stubGlobal('innerHeight', 400);
    expect(mount.visible()).toEqual({ first: 0, last: 0 });
    vi.unstubAllGlobals();
  });

  it("tints changed lines with the theme's line backgrounds, solid, at Pierre's share", () => {
    const { view } = mounted();
    const css = String(view.options['unsafeCSS']);

    // Pierre mixes 12 to 20 percent of a solid color into a line: 2026 Dark's line colors are 15 percent (0x26), 2026 Light's 20 (0x33).
    expect(css).toContain('--mix-light: 80%; --mix-dark: 85%;');
    expect(css).toContain('[data-line-type="change-addition"] { --diffs-diff-line-mix-target: rgb(from var(--vc-diff-added-line) r g b / 1); }');
    expect(css).toContain('[data-line-type="change-deletion"] { --diffs-diff-line-mix-target: rgb(from var(--vc-diff-deleted-line) r g b / 1); }');
    expect(css).toContain('--diffs-dark-bg: var(--vc-content)');
  });

  it('says why a collapsed file is large and how to read it in its header suffix', () => {
    const { mount, view } = mounted([row('a.ts'), row('package-lock.json', 'M', 5, 5), row('c.png', 'M', null, null)]);
    const suffix = (index: number) => (view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element)(view.updates.at(index)!.fileDiff).textContent;

    mount.setCollapsed('package-lock.json', true);
    expect(suffix(-1)).toBe('+5 · −5 · generated');
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => HTMLElement)(view.updates.at(-1)!.fileDiff).dataset['tip']).toBe('A generated file. Expand the file to read its diff.');
    mount.setCollapsed('c.png', true);
    expect(suffix(-1)).toBe('binary');
    mount.setCollapsed('a.ts', true);
    expect(suffix(-1)).toBe('+3 · −1');
  });

  it("opens each moved block with a row that goes to its other end, and counts the moved lines in the file's header", () => {
    const onMove = vi.fn();
    const mount = mountChanges(document.createElement('div'), [row('b.ts'), row('c.ts')], { t, layout: 'split', wrap: false, loadSides: async () => null, onMove });
    const view = views.at(-1)!;
    const moves = [
      { side: 'additions' as const, start: 1, end: 3, to: { path: 'a.ts', start: 10, end: 12 } },
      { side: 'deletions' as const, start: 2, end: 2, to: { path: 'c.ts', start: 7, end: 7 } },
    ];

    mount.setRow('b.ts', { data: { path: 'b.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: null, partial: true, moves } });

    const item = view.updates.at(-1)!;
    const render = view.options['renderAnnotation'] as (annotation: { side: string; lineNumber: number }, diff: unknown) => HTMLElement | undefined;

    // Pierre draws an annotation under its line, so each row sits under the line before its block, line 0 being above the first hunk.
    expect(item.annotations).toEqual([
      { side: 'additions', lineNumber: 0 },
      { side: 'deletions', lineNumber: 1 },
    ]);
    expect(render({ side: 'additions', lineNumber: 0 }, item.fileDiff)!.textContent).toBe('Moved from a.ts:10–12');
    expect(render({ side: 'deletions', lineNumber: 1 }, item.fileDiff)!.textContent).toBe('Moved to c.ts:7');
    expect(render({ side: 'additions', lineNumber: 1 }, item.fileDiff)).toBeUndefined();
    render({ side: 'additions', lineNumber: 0 }, item.fileDiff)!.querySelector('button')!.click();
    expect(onMove).toHaveBeenCalledWith('a.ts', 10, 'deletions');
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element)(item.fileDiff).textContent).toBe('⇄ 4 moved');

    mount.setRow('c.ts', { data: { path: 'c.ts', status: 'M', patch: patch.replaceAll('b.ts', 'c.ts'), old: null, new: null, binary: false, tooLarge: null, partial: true } });
    expect(view.updates.at(-1)!.annotations).toBeUndefined();
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element | null)(view.updates.at(-1)!.fileDiff)).toBeNull();
  });

  it("says a formatting-only file's counts and that it is formatting only in its header", () => {
    const { mount, view } = mounted();

    mount.setRow('a.ts', { note: 'Only whitespace or blank lines change.', formatting: true });
    expect((view.options['renderHeaderFilenameSuffix'] as (diff: unknown) => Element)(view.updates.at(-1)!.fileDiff).textContent).toBe('+3 · −1 · Formatting only');
  });

  it('names each change\'s first line among a drawn diff\'s hunk starts', () => {
    const { mount, view } = mounted();

    expect(mount.hunkStarts('b.ts')).toEqual([]);
    mount.setRow('b.ts', { data: { path: 'b.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: null, partial: true } });
    expect(mount.hunkStarts('b.ts')).toEqual([{ line: 1, side: 'additions' }]);
    expect(mount.hunkStarts('nope')).toEqual([]);
    // Not drawn on screen: no line at the top.
    expect(mount.topLine('b.ts')).toBeNull();
    mount.scrollToLine('b.ts', 1, 'additions');
    mount.scrollToLine('nope', 1, 'additions');
    expect(view.scrolls).toEqual([{ type: 'line', id: 'b.ts', lineNumber: 1, side: 'additions', align: 'start', behavior: 'instant' }]);
  });

  it('passes host itemMetrics to CodeView and updates them when the host resizes across breakpoints', () => {
    const observers: Array<{ callback: ResizeObserverCallback; disconnected: boolean }> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;

    class FakeResizeObserver {
      readonly record: { callback: ResizeObserverCallback; disconnected: boolean };

      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, disconnected: false };
        observers.push(this.record);
      }

      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        this.record.disconnected = true;
      }
    }

    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    const host = document.createElement('div');

    document.body.append(host);

    try {
      const { mount, view } = mounted(undefined, host);
      const setOptions = vi.spyOn(view, 'setOptions');
      const observer = observers.at(-1)!;

      expect(view.options['itemMetrics']).toEqual({ lineHeight: 19, diffHeaderHeight: 43, spacing: 8 });

      // Resizing with unchanged metrics does not reconfigure CodeView.
      observer.callback([], {} as ResizeObserver);
      expect(setOptions).not.toHaveBeenCalled();

      // Crossing to narrow/phone metrics updates CodeView's itemMetrics while preserving layout and wrap.
      mount.set('stacked', true);
      setOptions.mockClear();
      host.style.setProperty('--diffs-line-height', '17px');
      observer.callback([], {} as ResizeObserver);
      expect(setOptions).toHaveBeenCalledTimes(1);
      expect(view.options).toMatchObject({ diffStyle: 'unified', overflow: 'wrap', itemMetrics: { lineHeight: 17, diffHeaderHeight: 41, spacing: 8 } });

      mount.dispose();
      expect(observer.disconnected).toBe(true);
    } finally {
      host.remove();
      vi.stubGlobal('ResizeObserver', OriginalResizeObserver);
    }
  });
});

describe('mountIntents', () => {
  const part = (path: string, patch: string | null): IntentPart => ({ path, patch, additions: 1, deletions: 1, at: 1, of: 3 });
  const intent = (id: number, title: string, risk: Intent['risk'], parts: IntentPart[]): Intent => ({ id, title, summary: `Why ${title}`, risk, blocks: parts.length, parts });

  it("draws every intent in one view, each heading with its summary and risk before its parts, a binary file's part as a note", () => {
    const lines: unknown[] = [];
    const mount = mountIntents(document.createElement('div'), [intent(1, 'Read states', 'high', [part('b.ts', patch), part('img.png', null)]), intent(2, 'Color links', 'low', [part('b.ts', patch)])], {
      t,
      layout: 'stacked',
      wrap: true,
      onLine: (...args) => lines.push(args),
    });
    const view = views.at(-1)!;
    const [heading, diff, binary, second] = view.items;
    const meta = (item: CodeViewDiffItem<undefined>) => (view.options['renderHeaderMetadata'] as (fileDiff: unknown) => HTMLElement | null)(item.fileDiff);

    expect(view.items.map((item) => item.id)).toEqual(['intent 1', 'intent 1 b.ts', 'intent 1 img.png', 'intent 2', 'intent 2 b.ts']);
    expect([heading!.fileDiff.name, kinds.get(heading!.fileDiff)?.kind, kinds.get(binary!.fileDiff)?.kind]).toEqual(['Read states', 'intent', 'note']);
    expect(heading!.fileDiff.additionLines.join('')).toContain('Why Read states');
    expect([meta(heading!)?.textContent, meta(second!)]).toEqual(['High', null]);

    (view.options['onLineNumberClick'] as (props: unknown, context: unknown) => void)({ lineNumber: 2 }, { item: diff });
    expect(lines).toEqual([['b.ts', 'new', 2]]);

    mount.scrollTo(2, 'b.ts');
    expect(view.scrolls.at(-1)).toMatchObject({ type: 'item', id: 'intent 2 b.ts' });
    mount.dispose();
    expect(view.cleaned).toBe(true);
  });
});
