import { describe, expect, it } from 'vitest';
import { artifactMime } from '../artifactFiles.js';

describe('artifactMime', () => {
  it('serves HTML, SVG and unknown files in the sandbox, and text, data, code and fonts under their own types without it', () => {
    expect(artifactMime('chat/page.html')).toEqual({ mime: 'text/html; charset=utf-8', sandboxed: true });
    expect(artifactMime('chat/page/pic.svg')).toEqual({ mime: 'image/svg+xml', sandboxed: true });
    expect(artifactMime('chat/notes.md')).toMatchObject({ sandboxed: false });
    // Text, data and code are plain text, which a new window shows; an unknown file stays a sandboxed download.
    expect(artifactMime('chat/run.log')).toEqual({ mime: 'text/plain; charset=utf-8', sandboxed: false });
    expect(artifactMime('chat/blob.bin')).toEqual({ mime: 'application/octet-stream', sandboxed: true });
    expect(artifactMime('chat/report/my shot #1 (é).png')).toMatchObject({ mime: 'image/png' });
    // A font runs nothing, so it goes out under its font type with no sandbox.
    expect(['ttf', 'OTF', 'woff', 'woff2'].map((ext) => artifactMime(`chat/page/icons.${ext}`))).toEqual(['font/ttf', 'font/otf', 'font/woff', 'font/woff2'].map((mime) => ({ mime, sandboxed: false })));
  });
});
