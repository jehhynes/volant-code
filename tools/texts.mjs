// The UI's text (docs/architecture.md § UI text): packages/shared/src/language/en holds it, one JSON file per feature, and messages.ts beside it
// is generated from those files: each key's values as types, so a new wording alone does not change it.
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
/** Names the start screen's keys, whose text the build puts in the page's HTML. */
const ASSETS = 'packages/web/assets.mjs';
const GENERATED = `${FOLDER}/messages.ts`;

/** What a text is, the last part of its key (AGENTS.md § UI text keys). */
export const KINDS = ['label', 'menuHead', 'help', 'tip', 'placeholder', 'status', 'empty', 'note', 'question', 'error', 'event'];
const PLURAL = /_(zero|one|two|few|many|other)$/;
const PLACEHOLDER = /\{\{(\w+)\}\}/g;
export const LABEL_CHARS = 40;
/** The names a label may hold in capitals after its first word. */
const NAMES = ['Volant Code', 'VS Code', 'GitHub', 'Node.js', 'Code Mode', 'Tailscale', 'Browse', 'History', 'Models and harnesses', 'Your environments', 'Program Files', '2026 Light', '2026 Dark'];
const CONTRACTION = /\b[a-z]+(?:n['’]t|['’](?:re|ve|ll|d|m))\b|\b(?:it|that|there|here|what|who|let|he|she)['’]s\b/i;

const baseOf = (key) => key.replace(PLURAL, '');
const kindOf = (key) => baseOf(key).split('.').at(-1);

/** Each key with its text, in file and key order; a plural form's with its suffix. */
export function readTexts(root) {
  const folder = join(root, FOLDER, 'en');
  const texts = new Map();

  if (!existsSync(folder)) return texts;

  for (const file of readdirSync(folder).filter((name) => name.endsWith('.json')).sort()) {
    const source = readFileSync(join(folder, file), 'utf8');
    const entries = Object.entries(JSON.parse(source));
    const wrong = entries.find(([key, text]) => typeof text !== 'string' || !key.startsWith(`${file.slice(0, -'.json'.length)}.`));

    if (wrong !== undefined) throw new Error(`${FOLDER}/en/${file}: ${wrong[0]} is not a text whose key starts with the file's name.`);
    // JSON keeps the last of two equal keys without a word, as a merge can leave them.
    if (entries.length !== [...source.matchAll(/^\s*"[\w.]+":/gm)].length) throw new Error(`${FOLDER}/en/${file}: write each key once, on a line of its own.`);
    for (const [key, text] of entries) texts.set(key, text);
  }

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

/** What messages.ts holds for `texts`: each key's values as types, and the files put together. */
export function messagesFile(texts) {
  const type = (names) => (names.size === 0 ? 'null' : `{ ${[...names].sort().map((name) => `${name}: ${name === 'count' ? 'number' : 'string | number'}`).join('; ')} }`);
  const files = [...new Set([...texts.keys()].map((key) => key.split('.')[0]))];

  return [
    '// Written by `npm run texts:sync` from en/*.json. Change the text there.',
    ...files.map((file) => `import ${file} from './en/${file}.json' with { type: 'json' };`),
    '',
    '/** The values each message takes, by its key; null for none. */',
    'export interface Messages {',
    ...[...valuesByKey(texts)].map(([key, names]) => `  '${key}': ${type(names)};`),
    '}',
    '',
    "/** The English text by key, a plural form's with its suffix. */",
    `export const ENGLISH_MESSAGES: Readonly<Record<string, string>> = { ${files.map((file) => `...${file}`).join(', ')} };`,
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
  if (existsSync(join(root, ASSETS))) files.push({ path: ASSETS, lines: readFileSync(join(root, ASSETS), 'utf8').split(/\r?\n/) });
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

/** The files outside the page that declare settings fields the server sends as finished text: their texts come from `english.t(...)`. Volant Code's own section fields hold keys, which their type checks. */
const FIELD_FILES = ['packages/domain/src/harnesses/harness.ts', 'packages/claude/src/settings.ts', 'packages/codex/src/settings.ts', 'packages/antigravity/src/settings.ts', 'packages/github/src/config.ts'];

/** The files that word History's entries: their texts come from `english.t(...)`. */
const HISTORY_FILES = [...['approval', 'assignmentHistory', 'commandHistory', 'facts', 'operatorActions', 'serverHistory', 'sessionHistory', 'triage'].map((name) => `packages/domain/src/transitions/${name}.ts`), 'packages/domain/src/reports/reports.ts', 'packages/server/src/read-model/history.ts'];

/** Whether `node` is a text written in code, or a choice (`a ? 'b' : c`) with one. */
function isLiteral(node) {
  if (ts.isConditionalExpression(node)) return isLiteral(node.whenTrue) || isLiteral(node.whenFalse);
  return (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && /\p{L}{2}/u.test(ts.isTemplateExpression(node) ? [node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join(' ') : node.text);
}

/** Each entry's `text` written in the code of a History file. */
function historyLiterals(file) {
  const text = file.lines.join('\n');
  const found = [];
  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && node.name.text === 'text' && isLiteral(node.initializer)) found.push(`${file.path}:${text.slice(0, node.end).split('\n').length} writes a History entry's text in code: put it in ${FOLDER}/en and give it with english.t(<key>)`);
    node.forEachChild(visit);
  };

  visit(parse(file.path, text));
  return found;
}

/** Each text written in the code of a declared field in `file`: an object with a `key` and a `type`. */
function fieldLiterals(file) {
  const text = file.lines.join('\n');
  const found = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const given = new Map(node.properties.filter(ts.isPropertyAssignment).map((one) => [one.name.text, one.initializer]));

      if (given.has('key') && given.has('type')) {
        const options = given.get('optionLabels');

        if (options !== undefined && ts.isObjectLiteralExpression(options)) {
          for (const one of options.properties.filter(ts.isPropertyAssignment)) given.set(`option ${one.name.text}`, one.initializer);
        }
        for (const name of [...given.keys()].filter((one) => ['label', 'help', 'hint'].includes(one) || one.startsWith('option '))) {
          const value = given.get(name);

          if (value !== undefined && isLiteral(value)) found.push(`${file.path}:${text.slice(0, value.end).split('\n').length} writes a field's ${name} in code: put it in ${FOLDER}/en and give it with english.t(<key>)`);
        }
      }
    }
    node.forEachChild(visit);
  };

  visit(parse(file.path, text));
  return found;
}

/** Whether a label writes a word after its first with a capital, names and abbreviations aside. */
function titleCase(text) {
  const words = NAMES.reduce((rest, name) => rest.replaceAll(name, ''), text).trim().split(/\s+/).slice(1);

  return words.some((word) => /^[A-Z][a-z]/.test(word));
}

/** Why `text` breaks a rule of its kind, or null. */
function wordingProblem(kind, text) {
  if (text.trim() === '') return 'is empty';
  if (text.replace(PLACEHOLDER, '').includes('{{')) return 'holds a brace outside a value, which is written {{name}} with no spaces';
  if (CONTRACTION.test(text)) return 'holds a contraction';
  if (kind !== 'label') return null;
  if (/[^.]\.$/.test(text)) return 'is a label that ends with a period';
  // What its values and code marks add is not the wording's length.
  if (text.replace(PLACEHOLDER, '').replace(/<\/?code>/g, '').length > LABEL_CHARS) return `is a label longer than ${LABEL_CHARS} characters`;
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

  const files = sources(root);

  for (const file of files) if (FIELD_FILES.includes(file.path)) problems.push(...fieldLiterals(file));
  for (const file of files) if (HISTORY_FILES.includes(file.path)) problems.push(...historyLiterals(file));
  for (const [key, uses] of usesByKey(texts, files)) if (uses.length === 0) problems.push(`${key} is used nowhere in the code: remove it, or write it whole in single quotes where it is used`);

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
