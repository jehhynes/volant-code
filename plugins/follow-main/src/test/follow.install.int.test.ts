import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, Machine, push, useScratchMain } from './scratchMain.js';

useScratchMain();

describe('a push to main', () => {
  it('is installed on the other computer once the first one runs it, and both then go quiet', async () => {
    const desk = new Machine('desk');
    const laptop = new Machine('laptop');

    desk.peer = laptop;
    laptop.peer = desk;

    const pushed = push({ 'code.txt': 'two' });

    await desk.follow.check();
    expect([desk.installed, laptop.installed]).toEqual(['two', null]);
    // The new server on the desk tells the laptop.
    await desk.restart();
    await expect.poll(() => laptop.logged.at(-1), { timeout: 30_000 }).toBe(`installed main at ${pushed.slice(0, 9)}`);
    await laptop.follow.check();
    expect([laptop.installed, laptop.ran, laptop.home.endsWith('home')]).toEqual(['two', ['main is being installed'], true]);
    expect(git(laptop.checkout, 'rev-parse', 'HEAD')).toBe(pushed);

    // The laptop's new server tells the desk, which holds the commit already.
    const deskRan = desk.ran.length;

    await laptop.restart();
    expect([desk.sent, laptop.sent]).toEqual([[{ commit: pushed }], [{ commit: pushed }]]);
    expect([desk.ran.length, laptop.ran, desk.notice, laptop.notice]).toEqual([deskRan, ['main is being installed'], null, null]);
  });

  it('of documentation alone installs nothing, and comes along with the next change', async () => {
    const desk = new Machine('desk');

    push({ 'docs/architecture.md': 'new', '.github/workflows/tests.yml': 'new' });
    await desk.follow.check();
    expect([desk.ran, desk.notice, desk.installed]).toEqual([[], null, null]);
    push({ 'code.txt': 'two' });
    await desk.follow.check();
    expect(desk.installed).toBe('two');
  });

  it('reaches a computer that heard nothing at its next check, and a message that names no commit does nothing', async () => {
    const desk = new Machine('desk');

    push({ 'code.txt': 'two' });
    for (const data of [null, 'two', { commit: '--upload-pack=evil' }, { commit: 7 }]) desk.heard.forEach((handler) => handler('laptop', data));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(desk.notices).toEqual([]);
    desk.follow.start();
    await desk.follow.check();
    expect(desk.installed).toBe('two');
    expect(desk.logged).toContain(`laptop was not told of ${desk.source!.commit!.slice(0, 9)}: laptop could not be reached`);
  });
});

it('installs packages when the lockfile is newer than the last install, and only then', async () => {
  const desk = new Machine('desk');
  const record = join(desk.checkout, 'node_modules', '.package-lock.json');

  push({ 'code.txt': 'two' });
  await desk.follow.check();
  expect(existsSync(record)).toBe(true);
  writeFileSync(join(desk.checkout, 'node_modules', 'kept.txt'), '');
  push({ 'code.txt': 'three' });
  await desk.follow.check();
  // npm ci empties node_modules.
  expect([desk.installed, existsSync(join(desk.checkout, 'node_modules', 'kept.txt'))]).toEqual(['three', true]);
});
