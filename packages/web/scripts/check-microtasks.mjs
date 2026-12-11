// The page queues microtasks only through shell/soon.ts, which bounds a chain of them, each queued by the one before: a chain that never
// ends starves the page of events and answers until the browser kills it. Fails on a direct queueMicrotask in the page's code, tests aside.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(import.meta.dirname, '../src');
const ALLOWED = new Set(['shell/soon.ts']);
const found = [];

for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
  const path = join(entry.parentPath, entry.name);
  const name = relative(SRC, path).replaceAll('\\', '/');

  if (!entry.isFile() || !/\.tsx?$/.test(name) || name.split('/').includes('test') || ALLOWED.has(name)) continue;

  readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
    if (/\bqueueMicrotask\s*\(/.test(line)) found.push(`src/${name}:${index + 1}`);
  });
}

if (found.length > 0) {
  console.error(`Queue a microtask with soon() (src/shell/soon.ts), which stops a chain that never ends, not queueMicrotask:\n${found.join('\n')}`);
  process.exit(1);
}
