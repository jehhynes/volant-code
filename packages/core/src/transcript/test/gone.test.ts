import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { transcriptGone } from '../gone.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('calls a transcript gone when its file, or its own folder with it, was deleted, but not while the folder of them all cannot be read', () => {
  const root = join(mkdtempSync(join(tmpdir(), 'volant-gone-')), 'projects');
  const path = join(root, 'widgets', 'a.jsonl');

  dirs.push(join(root, '..'));
  expect(transcriptGone(path, root)).toBe(false);
  mkdirSync(join(root, 'widgets'), { recursive: true });
  writeFileSync(path, '');
  expect(transcriptGone(path, root)).toBe(false);
  rmSync(path);
  expect(transcriptGone(path, root)).toBe(true);
  rmSync(join(root, 'widgets'), { recursive: true });
  expect(transcriptGone(path, root)).toBe(true);
});
