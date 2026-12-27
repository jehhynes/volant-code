import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LABEL_CHARS, listTexts, messagesFile, readTexts, textProblems } from '../texts.mjs';

let root: string;

const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
/** The problems of `texts`, the log's file, whose keys the code uses, but for `unused`, with messages.ts written from it. */
const problems = (texts: object, unused: string[] = []): string[] => {
  write('packages/shared/src/language/en/log.json', JSON.stringify(texts));

  const read = readTexts(root);
  const keys = [...read.keys()].map((key) => key.replace(/_(one|other)$/, '')).filter((key) => !unused.includes(key));

  write('packages/web/src/log.tsx', keys.map((key) => `t('${key}');`).join('\n'));
  write('packages/shared/src/language/messages.ts', messagesFile(read));
  return textProblems(root);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'texts-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('textProblems', () => {
  it('passes texts that follow the rules, and a repository with none', () => {
    expect(textProblems(root)).toEqual([]);
    expect(problems({ pause: { label: 'Pause' }, open: { label: 'Open in VS Code…' }, lines: { status_one: '{{count}} line', status_other: '{{count}} lines' }, read: { error: "The log's file is gone." } })).toEqual([]);
  });

  it.each([
    ['a key that ends in no kind', { pause: { text: 'Pause' } }, 'log.pause.text does not end in a kind'],
    ['a plural without _other', { lines: { status_one: '1 line' } }, 'log.lines.status_one is a plural form with no _other'],
    ['a contraction', { read: { error: 'The log can’t be read.' } }, 'log.read.error holds a contraction'],
    ['a label with a final period', { pause: { label: 'Pause it.' } }, 'log.pause.label is a label that ends with a period'],
    ['a label in title case', { wrap: { label: 'Wrap Long Lines' } }, 'log.wrap.label is a label that is not in sentence case'],
    ['a long label', { wrap: { label: 'w'.repeat(LABEL_CHARS + 1) } }, 'log.wrap.label is a label longer than'],
    ['a value with spaces in its braces', { read: { error: 'The log is gone: {{ why }}' } }, 'log.read.error holds a brace outside a value'],
    ['an empty text', { wrap: { label: '' } }, 'log.wrap.label is empty'],
  ])('refuses %s', (_name, texts, problem) => {
    expect(problems(texts)).toEqual([expect.stringContaining(problem)]);
  });

  it('counts no use in a comment', () => {
    problems({ pause: { label: 'Pause' } });
    write('packages/web/src/log.tsx', "// Replaced t('log.pause.label') with a menu.\n/**\n * As 'log.pause.label' says.\n */\nstart(); // t('log.pause.label')\nconst bar = <p>{/* <b>{t('log.pause.label')}</b> */}</p>;\n");
    expect(textProblems(root)).toEqual([expect.stringContaining('log.pause.label is used nowhere')]);
    write('packages/web/src/log.tsx', "/* until the read ends */ open('https://example.com', t('log.pause.label'));");
    expect(textProblems(root)).toEqual([]);
  });

  it('refuses a key the code does not use, and a messages.ts that is out of date', () => {
    expect(problems({ pause: { label: 'Pause' } }, ['log.pause.label'])).toEqual([expect.stringContaining('log.pause.label is used nowhere')]);
    problems({ pause: { label: 'Pause' } });
    write('packages/shared/src/language/en/log.json', JSON.stringify({ pause: { label: 'Hold' } }));
    expect(textProblems(root)).toEqual([expect.stringContaining('messages.ts is out of date')]);
  });
});

describe('messagesFile', () => {
  it("types each key's values, a plural's forms as one key", () => {
    problems({ lines: { status_one: 'One line of {{file}}', status_other: '{{count}} lines of {{file}}' }, pause: { label: 'Pause' } });

    const file = messagesFile(readTexts(root));

    expect(file).toContain('  "log.lines.status": { count: number; file: string | number };');
    expect(file).toContain('  "log.pause.label": null;');
    expect(file).toContain('  "log.lines.status_one": "One line of {{file}}",');
  });
});

describe('listTexts', () => {
  it('shows each key with its text and the code around its use, of one kind when asked', () => {
    problems({ pause: { label: 'Pause' }, read: { error: 'The log is gone.' } });
    write('packages/web/src/log.tsx', "if (paused)\n  show(t('log.read.error'));\nt('log.pause.label');");

    const errors = listTexts(root, 'error');

    expect(errors).toContain('log.read.error\n  "The log is gone."\n  packages/web/src/log.tsx:2\n      if (paused)\n    >   show(');
    expect(errors).not.toContain('"Pause"');
    expect(listTexts(root)).toContain('"Pause"');
  });
});
