// The page shows its own tooltip (src/shell/tip.ts) from `data-tip`, so the browser's `title` tooltip does not come back: fails on a `title`
// attribute on an element in the page's code, tests aside, in JSX, an HTML string or setAttribute. Kept: an iframe's title, which names the
// frame, and an option's, which shows in the browser's own list, where the page's tip cannot. A component's `title` prop is its own, as a
// dialog's heading, and passes.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { API } from 'typescript/sync';
import * as ts from 'typescript/ast';

const KEPT = new Set(['iframe', 'option']);
let compiler;

/** The lines of `text`, a file at `path`, that give an element a `title`. */
export function tipTitles(path, text) {
  const lease = (compiler ??= new API()).createSourceFile(path, text);
  const file = lease.sourceFile;
  const lines = new Set();
  const line = (pos) => text.slice(0, pos).split('\n').length;

  lease.dispose();
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === 'title') {
      const tag = node.parent.parent.tagName;

      if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text) && !KEPT.has(tag.text)) lines.add(line(node.name.end));
    } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /\stitle=["'\\]/.test(node.text)) {
      lines.add(line(node.end));
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'setAttribute' && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'title') {
      lines.add(line(node.end));
    }
    node.forEachChild(visit);
  };

  visit(file);
  return [...lines].sort((a, b) => a - b);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const src = join(import.meta.dirname, '../src');
  const found = [];

  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(src, path).replaceAll('\\', '/');

    if (!entry.isFile() || !/\.tsx?$/.test(name) || name.split('/').includes('test')) continue;
    for (const at of tipTitles(name, readFileSync(path, 'utf8'))) found.push(`src/${name}:${at}`);
  }

  if (found.length > 0) {
    console.error(`Give an element's tooltip as data-tip, which the page's tooltip shows (src/shell/tip.ts), not title:\n${found.join('\n')}`);
    process.exit(1);
  }
}
