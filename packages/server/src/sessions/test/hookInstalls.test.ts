import { delimiter, dirname, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registry } from '@volant/shared/registry';
import type { Exec, HarnessKind, Launch } from '@volant/domain/contract/harness';
import type { Settings } from '@volant/domain/settings/settings';
import { HookInstalls } from '../hookInstalls.js';

/** Hook installs over Acme and Beta, whose launches the test sets, with every tracked run collected so the test can wait for it. */
function setup(kept = false) {
  const launches = new Map<string, Launch | null>([
    ['acme', { file: 'acme', args: [], program: 'acme' }],
    ['beta', { file: 'beta', args: [], program: 'beta' }],
  ]);
  const installs = { acme: vi.fn(async () => null), beta: vi.fn(async () => null) };
  const removed: string[] = [];
  const harnesses = registry<Pick<HarnessKind, 'program' | 'settings' | 'installHooks' | 'removeHooks'>>();

  for (const id of ['acme', 'beta'] as const) {
    harnesses.add(id, { program: { name: id === 'acme' ? 'Acme' : 'Beta' }, settings: { fields: [] }, installHooks: installs[id], removeHooks: () => void removed.push(id) } as unknown as Pick<HarnessKind, 'program' | 'settings' | 'installHooks' | 'removeHooks'>);
  }

  const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: 'v26.0.0', stderr: '', missing: false, timedOut: false }));
  const runs: Promise<void>[] = [];
  const hooks = new HookInstalls({
    harnesses,
    settings: () => ({ sessions: { nodePath: 'node' }, harnesses: {} }) as unknown as Pick<Settings, 'sessions' | 'harnesses'>,
    folders: { volantFolder: '/home/ada/.volant', osHome: '/home/ada', env: {}, kept },
    exec,
    launch: (id) => launches.get(id)!,
    track: (_reason, work) => void runs.push(work()),
    changed: () => {},
    log: () => {},
  });

  return { hooks, launches, installs, removed, exec, settled: () => Promise.all(runs) };
}

/** The first PATH folder of each Node.js check's environment that sets PATH; a bare command's leaves the server's. */
function firstPathFolders(exec: ReturnType<typeof setup>['exec']): string[] {
  return exec.mock.calls.flatMap(([, , options]) => {
    const env = options.env ?? {};
    const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');

    return key === undefined ? [] : [env[key]!.split(delimiter)[0]!];
  });
}

describe('HookInstalls when detection finds a new launch', () => {
  it("checks Node.js on the PATH the harness's sessions now get, and installs only that harness's hooks again", async () => {
    const h = setup();
    const program = resolve('/opt/acme/bin/acme');

    await h.hooks.startup();
    h.exec.mockClear();

    h.launches.set('acme', { file: program, args: [], program });
    h.hooks.launchChanged('acme');
    await h.settled();

    expect(firstPathFolders(h.exec)).toContain(dirname(program));
    expect(h.installs.acme).toHaveBeenCalledTimes(2);
    expect(h.installs.beta).toHaveBeenCalledTimes(1);
  });

  it("leaves a harness's hooks and its Node.js check until detection finds its program, then runs them", async () => {
    const h = setup();
    const program = resolve('/opt/acme/bin/acme');

    h.launches.set('acme', null);
    await h.hooks.startup();

    expect(h.installs.acme).not.toHaveBeenCalled();
    expect(h.installs.beta).toHaveBeenCalledTimes(1);

    h.exec.mockClear();
    h.launches.set('acme', { file: program, args: [], program });
    h.hooks.launchChanged('acme');
    await h.settled();

    expect(h.installs.acme).toHaveBeenCalledTimes(1);
    expect(firstPathFolders(h.exec)).toContain(dirname(program));
  });

  it('checks Node.js for no harness detection has not found', async () => {
    const h = setup();

    h.launches.set('acme', null);
    h.launches.set('beta', null);
    await h.hooks.startup();

    expect(h.exec).not.toHaveBeenCalled();
    expect(h.hooks.errors().nodeError).toBeNull();
  });
});

describe('HookInstalls when the server stops for good', () => {
  it("removes the hooks it installed, and keeps those of the user's own folder", async () => {
    for (const kept of [false, true]) {
      const h = setup(kept);

      h.launches.set('beta', null);
      await h.hooks.startup();
      await h.hooks.removeForGood();
      expect(h.removed).toEqual(kept ? [] : ['acme']);
    }
  });
});
