import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD, git, Machine, push, useScratchMain } from './scratchMain.js';

useScratchMain();

describe('work in the checkout', () => {
  it('begun during the build is not installed', async () => {
    const desk = new Machine('desk');

    push({ 'code.txt': 'two', 'build.cjs': `${BUILD}\nfs.writeFileSync('code.txt', 'mine');` });
    await desk.follow.check();
    expect([desk.ran.length, desk.installed, desk.notice]).toEqual([1, null, `Main was built, but ${desk.checkout} now has uncommitted changes, so the build was not installed.`]);
    expect(readFileSync(join(desk.checkout, 'code.txt'), 'utf8')).toBe('mine');
  });

  it('is kept where Git ignores it or is set to hide it', async () => {
    const [ignored, hidden] = [new Machine('ignored'), new Machine('hidden')];

    writeFileSync(join(ignored.checkout, '.git', 'info', 'exclude'), 'notes.txt\n');
    writeFileSync(join(ignored.checkout, 'notes.txt'), 'mine');
    git(hidden.checkout, 'config', 'status.showUntrackedFiles', 'no');
    writeFileSync(join(hidden.checkout, 'other.txt'), 'mine');
    push({ 'code.txt': 'two', 'notes.txt': 'theirs' });
    await Promise.all([ignored.follow.check(), hidden.follow.check()]);
    expect(readFileSync(join(ignored.checkout, 'notes.txt'), 'utf8')).toBe('mine');
    expect(ignored.notice).toMatch(/^Main was not installed: git merge failed: .*notes\.txt/);
    expect(hidden.notice).toBe(`Main has new commits, but ${hidden.checkout} has uncommitted changes, so the checkout was not updated.`);
    expect([ignored.installed, hidden.installed]).toEqual([null, null]);
  });
});

describe('a build that is not on main', () => {
  const TEST_BUILD = 'This server runs a build that is not on main, so Follow main does not update the server. To get updates again, install main.';

  it('is never replaced: one with uncommitted changes, or with commits main lacks once main has moved', async () => {
    const dirty = new Machine('dirty');
    const branch = new Machine('branch');

    dirty.source = { checkout: dirty.checkout, commit: null };
    dirty.create();
    git(branch.checkout, 'checkout', '-q', '-b', 'feature');
    git(branch.checkout, 'commit', '-q', '--allow-empty', '-m', 'feature');
    branch.source = { checkout: branch.checkout, commit: git(branch.checkout, 'rev-parse', 'HEAD') };
    branch.create();
    // It holds all of main.
    await branch.follow.check();
    expect(branch.notice).toBeNull();

    push({ 'code.txt': 'two' });
    await Promise.all([dirty.follow.check(true), branch.follow.check(true)]);
    for (const one of [dirty, branch]) expect([one.notice, one.ran, one.installed]).toEqual([TEST_BUILD, [], null]);
  });

  it('is never replaced while it is installed and waits for a restart, also when it came during the build', async () => {
    const waiting = new Machine('waiting');
    const meanwhile = new Machine('meanwhile');
    const install = (one: Machine): void => {
      mkdirSync(join(one.home, '.volant'), { recursive: true });
      writeFileSync(one.installedFile, '// a test build');
    };

    install(waiting);
    meanwhile.during = () => install(meanwhile);
    push({ 'code.txt': 'two' });
    await Promise.all([waiting.follow.check(), meanwhile.follow.check()]);
    for (const one of [waiting, meanwhile]) expect([one.notice, one.installed]).toEqual(['Another build is installed. The server will restart on that build when the server finishes its current operations.', 'a test build']);
    expect([waiting.ran.length, meanwhile.ran.length]).toEqual([0, 1]);
  });

  it('cannot be a server from npm, which has no checkout', async () => {
    const desk = new Machine('desk');

    desk.source = null;
    desk.create();
    await desk.follow.check();
    expect(desk.notice).toBe('This server was not built from source, so there is no checkout to update.');
  });
});

it('leaves a checkout with changes, off main or with unpushed commits as it is, and says which', async () => {
  const [changed, off, ahead] = ['changed', 'off', 'ahead'].map((name) => new Machine(name)) as [Machine, Machine, Machine];

  writeFileSync(join(changed.checkout, 'code.txt'), 'mine');
  git(off.checkout, 'checkout', '-q', '-b', 'feature');
  git(ahead.checkout, 'commit', '-q', '--allow-empty', '-m', 'mine');

  const heads = [changed, off, ahead].map((one) => git(one.checkout, 'rev-parse', 'HEAD'));

  push({ 'code.txt': 'two' });
  await Promise.all([changed, off, ahead].map((one) => one.follow.check()));
  expect([changed, off, ahead].map((one) => one.notice)).toEqual([
    `Main has new commits, but ${changed.checkout} has uncommitted changes, so the checkout was not updated.`,
    `Main has new commits, but ${off.checkout} is not on its main branch, so the checkout was not updated.`,
    `Main has new commits, but ${ahead.checkout} has commits that are not on origin, so the checkout was not updated.`,
  ]);
  expect([changed, off, ahead].map((one) => git(one.checkout, 'rev-parse', 'HEAD'))).toEqual(heads);
  expect(readFileSync(join(changed.checkout, 'code.txt'), 'utf8')).toBe('mine');
  expect([changed, off, ahead].flatMap((one) => one.ran)).toEqual([]);
});
