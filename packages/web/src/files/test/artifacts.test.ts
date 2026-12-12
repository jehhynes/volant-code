import { describe, expect, it } from 'vitest';
import { renderArtifacts, artifactFileSpec } from '../artifacts.js';
import { h } from 'preact';
import { FileViewer, FileViews } from '../fileView.js';
import { Store } from '../../shell/store.js';
import { artifactUrl } from '../artifactFiles.js';
import { markdownBody } from '../../markdown/markdown.js';
import type { Markup } from '../../markdown/markdown.js';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import { html } from '../../test/html.js';
import { artifact as pageArtifact, showPane } from '../../test/pageFixtures.js';
import { OTHER, pageKey } from '../../test/pageKeys.js';

const artifact = (path: string, type: ArtifactView['type'], patch: Partial<ArtifactView> = {}): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: 'Rollout steps', ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt: 1_000, ...patch });
const parse = (markup: string): HTMLElement => {
  const root = document.createElement('div');

  root.innerHTML = markup;

  return root;
};
/** An open artifact as the file viewer draws it into a pane of its own. */
const drawArtifact = (one: ArtifactView, doc?: { html: Markup | null | undefined; text?: string | null }, now = 1500): string => {
  const pane = document.createElement('div');

  const views = new FileViews(new Store(), { loadDiff: async () => null, now: () => now }, { quote: () => {} }, { scope: () => null });

  showPane(document.createElement('div'), pane, h(FileViewer, { views, spec: artifactFileSpec(pageKey('key'), one, doc, null) }));
  return pane.innerHTML;
};

describe('artifacts', () => {

  it('shows an artifact\'s type, icon, title and age instead of its kind in the Artifacts tab', () => {
    const root = parse(html(renderArtifacts([artifact('chat/plan.pdf', 'file')], 1_000 + 4 * 60_000, () => {})));
    const open = root.querySelector('.artifact-open')!;

    expect(open.querySelector('.artifact-type.codicon-file-pdf')!.getAttribute('aria-label')).toBe('PDF');
    expect(open.querySelector('.artifact-title')!.textContent).toBe('Rollout steps');
    expect(open.querySelector('.artifact-age')!.textContent).toBe('4 min ago');
    expect(open.textContent).not.toContain('plan');
    expect(root.querySelector('.artifact-kind')).toBeNull();
  });

  it("lists the artifacts in More's order, the latest change or announcement first, the archived ones under Show more in the same order", () => {
    const MIN = 60_000;
    const list = [artifact('@1/a.md', 'markdown', { updatedAt: 1_000 }), artifact('@2/b.md', 'markdown', { updatedAt: 1_000 + MIN }), artifact('@3/c.md', 'markdown', { updatedAt: 1_000, announcedAt: 1_000 + 2 * MIN }), artifact('@4/d.md', 'markdown', { updatedAt: 500 }), artifact('@5/e.md', 'markdown', { updatedAt: 900 })];
    const root = parse(html(renderArtifacts(list, 1_000 + 5 * MIN, () => {}, new Set(['@4/d.md', '@5/e.md'])), '[data-action="archived-artifacts"]'));

    expect([...root.querySelectorAll<HTMLElement>('.artifact-list button')].map((one) => one.dataset['path'] ?? one.getAttribute('aria-label'))).toEqual(['@3/c.md', '@2/b.md', '@1/a.md', 'Show less, 2', '@5/e.md', '@4/d.md']);
    // The announced c is aged by its announcement.
    expect(root.querySelector('[data-path="@3/c.md"] .artifact-age')!.textContent).toBe('3 min ago');
  });

  it('lists the archived artifacts under a collapsed Archived row, which shows them once pressed', () => {
    const list = [artifact('@1/new.md', 'markdown'), artifact('@2/old.md', 'markdown'), artifact('@3/older.md', 'markdown')];
    const rows = (markup: string) => [...parse(markup).querySelectorAll<HTMLElement>('.artifact-list button')].map((one) => one.dataset['path'] ?? one.getAttribute('aria-label'));

    expect(rows(html(renderArtifacts(list, 1_000, () => {}, new Set(['@2/old.md', '@3/older.md']))))).toEqual(['@1/new.md', 'Show more, 2']);
    expect(rows(html(renderArtifacts(list, 1_000, () => {}, new Set(['@2/old.md', '@3/older.md'])), '[data-action="archived-artifacts"]'))).toEqual(['@1/new.md', 'Show less, 2', '@2/old.md', '@3/older.md']);
    expect(rows(html(renderArtifacts(list, 1_000, () => {})))).toEqual(['@1/new.md', '@2/old.md', '@3/older.md']);
  });

  it('opens a page artifact in a sandboxed frame with an opaque origin, and an SVG, which runs no script as a picture, and media in the page', () => {
    const page = drawArtifact(pageArtifact('chat/p.html', 'html', 'html'));
    const svg = drawArtifact(pageArtifact('chat/p.svg', 'image', 'svg'));

    expect(page).toContain('sandbox="allow-scripts"');
    expect(page).not.toContain('allow-same-origin');
    expect(page).toContain(`src="${artifactUrl(pageKey('key'), 'chat/p.html')}?v=1500"`);
    expect(svg).not.toContain('<iframe');
    expect(svg).toContain(`<img class="media" alt="chat/p.svg" src="${artifactUrl(pageKey('key'), 'chat/p.svg')}?v=1500"`);
    expect(drawArtifact(pageArtifact('chat/p.png', 'image', 'png'))).toContain('<img class="media"');
    expect(drawArtifact(pageArtifact('chat/v.mp4', 'video', 'mp4'))).toContain('<video');
    // Only a file of another kind is a download, in place of a preview.
    expect(drawArtifact(pageArtifact('chat/d.pdf', 'file', 'pdf'))).not.toContain('download');
    expect(drawArtifact(pageArtifact('chat/d.bin', 'file', 'bin'))).toContain('This kind of file cannot be shown here.');
    expect(drawArtifact(pageArtifact('chat/d.bin', 'file', 'bin'))).not.toContain('download');

    // The head: the type's icon, named, the title, when it changed and Open in new window, no kind and no Download; each version's file loads afresh.
    const head = document.createElement('div');

    head.innerHTML = drawArtifact({ ...pageArtifact('chat/v.mp4', 'video', 'mp4'), kind: 'demo', title: 'Demo' }, undefined, 1500 + 5 * 60_000);
    expect(head.querySelector('.artifact-head > .artifact-type.codicon-device-camera-video')!.getAttribute('aria-label')).toBe('Video');
    expect(head.querySelector('.artifact-head > .artifact-age')!.textContent).toBe('5 min ago');
    expect(head.querySelector('.artifact-head > .artifact-age')!.getAttribute('datetime')).toBe(new Date(1500).toISOString());
    expect(head.querySelector('.artifact-badge')).toBeNull();
    expect(head.querySelector('.artifact-head')!.textContent).not.toContain('demo');
    expect(head.querySelector('.artifact-head .artifact-title')!.textContent).toBe('Demo');
    expect(head.querySelector('.artifact-view')!.getAttribute('data-version')).toBe('1500');
    expect(head.querySelector('video')!.getAttribute('src')).toBe('/v1/conversation/artifact/key/chat/v.mp4?v=1500');
    expect(head.querySelector('a[title="Open in new window"]')!.getAttribute('target')).toBe('_blank');
    expect(head.querySelector('a[title="Open in new window"]')!.getAttribute('href')).toBe('/v1/conversation/artifact/key/chat/v.mp4?v=1500');
    expect(head.querySelector('.artifact-head a[download], .artifact-head [title="Download"]')).toBeNull();
    // Markdown, which the page draws itself, opens as drawn rather than as its source text.
    head.innerHTML = drawArtifact(pageArtifact('chat/a.md', 'markdown', 'md'));
    expect(head.querySelector('a[title="Open in new window"]')).toBeNull();
    expect(head.querySelector('button[data-action="artifact-window"]')).not.toBeNull();
    expect(artifactUrl(pageKey('k y'), 'chat/a b.md')).toBe('/v1/conversation/artifact/k%20y/chat/a%20b.md');
    expect(artifactUrl(pageKey('k y', OTHER), 'chat/a b.md')).toBe('https://laptop.example.ts.net/v1/conversation/artifact/k%20y/chat/a%20b.md');
    expect(markdownBody('---\ntitle: x\n---\n# Body')).toBe('# Body');
  });
});
