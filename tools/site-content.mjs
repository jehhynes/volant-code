// The website publishes docs/guide and docs/site at each release (docs/guide/README.md, docs/site/README.md). It builds
// its docs sidebar from the contents page, so a guide page that page does not list once is missing from the site, and a
// relative link or picture with no file is broken there.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const GUIDE = 'docs/guide';
const SITE = 'docs/site';

function pages(root, folder) {
  const dir = join(root, folder);

  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));
}

const prose = (text) => text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');

// Markdown links and pictures, outside fenced code and comments: `[text](target)` and `![alt](target)`.
function targets(text) {
  return [...prose(text).matchAll(/\]\(([^)\s]+)[^)]*\)/g)].map((m) => m[1]);
}

/** The problems in `root`'s guide and site pages, one line each; none when both folders are sound. */
export function siteContentProblems(root) {
  const problems = [];
  const name = (file) => relative(root, file).replaceAll('\\', '/');
  const guide = pages(root, GUIDE);
  const contents = join(root, GUIDE, 'README.md');

  for (const file of [...guide, ...pages(root, SITE)]) {
    for (const target of targets(readFileSync(file, 'utf8'))) {
      const path = decodeURIComponent(target.split('#')[0]);

      if (path === '' || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      if (!existsSync(join(dirname(file), path))) problems.push(`${name(file)}: ${target} names no file`);
    }
  }

  if (guide.length > 0) {
    // Only a list entry becomes a sidebar entry.
    const entries = existsSync(contents) ? prose(readFileSync(contents, 'utf8')).split('\n').filter((line) => /^\s*[-*] \[/.test(line)).join('\n') : '';
    const listed = targets(entries).map((t) => join(root, GUIDE, t.split('#')[0]));

    for (const file of guide) {
      if (file === contents) continue;
      const count = listed.filter((l) => l === file).length;

      if (count !== 1) problems.push(`${name(file)}: listed ${count} times in ${GUIDE}/README.md; list it once`);
    }
  }

  return problems;
}

/** Exits with the problems when `root`'s guide and site pages have any. */
export function checkSiteContent(root, who) {
  const problems = siteContentProblems(root);

  if (problems.length === 0) return;
  console.error(`${who}: the website's pages need fixing (docs/guide/README.md, docs/site/README.md):\n${problems.join('\n')}`);
  process.exit(1);
}
