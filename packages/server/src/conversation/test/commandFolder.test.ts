import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { commandsOf, folderCommands, promptDescription } from '../commandFolder.js';

/** A temporary folder holding `files`, by path. */
function folderOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'commands-'));

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
}

describe('a command folder', () => {
  it('lists its prompt files by name, a SKILL.md before the file of its name, and leaves out every other file', async () => {
    const root = folderOf({
      'fix-bug.md': '# Fix a bug\n',
      'review/SKILL.md': '---\nname: review\ndescription: Review a change.\n---\n# Other\n',
      'review.md': '# Not this one\n',
      'README.md': '# About\n',
      'notes.txt': 'x',
      'scripts/run.mjs': '',
      'ship.md': '# Ship\n',
      'ship/notes.txt': 'x',
      'a b.md': '# Spaced\n',
    });

    expect(await folderCommands(root)).toEqual([
      { name: 'fix-bug', description: 'Fix a bug', file: join(root, 'fix-bug.md') },
      { name: 'review', description: 'Review a change.', file: join(root, 'review', 'SKILL.md') },
      { name: 'ship', description: 'Ship', file: join(root, 'ship.md') },
    ]);
  });

  it.each([
    ['a quoted description', '---\ndescription: "Say: hi"\n---\n', 'Say: hi'],
    ['Windows line ends', '---\r\ndescription: Say hi\r\n---\r\n# No\r\n', 'Say hi'],
    ['a heading without a description', '---\nname: x\n---\nText\n\n## Small\n# Large\n', 'Large'],
    ['neither', 'Do it.\n', ''],
  ])('describes a file by %s', (_name, text, description) => {
    expect(promptDescription(text)).toBe(description);
  });

  it('keeps the first folder of one name, and the others when a folder cannot be read', async () => {
    const repository = folderOf({ 'ship.md': '# Ship here\n' });
    const project = folderOf({ 'ship.md': '# Ship anywhere\n', 'plan.md': '# Plan\n' });
    const missing = join(project, 'missing');
    const unread = vi.fn();

    expect((await commandsOf([repository, missing, project], unread)).map(({ name, description }) => [name, description])).toEqual([
      ['ship', 'Ship here'],
      ['plan', 'Plan'],
    ]);
    expect(unread.mock.calls.map(([folder]) => folder as string)).toEqual([missing]);
  });
});
