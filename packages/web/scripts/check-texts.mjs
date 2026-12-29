// The page's text is in packages/shared/src/language (docs/architecture.md § UI text), so text written in its code fails here, but in the
// folders not converted yet (`NOT_CONVERTED`):
// JSX text; a text attribute, prop or property (`TEXT_NAMES`); showToast's first argument; and any other string that starts with a capitalized
// word or holds two words in a row, but for codes, such as class names, and strings that code compares or logs. A single word in lower case is
// not found outside a text name: the pseudo-language tests find one that shows.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { API } from 'typescript/sync';
import * as ts from 'typescript/ast';

/** The folders and files of src whose text is not in the language files yet. Take one off when its text is; add none, so a new folder is checked. */
const NOT_CONVERTED = ['console', 'plugins', 'tabs'];
/** What marks a string on its line that is no UI text though it reads as one, with the reason. */
const MARK = /\/\/ not UI text: \S/;
const TEXT_NAMES = new Set(['label', 'name', 'menuName', 'title', 'placeholder', 'aria-label', 'aria-description', 'data-tip', 'alt', 'text', 'note']);
let compiler;

/** A string's or a template's own words, with its values left out; null for another node. */
function words(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('…') : null;
}

const hasWord = (text) => /\p{L}{2}/u.test(text);
/** A key, as a constant holds it for the text drawn later. */
const isKey = (text) => /^\w+(\.\w+)+$/.test(text);

const FALLBACKS = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

/** Whether `node` is the value of a text name, or of a choice (`a ? 'b' : c`, `a && 'b'`, `a ?? 'b'`) that is. */
function named(node) {
  const parent = node.parent;

  if (ts.isConditionalExpression(parent) && parent.condition !== node) return named(parent);
  if (ts.isBinaryExpression(parent) && FALLBACKS.has(parent.operatorToken.kind) && parent.right === node) return named(parent);
  if (ts.isJsxExpression(parent)) return ts.isJsxAttribute(parent.parent) ? named(parent) : true;
  // An HTML element's `name`, as an input's, is a code; a component's names a control.
  if (ts.isJsxAttribute(parent)) return TEXT_NAMES.has(parent.name.text) && !(parent.name.text === 'name' && /^[a-z]/.test(parent.parent.parent.tagName.text));
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node && TEXT_NAMES.has(parent.name.text);
  return ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'showToast' && parent.arguments[0] === node;
}

/** Whether `text` holds two words in a row, or a word beside a value (`…`), so it reads as wording, and is no selector, CSS or markup. */
function wording(text) {
  return /(?:\p{L}{2}|…)[,;:.]? \p{L}{2}|\p{L}{2} …/u.test(text) && !/^\s*(?:<[!/]?[a-z]|[.#:]{1,2}[a-z]|\[[a-z-]+[\]~|^$*=]|--[a-z]|\((?:hover|pointer|display-mode|orientation|prefers|min|max)\b)/.test(text) && !/\{[^"}]*:[^"}]*\}|\[[a-z-]+[~|^$*]?="/.test(text);
}

/** Git's name for the commit checked out, alone or before its ID. */
const GIT_HEAD = /^HEAD(?: …)?$/;
/** Markup whose attribute shows a text, such as `<button aria-label="Copy">`, or that holds one between its tags. */
const markupText = (text) => /<[a-z]+[ >]/.test(text) && /(?:aria-label|data-tip|title|alt|placeholder)="[^"…]*\p{L}{2}|>[^<>…]*\p{L}{2}/u.test(text);
/** The attributes and properties that take codes in words, such as class names. */
const CODES = new Set(['class', 'className', 'classes', 'look', 'style', 'rel', 'allow', 'sandbox', 'transform', 'd', 'viewBox', 'anchor', 'icon', 'argument', 'wrapper']);
/** The properties that take a single word in capitals, such as `'Escape'` and `'POST'`. */
const CODE_WORDS = new Set(['key', 'method']);

/** Whether `node` is given to one of `CODES`, through a choice, a template or its `trim()`. */
function codeWords(node) {
  const { parent } = node;

  if (ts.isConditionalExpression(parent) || (ts.isBinaryExpression(parent) && parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken) || ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent) || ts.isJsxExpression(parent) || ts.isParenthesizedExpression(parent) || (ts.isPropertyAccessExpression(parent) && parent.name.text === 'trim') || (ts.isCallExpression(parent) && parent.expression.end === node.end)) return codeWords(parent);
  if (ts.isBinaryExpression(parent)) return CODES.has(ts.isPropertyAccessExpression(parent.left) ? parent.left.name.text : parent.left.text);
  return (ts.isJsxAttribute(parent) || ts.isPropertyAssignment(parent)) && CODES.has(parent.name.text);
}

/** The page's functions whose string names what looped, for the console (soon.ts). */
const LOGGERS = new Set(['soon', 'reportRunaway']);

/** Whether `node` is an argument of a console call, or of one of `LOGGERS`, which the operator does not see. An Error's text is no exception: the page shows caught ones. */
function logged(node) {
  const { parent } = node;

  if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)) return LOGGERS.has(parent.expression.text);
  return ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'console';
}

/** The methods that look for a string, or read by a name. */
const SEARCHES = new Set(['get', 'includes', 'startsWith', 'endsWith', 'indexOf', 'split', 'replace', 'replaceAll']);

/** Whether `node` is a code's name: compared with a value, such as a key's `'Escape'`, looked for in a text, a type, a property's name or the name of a handlers context. */
function coded(node) {
  const { parent } = node;

  if (ts.isPropertyAssignment(parent) && CODE_WORDS.has(parent.name.text) && !/\s/.test(words(node) ?? '')) return true;
  if (ts.isLiteralTypeNode(parent) || (ts.isPropertyAssignment(parent) && parent.name.end === node.end)) return true;
  if (ts.isArrayLiteralExpression(parent)) return ts.isPropertyAccessExpression(parent.parent) && parent.parent.name.text === 'includes';
  if (ts.isCallExpression(parent)) return ts.isIdentifier(parent.expression) ? parent.expression.text === 'handlersContext' : ts.isPropertyAccessExpression(parent.expression) && SEARCHES.has(parent.expression.name.text) && parent.arguments[0] === node;
  return ts.isCaseClause(parent) || (ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind));
}

/** Whether `node` looks a text up while its file loads, before the page's language is set (language/pageTexts.ts), so it would stay English. */
function loadedEarly(node) {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 't') return false;
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isArrowFunction(at) || ts.isMethodDeclaration(at) || ts.isGetAccessorDeclaration(at) || ts.isConstructorDeclaration(at)) return false;
  return true;
}

/** The lines of `text`, a file at `path`, that hold UI text without a `MARK`, look one up while the file loads, or hold a `MARK` they do not need. */
export function codeTexts(path, text) {
  const lease = (compiler ??= new API()).createSourceFile(path, text);
  const file = lease.sourceFile;
  const lines = new Set();
  const line = (pos) => text.slice(0, pos).split('\n').length;

  lease.dispose();
  const visit = (node) => {
    const own = words(node);

    if (ts.isJsxText(node) ? hasWord(node.text) : own !== null && (markupText(own) || (hasWord(own) && !isKey(own) && named(node)) || ((wording(own) || /^\p{Lu}(?:[\p{L}'’-]* |[\p{L}'’-]+(?:[:.…]|$))/u.test(own)) && !GIT_HEAD.test(own) && !codeWords(node) && !logged(node) && !coded(node)))) lines.add(line(node.end));
    if (loadedEarly(node)) lines.add(line(node.end));
    node.forEachChild(visit);
  };

  visit(file);
  text.split('\n').forEach((one, at) => MARK.test(one) && (lines.delete(at + 1) || lines.add(at + 1)));
  return [...lines].sort((a, b) => a - b);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const src = join(import.meta.dirname, '../src');
  const found = [];

  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(src, path).replaceAll('\\', '/');

    if (!entry.isFile() || !/\.tsx?$/.test(name) || name.split('/').includes('test') || NOT_CONVERTED.some((one) => name === one || name.startsWith(`${one}/`))) continue;
    for (const at of codeTexts(name, readFileSync(path, 'utf8'))) found.push(`src/${name}:${at}`);
  }

  if (found.length > 0) {
    console.error(`Put the text in packages/shared/src/language/en and show it with t(<key>), called where it is drawn and never while a file loads (AGENTS.md § UI text keys). End a line whose string is no UI text with "// not UI text: <why>", and take that off a line that does not need it:\n${found.join('\n')}`);
    process.exit(1);
  }
}
