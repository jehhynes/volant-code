// The UI's text (docs/architecture.md § UI text): packages/shared/src/language/en holds it, one JSON file per feature, and messages.ts beside it
// is generated from those files, with each key's values as types.
//
//   npm run texts:sync              writes messages.ts
//   npm run texts:list [-- --kind error]   prints each key with its text and the code around each use, for whoever rewrites or translates it
//
// `npm run verify` and the pre-commit hook fail when messages.ts is out of date or a text breaks a rule `textProblems` checks.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript/ast';
import { parse } from './boundaries.mjs';

const FOLDER = 'packages/shared/src/language';
const GENERATED = `${FOLDER}/messages.ts`;

/** What a text is, the last part of its key (AGENTS.md § UI text keys). */
export const KINDS = ['label', 'menuHead', 'help', 'tip', 'placeholder', 'status', 'empty', 'note', 'error'];
const PLURAL = /_(zero|one|two|few|many|other)$/;
const PLACEHOLDER = /\{\{(\w+)\}\}/g;
export const LABEL_CHARS = 40;
/** The names a label may hold in capitals after its first word. */
const NAMES = ['Volant Code', 'VS Code', 'GitHub', 'Node.js'];
const CONTRACTION = /\b[a-z]+(?:n['’]t|['’](?:re|ve|ll|d|m))\b|\b(?:it|that|there|here|what|who|let|he|she)['’]s\b/i;

const baseOf = (key) => key.replace(PLURAL, '');
const kindOf = (key) => baseOf(key).split('.').at(-1);

/** Each key with its text, in file and key order: `<file>.<path>`, a plural form's with its suffix. */
export function readTexts(root) {
  const folder = join(root, FOLDER, 'en');
  const texts = new Map();

  if (!existsSync(folder)) return texts;

  const add = (path, value) => {
    if (typeof value === 'string') texts.set(path, value);
    else if (typeof value === 'object' && value !== null && !Array.isArray(value)) for (const [key, inner] of Object.entries(value)) add(`${path}.${key}`, inner);
    else throw new Error(`${FOLDER}/en: ${path} is not a text or an object of texts.`);
  };

  for (const file of readdirSync(folder).filter((name) => name.endsWith('.json')).sort()) add(file.slice(0, -'.json'.length), JSON.parse(readFileSync(join(folder, file), 'utf8')));
  return texts;
}

/** Each key without its plural suffix, with the names of its values. A plural takes `count`. */
function valuesByKey(texts) {
  const keys = new Map();

  for (const [key, text] of texts) {
    const names = keys.get(baseOf(key)) ?? new Set();

    if (PLURAL.test(key)) names.add('count');
    for (const [, name] of text.matchAll(PLACEHOLDER)) names.add(name);
    keys.set(baseOf(key), names);
  }

  return keys;
}

/** What messages.ts holds for `texts`. */
export function messagesFile(texts) {
  const type = (names) => (names.size === 0 ? 'null' : `{ ${[...names].sort().map((name) => `${name}: ${name === 'count' ? 'number' : 'string | number'}`).join('; ')} }`);

  return [
    '// Written by `npm run texts:sync` from en/*.json. Change the text there.',
    '',
    '/** The values each message takes, by its key; null for none. */',
    'export interface Messages {',
    ...[...valuesByKey(texts)].map(([key, names]) => `  ${JSON.stringify(key)}: ${type(names)};`),
    '}',
    '',
    '/** The English text by key, a plural form\'s with its suffix. */',
    'export const ENGLISH_MESSAGES: Readonly<Record<string, string>> = {',
    ...[...texts].map(([key, text]) => `  ${JSON.stringify(key)}: ${JSON.stringify(text)},`),
    '};',
    '',
  ].join('\n');
}

/** The production source files under `root`, by path, with their lines, but for the generated file. */
function sources(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;

      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'coverage', 'test'].includes(entry.name)) walk(path);
      } else if (/\.tsx?$/.test(entry.name) && path !== GENERATED) files.push({ path, lines: readFileSync(join(root, path), 'utf8').split(/\r?\n/) });
    }
  };

  for (const group of ['packages', 'plugins', 'apps', 'extensions']) if (existsSync(join(root, group))) walk(group);
  return files;
}

/**
 * Each key's uses in the code, by key without its plural suffix: the file, and the line from 0. A use is a string that is the whole key. Only a
 * file that holds a key's text is parsed, which tells its strings from its comments.
 */
function usesByKey(texts, files) {
  const uses = new Map([...valuesByKey(texts).keys()].map((key) => [key, []]));

  for (const file of files) {
    const text = file.lines.join('\n');

    if (![...text.matchAll(/'([\w.]+)'/g)].some(([, key]) => uses.has(key))) continue;

    const visit = (node) => {
      if (ts.isStringLiteral(node)) uses.get(node.text)?.push({ file, line: text.slice(0, node.end).split('\n').length - 1 });
      node.forEachChild(visit);
    };

    visit(parse(file.path, text));
  }

  return uses;
}

/** Whether a label writes a word after its first with a capital, names and abbreviations aside. */
function titleCase(text) {
  const words = NAMES.reduce((rest, name) => rest.replaceAll(name, ''), text).trim().split(/\s+/).slice(1);

  return words.some((word) => /^[A-Z][a-z]/.test(word));
}

/** Why `text` breaks a rule of its kind, or null. */
function wordingProblem(kind, text) {
  if (text.trim() === '') return 'is empty';
  if (/[{}]/.test(text.replace(PLACEHOLDER, ''))) return 'holds a brace outside a value, which is written {{name}} with no spaces';
  if (CONTRACTION.test(text)) return 'holds a contraction';
  if (kind !== 'label') return null;
  if (/[^.]\.$/.test(text)) return 'is a label that ends with a period';
  if (text.length > LABEL_CHARS) return `is a label longer than ${LABEL_CHARS} characters`;
  return titleCase(text) ? 'is a label that is not in sentence case' : null;
}

/** The problems in `root`'s text files, one line each. */
export function textProblems(root) {
  const texts = readTexts(root);
  const problems = [];

  if (texts.size === 0) return problems;

  for (const [key, text] of texts) {
    const why = !key.split('.').every((part) => /^[a-z][A-Za-z0-9]*$/.test(part.replace(PLURAL, ''))) || !KINDS.includes(kindOf(key))
      ? `does not end in a kind (${KINDS.join(', ')})`
      : PLURAL.test(key) && !texts.has(`${baseOf(key)}_other`)
        ? 'is a plural form with no _other'
        : wordingProblem(kindOf(key), text);

    if (why !== null) problems.push(`${key} ${why}: ${JSON.stringify(text)}`);
  }

  for (const [key, uses] of usesByKey(texts, sources(root))) if (uses.length === 0) problems.push(`${key} is used nowhere in the code: remove it, or write it whole in single quotes where it is used`);

  const generated = join(root, GENERATED);

  if (!existsSync(generated) || readFileSync(generated, 'utf8').replaceAll('\r\n', '\n') !== messagesFile(texts)) problems.push(`${GENERATED} is out of date: run npm run texts:sync`);
  return problems;
}

/** Ends the process when the text files have a problem. */
export function checkTexts(root, step) {
  const problems = textProblems(root);

  if (problems.length > 0) {
    console.error(`${step}: UI text in ${FOLDER}/en:\n${problems.join('\n')}`);
    process.exit(1);
  }
}

/**
 * Each key, of `kind` alone when given, with its text and the lines around each use.
 * @param {string} root
 * @param {string} [kind]
 */
export function listTexts(root, kind) {
  const texts = readTexts(root);
  const out = [];

  for (const [key, uses] of usesByKey(texts, sources(root))) {
    if (kind !== undefined && kindOf(key) !== kind) continue;
    out.push(key);
    for (const [form, text] of texts) if (baseOf(form) === key) out.push(`  ${JSON.stringify(text)}`);
    for (const { file, line } of uses) {
      const from = Math.max(0, line - 3);

      out.push(`  ${file.path}:${line + 1}`, ...file.lines.slice(from, line + 4).map((one, at) => `    ${from + at === line ? '>' : ' '} ${one}`));
    }
    out.push('');
  }

  return out.join('\n');
}

if (import.meta.main) {
  const [command, flag, kind] = process.argv.slice(2);

  if (command === 'sync') writeFileSync(join(process.cwd(), GENERATED), messagesFile(readTexts(process.cwd())));
  else if (command === 'list' && (flag === undefined || (flag === '--kind' && KINDS.includes(kind)))) console.log(listTexts(process.cwd(), kind));
  else {
    console.error(`Usage: node tools/texts.mjs sync | list [--kind <${KINDS.join('|')}>]`);
    process.exit(1);
  }
}
