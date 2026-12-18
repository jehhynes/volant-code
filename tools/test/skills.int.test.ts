import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { cleanGitEnv } from '../git-guard.mjs';
import { checkSkills } from '../skills.mjs';

const source = '.agents/skills/volant-example/SKILL.md';
const copy = '.claude/skills/volant-example/SKILL.md';

function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  const env = { ...cleanGitEnv(), GIT_CEILING_DIRECTORIES: tmpdir() };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  git('init', '-q');
  write('tools/blocked-names.txt', 'blockedco\n');
  write('package.json', '{"workspaces":[]}');
  write(source, 'original\n');
  return { root, git, write, env };
}

it('regenerates missing and changed copies and removes only clean obsolete copies', () => {
  const { root, git, write } = checkout();
  const generated = join(root, copy);

  expect(() => checkSkills(root)).toThrow(source);
  checkSkills(root, true);
  expect(readFileSync(generated, 'utf8')).toBe('original\n');
  write(source, 'revised\n');
  expect(() => checkSkills(root)).toThrow('npm run skills:sync');
  checkSkills(root, true);
  expect(readFileSync(generated, 'utf8')).toBe('revised\n');
  git('add', '.');
  git('commit', '-qm', 'pair');
  unlinkSync(join(root, source));
  expect(() => checkSkills(root)).toThrow(source);
  write(copy, 'local change');
  expect(() => checkSkills(root, true)).toThrow('local changes');
  git('restore', copy);
  const unrelated = '.claude/skills/local/SKILL.md';
  write(unrelated, 'local');
  checkSkills(root, true);
  expect(existsSync(generated)).toBe(false);
  expect(readFileSync(join(root, unrelated), 'utf8')).toBe('local');
  checkSkills(root);
});

it('checks the index even for Markdown alone and ignores unstaged repairs or edits', () => {
  const { root, git, write, env } = checkout();
  const hook = () => spawnSync(process.execPath, [fileURLToPath(new URL('../precommit.mjs', import.meta.url))], { cwd: root, env, encoding: 'utf8' });

  write(copy, 'original\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  write(source, 'changed');
  git('add', source);
  write(copy, 'changed');
  const failed = hook();
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain(source);
  expect(failed.stderr).toContain('npm run skills:sync');
  git('add', copy);
  write(source, 'unstaged');
  expect(hook().status).toBe(0);
});
