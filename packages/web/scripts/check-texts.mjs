// The converted folders' text is in packages/shared/src/language (docs/architecture.md § UI text), so text written in their code fails here:
// JSX text; a text attribute, prop or property (`TEXT_NAMES`); showToast's first argument; and any other string that starts with a capitalized
// word, but for one that code compares. A string that starts in lower case is not found outside a text name: the pseudo-language tests find one
// that shows.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { API } from 'typescript/sync';
import * as ts from 'typescript/ast';

/** The folders of src whose text is in the language files. */
const CONVERTED = ['history', 'language', 'log', 'settings'];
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
  if (ts.isJsxAttribute(parent)) return TEXT_NAMES.has(parent.name.text);
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node && TEXT_NAMES.has(parent.name.text);
  return ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'showToast' && parent.arguments[0] === node;
}

/** Whether `node` is a console call's argument, which the operator does not see. An Error's text is no exception: the page shows caught ones. */
function logged(node) {
  const { parent } = node;

  return ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'console';
}

/** Whether `node` is a code's name: compared with a value, such as a key's `'Escape'`, or the name of a handlers context. */
function coded(node) {
  const { parent } = node;

  if (ts.isCallExpression(parent)) return ts.isIdentifier(parent.expression) && parent.expression.text === 'handlersContext';
  return ts.isCaseClause(parent) || (ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind));
}

/** Whether `node` looks a text up while its file loads, before the page's language is set (language/pageTexts.ts), so it would stay English. */
function loadedEarly(node) {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 't') return false;
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isArrowFunction(at) || ts.isMethodDeclaration(at) || ts.isGetAccessorDeclaration(at) || ts.isConstructorDeclaration(at)) return false;
  return true;
}

/** The lines of `text`, a file at `path`, that hold UI text, or look one up while the file loads. */
export function codeTexts(path, text) {
  const lease = (compiler ??= new API()).createSourceFile(path, text);
  const file = lease.sourceFile;
  const lines = new Set();
  const line = (pos) => text.slice(0, pos).split('\n').length;

  lease.dispose();
  const visit = (node) => {
    const own = words(node);

    if (ts.isJsxText(node) ? hasWord(node.text) : own !== null && ((hasWord(own) && !isKey(own) && named(node)) || (/^\p{Lu}(?:[\p{L}'’-]* |[\p{L}'’-]+(?:[:.…]|$))/u.test(own) && !logged(node) && !coded(node)))) lines.add(line(node.end));
    if (loadedEarly(node)) lines.add(line(node.end));
    node.forEachChild(visit);
  };

  visit(file);
  return [...lines].sort((a, b) => a - b);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const src = join(import.meta.dirname, '../src');
  const found = [];

  for (const folder of CONVERTED) {
    for (const entry of readdirSync(join(src, folder), { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const name = relative(src, path).replaceAll('\\', '/');

      if (!entry.isFile() || !/\.tsx?$/.test(name) || name.split('/').includes('test')) continue;
      for (const at of codeTexts(name, readFileSync(path, 'utf8'))) found.push(`src/${name}:${at}`);
    }
  }

  if (found.length > 0) {
    console.error(`Put the text in packages/shared/src/language/en and show it with t(<key>), called where it is drawn and never while a file loads (AGENTS.md § UI text keys):\n${found.join('\n')}`);
    process.exit(1);
  }
}
