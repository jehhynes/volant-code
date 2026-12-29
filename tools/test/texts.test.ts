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
  write('packages/shared/src/language/en/log.json', JSON.stringify(texts, null, 2));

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
    expect(problems({ 'log.pause.label': 'Pause', 'log.open.label': 'Open in VS Code…', 'log.lines.status_one': '{{count}} line', 'log.lines.status_other': '{{count}} lines', 'log.read.error': "The log's file is gone." })).toEqual([]);
  });

  it.each([
    ['a key that ends in no kind', { 'log.pause.text': 'Pause' }, 'log.pause.text does not end in a kind'],
    ['a plural without _other', { 'log.lines.status_one': '1 line' }, 'log.lines.status_one is a plural form with no _other'],
    ['a contraction', { 'log.read.error': 'The log can’t be read.' }, 'log.read.error holds a contraction'],
    ['a label with a final period', { 'log.pause.label': 'Pause it.' }, 'log.pause.label is a label that ends with a period'],
    ['a label in title case', { 'log.wrap.label': 'Wrap Long Lines' }, 'log.wrap.label is a label that is not in sentence case'],
    ['a long label', { 'log.wrap.label': 'w'.repeat(LABEL_CHARS + 1) }, 'log.wrap.label is a label longer than'],
    ['a value with spaces in its braces', { 'log.read.error': 'The log is gone: {{ why }}' }, 'log.read.error holds a brace outside a value'],
    ['an empty text', { 'log.wrap.label': '' }, 'log.wrap.label is empty'],
  ])('refuses %s', (_name, texts, problem) => {
    expect(problems(texts)).toEqual([expect.stringContaining(problem)]);
  });

  it("counts the start screen's keys, which the build puts in the page", () => {
    problems({ 'log.pause.label': 'Pause' }, ['log.pause.label']);
    write('packages/web/assets.mjs', "const START_TEXTS = { pause: 'log.pause.label' };");
    expect(textProblems(root)).toEqual([]);
  });

  it('counts no use in a comment', () => {
    problems({ 'log.pause.label': 'Pause' });
    write('packages/web/src/log.tsx', "// Replaced t('log.pause.label') with a menu.\n/**\n * As 'log.pause.label' says.\n */\nstart(); // t('log.pause.label')\nconst bar = <p>{/* <b>{t('log.pause.label')}</b> */}</p>;\n");
    expect(textProblems(root)).toEqual([expect.stringContaining('log.pause.label is used nowhere')]);
    write('packages/web/src/log.tsx', "/* until the read ends */ open('https://example.com', t('log.pause.label'));");
    expect(textProblems(root)).toEqual([]);
  });

  it('refuses a key the code does not use, and a messages.ts that is out of date', () => {
    expect(problems({ 'log.pause.label': 'Pause' }, ['log.pause.label'])).toEqual([expect.stringContaining('log.pause.label is used nowhere')]);
    problems({ 'log.pause.label': 'Pause' });
    // A new wording leaves the types as they are; a new value changes them.
    write('packages/shared/src/language/en/log.json', JSON.stringify({ 'log.pause.label': 'Hold' }, null, 2));
    expect(textProblems(root)).toEqual([]);
    write('packages/shared/src/language/en/log.json', JSON.stringify({ 'log.pause.label': 'Hold {{file}}' }, null, 2));
    expect(textProblems(root)).toEqual([expect.stringContaining('messages.ts is out of date')]);
  });
});

describe('declared fields', () => {
  it('refuses text written in a field the server sends, and passes a key and other text', () => {
    problems({ 'log.pause.label': 'Pause' });
    write('packages/codex/src/settings.ts', "const a = { key: 'path', type: 'text', label: 'Path' };\nconst b = { key: 'mode', type: 'select', label: english.t('log.pause.label'), default: 'Auto' };\nconst d = { key: 'speed', type: 'select', label: english.t('log.pause.label'), optionLabels: { fast: 'Fast' } };\nconst c = { label: 'Codex', icon: 'x' };\n");
    expect(textProblems(root)).toEqual([expect.stringContaining("packages/codex/src/settings.ts:1 writes a field's label in code"), expect.stringContaining("packages/codex/src/settings.ts:3 writes a field's option fast in code")]);
  });
});

describe('History entries', () => {
  it('refuses an entry text written in code, in a choice too, and passes a key and a value', () => {
    problems({ 'log.pause.label': 'Pause' });
    write('packages/domain/src/transitions/triage.ts', "const a = { icon: 'x', text: 'Triage failed' };\nconst b = { icon: 'x', text: on ? english.t('log.pause.label') : `Chose ${name}` };\nconst c = { icon: 'x', text: english.t('log.pause.label') };\nconst d = { text: '' };\n");
    expect(textProblems(root)).toEqual([expect.stringContaining('triage.ts:1 writes a History'), expect.stringContaining('triage.ts:2 writes a History')]);
  });
});

describe('readTexts', () => {
  it("refuses a key of another file, a nested text and a key written twice", () => {
    const refused = (text: string): void => {
      write('packages/shared/src/language/en/log.json', text);
      expect(() => readTexts(root)).toThrow('language/en/log.json');
    };

    refused('{\n  "common.done.label": "Done"\n}');
    refused('{\n  "log.pause": {\n    "label": "Pause"\n  }\n}');
    refused('{\n  "log.pause.label": "Pause",\n  "log.pause.label": "Hold"\n}');
  });
});

describe('messagesFile', () => {
  it("types each key's values, a plural's forms as one key", () => {
    problems({ 'log.lines.status_one': 'One line of {{file}}', 'log.lines.status_other': '{{count}} lines of {{file}}', 'log.pause.label': 'Pause' });

    const file = messagesFile(readTexts(root));

    expect(file).toContain("  'log.lines.status': { count: number; file: string | number };");
    expect(file).toContain("  'log.pause.label': null;");
    expect(file).toContain("import log from './en/log.json' with { type: 'json' };");
  });
});

describe('listTexts', () => {
  it('shows each key with its text and the code around its use, of one kind when asked', () => {
    problems({ 'log.pause.label': 'Pause', 'log.read.error': 'The log is gone.' });
    write('packages/web/src/log.tsx', "if (paused)\n  show(t('log.read.error'));\nt('log.pause.label');");

    const errors = listTexts(root, 'error');

    expect(errors).toContain('log.read.error\n  "The log is gone."\n  packages/web/src/log.tsx:2\n      if (paused)\n    >   show(');
    expect(errors).not.toContain('"Pause"');
    expect(listTexts(root)).toContain('"Pause"');
  });
});
