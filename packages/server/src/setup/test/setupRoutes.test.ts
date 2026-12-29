import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PLUGIN_BUILD, SETUP_SKIP, SETUP_START } from '@volant/shared/routes/setupRoutes';
import { setupRoutes } from '../setupRoutes.js';
import { declared } from '../../routes/test/declared.js';
import { migrated } from '../../test/migrated.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The routes with a Ready `one` and a signed-out `two`, recording what they start; `skills: false` for an install without the skills. */
function setup({ skills = true, refuse = false } = {}) {
  const skillsFolder = mkdtempSync(join(tmpdir(), 'volant-skills-'));

  dirs.push(skillsFolder);
  if (skills) {
    for (const skill of ['setup', 'plugin']) {
      mkdirSync(join(skillsFolder, skill));
      writeFileSync(join(skillsFolder, skill, 'SKILL.md'), '# Skill');
    }
  }

  const started: Array<{ project: string; folder: string; harness: string; model: unknown; prompt: string | null; mode: unknown; levels: unknown; title: string | undefined }> = [];
  const shown: unknown[] = [];
  let ended = 0;
  const routes = setupRoutes(
    {
      harnesses: () => [{ id: 'one', label: 'One', switches: true, permissionModes: ['auto', 'ask'] }, { id: 'two', label: 'Two' }, { id: 'three', label: 'Three' }],
      project: () => 'acme',
      operations: migrated.open().operations,
      actor: (key) => (key === 'gone' ? null : 'sign-in'),
      now: () => 1_000,
      newStandalone: (project, folder, harness, model, prompt, made, mode, levels, _attach, title) => {
        if (refuse) return { refused: 'No room.' };
        started.push({ project, folder, harness, model, prompt, mode, levels, title });
        made(40 + started.length);
        return { workItemId: 40 + started.length };
      },
      show: (key, workItemId) => shown.push([key, workItemId]),
      workItemChanged: () => undefined,
      skillsFolder,
      configDir: '/config',
      notReady: (harness) => (harness === 'two' ? 'Two is signed out.' : null),
    },
    { end: () => void ended++ },
  );
  const answer = (path: string, body: Record<string, unknown>, key = 'k1') => {
    const handler = routes.find((one) => one.route.path === path)!;

    return handler.answer({ pageKey: key, ...body }, { key, remote: false }).then((reply) => declared(handler.route, reply));
  };

  return { start: (body: Record<string, unknown>, key?: string) => answer(SETUP_START.path, { opId: 'a1', mode: 'suggest', harness: 'one', permissionMode: 'ask', ...body }, key), skip: () => answer(SETUP_SKIP.path, {}), build: (body: Record<string, unknown>) => answer(PLUGIN_BUILD.path, { opId: 'b1', service: 'Linear', project: 'contoso', harness: 'one', permissionMode: 'auto', ...body }), started, shown, skillsFolder, ended: () => ended };
}

describe('setupRoutes', () => {
  it('starts setup in the config folder with the skill, the mode and the selector\'s choice, opens it and ends the offer', async () => {
    const { start, started, shown, skillsFolder, ended } = setup();

    expect(await start({ mode: 'steps', modelRef: { id: 'm1' }, effort: 'high' })).toEqual({ status: 200, body: { workItemId: 41 } });
    expect(started).toEqual([{ project: 'acme', folder: '/config', harness: 'one', model: { id: 'm1' }, prompt: `Read ${join(skillsFolder, 'setup', 'SKILL.md')} and follow it. Mode: Walk me through each step.`, mode: 'structured', levels: { effort: 'high', permissionMode: 'ask' }, title: 'Connect your process' }]);
    expect(shown).toEqual([['k1', 41]]);
    expect(ended()).toBe(1);
  });

  it('answers a repeated command with the first work item, and starts another for a new one, as after setup was skipped', async () => {
    const { start, skip, started } = setup();

    expect(await start({})).toMatchObject({ body: { workItemId: 41 } });
    expect(await start({}, 'k2')).toMatchObject({ body: { workItemId: 41 } });
    expect(await start({ mode: 'steps' })).toMatchObject({ status: 409 });
    expect(started).toHaveLength(1);
    expect(await skip()).toEqual({ status: 200, body: { done: true } });
    expect(await start({ opId: 'a2' })).toMatchObject({ body: { workItemId: 42 } });
  });

  it('starts nothing and keeps the offer for a harness that is not Ready, no permission mode, missing skills, a refused start or a closed page', async () => {
    const { start, started, ended } = setup();
    const none = setup({ skills: false });
    const refused = setup({ refuse: true });

    expect(await start({ harness: 'two', permissionMode: undefined })).toEqual({ status: 409, body: { error: 'Two is signed out.' } });
    expect(await start({ permissionMode: undefined })).toMatchObject({ status: 400 });
    expect(await start({}, 'gone')).not.toMatchObject({ status: 200 });
    expect(await none.start({})).toMatchObject({ status: 409, body: { error: expect.stringContaining('Install Volant Code again') } });
    expect(await refused.start({})).toEqual({ status: 409, body: { error: 'No room.' } });
    expect([started.length, none.started.length, ended(), none.ended(), refused.ended()]).toEqual([0, 0, 0, 0, 0]);
  });

  it('builds a plugin for the named service in the chosen project, and leaves the offer of setup alone', async () => {
    const { build, started, shown, skillsFolder, ended } = setup();

    expect(await build({ service: ' Linear\n  Cloud ' })).toEqual({ status: 200, body: { workItemId: 41 } });
    expect(started).toEqual([expect.objectContaining({ project: 'contoso', folder: '/config', title: 'Connect Linear Cloud', prompt: `Read ${join(skillsFolder, 'plugin', 'SKILL.md')} and follow it. Service: Linear Cloud. Project: contoso.` })]);
    expect(shown).toEqual([['k1', 41]]);
    expect(await build({ opId: 'b2', service: '  ' })).toMatchObject({ status: 400 });
    expect(await build({ opId: 'b3', harness: 'two', permissionMode: undefined })).toEqual({ status: 409, body: { error: 'Two is signed out.' } });
    expect([started.length, ended()]).toEqual([1, 0]);
  });

  it('names no session mode for a harness whose modes do not switch', async () => {
    const { start, started } = setup();

    expect(await start({ harness: 'three', permissionMode: undefined })).toMatchObject({ status: 200 });
    expect(started[0]!.mode).toBeUndefined();
  });

  it('is only for the page on the computer that runs Volant Code', () => {
    expect([SETUP_START, SETUP_SKIP, PLUGIN_BUILD].map((route) => route.access.localOnly)).toEqual([true, true, true]);
  });
});
