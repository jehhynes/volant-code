// Both harnesses discover full skills in a fresh checkout, including when Git checks out symlinks as text.
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { parseIndex } from './blocked-names.mjs';
import { cleanGitEnv } from './git-guard.mjs';

const source = '.agents/skills';
const copies = '.claude/skills';

function mismatch(name) {
  throw new Error(`Skill copies differ for ${source}/${name}/SKILL.md. Run npm run skills:sync and stage both skill directories.`);
}

// Read the hook's index, including a temporary index used by a partial commit.
export function checkStagedSkills(root) {
  const index = execFileSync('git', ['ls-files', '--stage', '-z', '--', source, copies], { cwd: root, encoding: 'utf8' });
  const files = new Map();

  for (const { path, sha, mode } of parseIndex(index)) {
    const match = /^\.(?:agents|claude)\/skills\/(volant-[^/]+)\/SKILL\.md$/.exec(path);
    if (!match) continue;
    if (mode !== '100644') throw new Error(`Expected a regular non-executable file at ${path}.`);
    const name = match[1];
    if (files.get(name) === sha) files.delete(name);
    else files.set(name, sha);
  }
  if (files.size) mismatch(files.keys().next().value);
}

function directory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`Expected a directory at ${path}.`);
  return Boolean(stat);
}

function skills(root, folder) {
  const paths = new Map();
  const base = join(root, folder);
  if (!directory(join(base, '..')) || !directory(base)) return paths;

  for (const name of readdirSync(base)) {
    if (!name.startsWith('volant-')) continue;
    const dir = join(base, name);
    directory(dir);
    const path = join(dir, 'SKILL.md');
    const stat = lstatSync(path, { throwIfNoEntry: false });

    if (!stat) continue;
    if (!stat.isFile()) throw new Error(`Expected a regular file at ${path}.`);
    paths.set(name, path);
  }
  return paths;
}

export function checkSkills(root, sync = false) {
  const originals = skills(root, source);
  const generated = skills(root, copies);

  for (const [name, path] of originals) {
    const target = generated.get(name);
    if (target && readFileSync(path).equals(readFileSync(target))) continue;
    if (!sync) mismatch(name);
    const dir = join(root, copies, name);
    mkdirSync(dir, { recursive: true });
    copyFileSync(path, join(dir, 'SKILL.md'));
  }
  for (const [name, path] of generated) {
    if (originals.has(name)) continue;
    if (!sync) mismatch(name);
    const options = { cwd: root, env: cleanGitEnv(), encoding: 'utf8' };
    const status = execFileSync('git', ['status', '--porcelain', '--ignored', '--', path], options);
    if (status) throw new Error(`Review local changes before removing ${path}.`);
    unlinkSync(path);
  }
}

if (import.meta.main) checkSkills(process.cwd(), true);
