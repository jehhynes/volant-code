// The platform rule of docs/architecture.md § Platforms, which `npm run verify` and the pre-commit hook check: production code reads
// `process.platform` (or takes `platform` from process or os) only in the startup wiring, which picks each OS integration once, and in the rule tables and integration selectors
// listed here, and there only as a parameter's default, so a caller or a test can name another platform. Business logic takes what the
// wiring or a rule gives it and never asks which OS it runs on. Tests and tooling outside src/ are not checked.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript/ast';
import { parse } from './boundaries.mjs';

/** The startup wiring, which may read the platform anywhere. */
export const WIRING = ['apps/server/src/main.ts', 'packages/holder/src/main.ts'];

/** The domain's one read of the platform the code runs on, Node's or a browser's: `hostPlatform` in this file. */
export const HOST_PLATFORM = { path: 'packages/domain/src/git/pathCase.ts', name: 'hostPlatform' };

/** Rule tables and per-OS selectors: pure functions of a platform, which may default it to `process.platform`. */
export const RULE_TABLES = [
  'packages/claude/src/sessions/scratchpad.ts',
  'packages/core/src/exec.ts',
  'packages/core/src/folders/hookFolders.ts',
  'packages/core/src/program.ts',
  'packages/core/src/watchRules.ts',
  'packages/holder/src/processes.ts',
  'packages/holder/src/record.ts',
  'packages/server/src/access/tailscale.ts',
  'packages/server/src/appearance/vsCodeThemes.ts',
  'packages/server/src/environment/identity.ts',
  'packages/server/src/files/pathRules.ts',
  'packages/server/src/files/places.ts',
  'packages/server/src/install/autostart/systems.ts',
  'packages/server/src/launch.ts',
  'packages/server/src/lifecycle/processLock.ts',
  'packages/server/src/lifecycle/serverLock.ts',
  'packages/server/src/lifecycle/supervise.ts',
  'packages/server/src/sources/bash.ts',
  'packages/server/src/tray/hosts.ts',
  'plugins/follow-main/src/commands.ts',
  'plugins/load-meter/src/memory.ts',
];

const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'coverage', 'test']);

/** The production source files under each workspace's src/, relative to `root` with forward slashes. */
function productionFiles(root, dir) {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : productionFiles(root, path);
    return SOURCE.test(entry.name) && !/\.test\.[^.]+$/.test(entry.name) ? [path] : [];
  });
}

/** Whether `node` names the `process` global: `process`, or `globalThis.process` with or without `?.`. */
const isProcess = (node) =>
  (ts.isIdentifier(node) && node.text === 'process') || (ts.isPropertyAccessExpression(node) && node.name.text === 'process' && ts.isIdentifier(unwrap(node.expression)) && unwrap(node.expression).text === 'globalThis');

/** The names a file binds to the process or os module as a whole: `import * as os from 'node:os'`, `import process from 'node:process'`. */
function moduleNames(file) {
  const names = new Set();

  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !PLATFORM_MODULES.has(statement.moduleSpecifier.text)) continue;

    const clause = statement.importClause;

    if (clause?.name) names.add(clause.name.text);
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) names.add(clause.namedBindings.name.text);
  }

  return names;
}

/**
 * Whether `node` reads the platform: `process.platform`, `process?.platform`, `process['platform']`, or `platform` of a name bound to the process
 * or os module, through any parentheses or casts.
 */
function readsPlatform(node, modules) {
  const owner = (expression) => isProcess(unwrap(expression)) || (ts.isIdentifier(unwrap(expression)) && modules.has(unwrap(expression).text));

  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'platform' && owner(node.expression);
  if (ts.isElementAccessExpression(node)) return (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) && node.argumentExpression.text === 'platform' && owner(node.expression);
  return false;
}

/** The modules whose `platform` export is a platform read. */
const PLATFORM_MODULES = new Set(['process', 'node:process', 'os', 'node:os']);

/** Whether `node` takes the platform another way: `const { platform } = process`, or `platform` imported from process or os. */
function takesPlatform(node) {
  if (ts.isObjectBindingPattern(node) && ts.isVariableDeclaration(node.parent) && node.parent.initializer && isProcess(unwrap(node.parent.initializer))) {
    return node.elements.some((element) => {
      const key = element.propertyName ?? element.name;

      return ts.isIdentifier(key) && key.text === 'platform';
    });
  }

  if (ts.isImportSpecifier(node)) {
    const declaration = node.parent.parent.parent;

    return ts.isImportDeclaration(declaration) && ts.isStringLiteral(declaration.moduleSpecifier) && PLATFORM_MODULES.has(declaration.moduleSpecifier.text) && (node.propertyName ?? node.name).text === 'platform';
  }

  return false;
}

/** Whether `node` lies in a function declared with `name`. */
function inFunction(node, name) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isFunctionDeclaration(parent) && parent.name?.text === name) return true;
  }

  return false;
}

const unwrap = (node) => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node);

/** The lines of a file's platform reads that the rule refuses: every one outside the wiring, and in a rule table each one that is not a parameter's default. */
export function platformReads(path, text) {
  if (WIRING.includes(path)) return [];

  const file = parse(path, text);
  const table = RULE_TABLES.includes(path);
  const modules = moduleNames(file);
  const found = [];
  const visit = (node) => {
    const allowed = (table && ts.isParameterDeclaration(node.parent) && node.parent.initializer === node) || (path === HOST_PLATFORM.path && inFunction(node, HOST_PLATFORM.name));

    if ((readsPlatform(node, modules) && !allowed) || takesPlatform(node)) {
      found.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }

    node.forEachChild(visit);
  };

  file.forEachChild(visit);
  return found;
}

/** Each refused platform read in the workspaces' production code, as `<path>:<line>: <why>`. */
export function checkPlatformReads(root) {
  const workspaces = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces;

  return workspaces
    .flatMap((dir) => productionFiles(root, `${dir}/src`))
    .flatMap((path) =>
      platformReads(path, readFileSync(join(root, path), 'utf8')).map(
        (line) =>
          `${path}:${line}: ${RULE_TABLES.includes(path) ? 'a rule table reads process.platform only as a parameter default' : 'reads process.platform outside the startup wiring and the rule tables; take the platform or the OS integration as an argument'}`,
      ),
    );
}
