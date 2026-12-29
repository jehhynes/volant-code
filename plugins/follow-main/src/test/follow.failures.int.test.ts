import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD, git, Machine, origin, push, root, useScratchMain } from './scratchMain.js';

useScratchMain();

describe('a failure', () => {
  it('of the build keeps the installed build, shows its last lines, and clears once a later push builds', async () => {
    const desk = new Machine('desk');

    push({ 'code.txt': 'two', 'build.cjs': "console.log('building'); console.error('code.txt: unexpected two'); process.exit(1);" });
    await desk.follow.check();
    expect(desk.notice).toMatch(/^Main was not installed: npm run build failed: .*code\.txt: unexpected two/);
    expect(desk.installed).toBeNull();
    push({ 'code.txt': 'three', 'build.cjs': BUILD });
    await desk.follow.check();
    expect([desk.notice, desk.installed]).toEqual([null, 'three']);
  });

  it('of the fetch shows at once after a message, and otherwise at the second in a row', async () => {
    const told = new Machine('told');
    const alone = new Machine('alone');

    for (const one of [told, alone]) git(one.checkout, 'remote', 'set-url', 'origin', join(root, 'gone.git'));
    await Promise.all([told.follow.check(true), alone.follow.check()]);
    expect(told.notice).toMatch(/^Main could not be fetched in .*told.code: .*gone\.git/);
    expect(alone.notices).toEqual([]);
    await alone.follow.check();
    expect(alone.notice).toMatch(/^Main could not be fetched in /);
    git(alone.checkout, 'remote', 'set-url', 'origin', origin);
    await alone.follow.check();
    expect(alone.notice).toBeNull();
  });

  it('of the new build to start shows at the next check, and a fix on main is still installed', async () => {
    const desk = new Machine('desk');

    push({ 'code.txt': 'broken' });
    await desk.follow.check();
    expect([desk.installed, desk.notice]).toEqual(['broken', null]);
    // The server did not restart onto it.
    await desk.follow.check();
    expect(desk.notice).toMatch(/^The build installed at .* has not started\. See the server log\.$/);
    expect(desk.ran).toHaveLength(1);
    push({ 'code.txt': 'fixed' });
    await desk.follow.check();
    expect([desk.installed, desk.notice]).toEqual(['fixed', null]);
  });

  it('of the checkout to be there says so', async () => {
    const desk = new Machine('desk');

    desk.source = { checkout: join(root, 'moved'), commit: desk.source!.commit };
    desk.create();
    await desk.follow.check();
    expect(desk.notice).toBe(`The checkout this server was built from is gone: ${join(root, 'moved')}. Build and install main from another checkout.`);
  });
});

it('ends a build with everything it started when it stops, and installs nothing', async () => {
  const desk = new Machine('desk');
  const pidFile = join(root, 'pid');
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  // The build starts a process of its own, as a workspace's build does, and waits for it.
  push({ 'code.txt': 'two', 'build.cjs': `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));` });

  const checked = desk.follow.check();

  await expect.poll(() => (existsSync(pidFile) ? readFileSync(pidFile, 'utf8') : ''), { timeout: 30_000 }).not.toBe('');

  const pid = Number(readFileSync(pidFile, 'utf8'));

  expect(alive(pid)).toBe(true);
  await desk.follow.stop();
  await checked;
  await expect.poll(() => alive(pid)).toBe(false);
  expect([desk.installed, desk.notices]).toEqual([null, []]);
});
