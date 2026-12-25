import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { siteContentProblems } from '../site-content.mjs';

let root: string;

function repo(files: Record<string, string>) {
  root = mkdtempSync(join(tmpdir(), 'site-content-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return siteContentProblems(root);
}

afterEach(() => rmSync(root, { recursive: true, force: true }));

const sound = {
  'docs/guide/README.md': '# Guide\n\n- [Start](start.md)\n- [Use](use.md)\n',
  'docs/guide/start.md': '# Start\n\nSee [Use](use.md#first), [the code](../../tools/a.mjs), [a folder](../../tools/) and <https://example.com>.\n',
  'docs/guide/use.md': '# Use\n\n```md\n[not a link](missing.md)\n```\n',
  'docs/site/home.md': '# Home\n\n![Shot](../images/shot.png "Title") [Start](../guide/start.md) [Feature](features/one.md) [Mail](mailto:a@example.com)\n',
  'docs/site/features/one.md': '# One\n\n[Home](../home.md) [Top](#one)\n',
  'docs/images/shot.png': '',
  'tools/a.mjs': '',
};

describe('siteContentProblems', () => {
  it('passes pages that are listed once and whose links and pictures name files', () => {
    expect(repo(sound)).toEqual([]);
  });

  it('passes a checkout without the folders', () => {
    expect(repo({ 'README.md': '' })).toEqual([]);
  });

  it('names a guide page the contents page leaves out or lists twice', () => {
    expect(repo({ ...sound, 'docs/guide/README.md': '- [Start](start.md)\n- [Again](start.md#top)\n\nSee [Use](use.md).\n<!--\n- [Use](use.md)\n-->\n```md\n- [Use](use.md)\n```\n' })).toEqual([
      'docs/guide/start.md: listed 2 times in docs/guide/README.md; list it once',
      'docs/guide/use.md: listed 0 times in docs/guide/README.md; list it once',
    ]);
  });

  it('names a link and a picture with no file, in the guide and the site pages', () => {
    expect(repo({
      ...sound,
      'docs/guide/use.md': '# Use\n\n[Gone](gone.md#part)\n',
      'docs/site/features/one.md': '# One\n\n![Shot](../../images/none.png)\n',
    })).toEqual([
      'docs/guide/use.md: gone.md#part names no file',
      'docs/site/features/one.md: ../../images/none.png names no file',
    ]);
  });
});
