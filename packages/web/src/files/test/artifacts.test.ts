import { describe, expect, it } from 'vitest';
import { artifactFileSpec } from '../artifacts.js';
import { h } from 'preact';
import { FileViewer, FileViews } from '../fileView.js';
import { Store } from '../../shell/store.js';
import { artifactUrl } from '../artifactFiles.js';
import { markdownBody } from '../../markdown/markdown.js';
import type { Markup } from '../../markdown/markdown.js';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import { artifact as pageArtifact, showPane } from '../../test/pageFixtures.js';
import { OTHER, pageKey } from '../../test/pageKeys.js';

const artifact = (path: string, type: ArtifactView['type'], patch: Partial<ArtifactView> = {}): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: 'Rollout steps', ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt: 1_000, ...patch });
/** An open artifact as the file viewer draws it into a pane of its own. */
const drawArtifact = (one: ArtifactView, doc?: { html: Markup | null | undefined; text?: string | null }, now = 1500): string => {
  const pane = document.createElement('div');

  const views = new FileViews(new Store(), { loadDiff: async () => null, now: () => now }, { quote: () => {} }, { scope: () => null });

  showPane(document.createElement('div'), pane, h(FileViewer, { views, spec: artifactFileSpec(pageKey('key'), one, doc, null) }));
  return pane.innerHTML;
};

describe('artifacts', () => {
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
    expect(drawArtifact(pageArtifact('chat/d.bin', 'file', 'bin'))).toContain('This file cannot be shown here.');
    expect(drawArtifact(pageArtifact('chat/d.bin', 'file', 'bin'))).not.toContain('download');

    // The head: the type's icon, named, the title, when it changed and Open in new window, no kind and no Download; each version's file loads afresh.
    const head = document.createElement('div');

    head.innerHTML = drawArtifact({ ...pageArtifact('chat/v.mp4', 'video', 'mp4'), kind: 'demo', title: 'Demo' }, undefined, 1500 + 5 * 60_000);
    expect(head.querySelector('.artifact-head > .artifact-type')!.getAttribute('aria-label')).toBe('Video');
    expect(head.querySelector('.artifact-head > .artifact-age')!.textContent).toBe('5 min ago');
    expect(head.querySelector('.artifact-head > .artifact-age')!.getAttribute('datetime')).toBe(new Date(1500).toISOString());
    expect(head.querySelector('.artifact-badge')).toBeNull();
    expect(head.querySelector('.artifact-head')!.textContent).not.toContain('demo');
    expect(head.querySelector('.artifact-head .artifact-title')!.textContent).toBe('Demo');
    expect(head.querySelector('.artifact-view')!.getAttribute('data-version')).toBe('1500');
    expect(head.querySelector('video')!.getAttribute('src')).toBe('/v1/conversation/artifact/key/chat/v.mp4?v=1500');
    expect(head.querySelector('a[data-tip="Open in new window"]')!.getAttribute('target')).toBe('_blank');
    expect(head.querySelector('a[data-tip="Open in new window"]')!.getAttribute('href')).toBe('/v1/conversation/artifact/key/chat/v.mp4?v=1500');
    expect(head.querySelector('.artifact-head a[download], .artifact-head [data-tip="Download"]')).toBeNull();
    // Markdown, which the page draws itself, opens as drawn rather than as its source text.
    head.innerHTML = drawArtifact(pageArtifact('chat/a.md', 'markdown', 'md'));
    expect(head.querySelector('a[data-tip="Open in new window"]')).toBeNull();
    expect(head.querySelector('button[data-action="artifact-window"]')).not.toBeNull();
    expect(artifactUrl(pageKey('k y'), 'chat/a b.md')).toBe('/v1/conversation/artifact/k%20y/chat/a%20b.md');
    expect(artifactUrl(pageKey('k y', OTHER), 'chat/a b.md')).toBe('https://laptop.example.ts.net/v1/conversation/artifact/k%20y/chat/a%20b.md');
    expect(markdownBody('---\ntitle: x\n---\n# Body')).toBe('# Body');
  });
});
