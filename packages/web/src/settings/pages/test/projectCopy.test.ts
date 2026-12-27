import { describe, expect, it } from 'vitest';
import type { Json, JsonObject } from '@volant/shared/routes/settingsRoutes';
import { copyProject } from '../projectCopy.js';
import sourceFields from '../../test/fixtures/sourceFields.json' with { type: 'json' };

const MANAGER = { id: 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', address: 'https://desk.example.ts.net' };
const join = { key: 'acme', name: 'ACME', color: 'pink', managedBy: MANAGER, machine: 'desk', from: { address: MANAGER.address, name: 'desk' } };
const offers = { sourceKinds: ['github'], sourceFields: sourceFields as never };
const mine = { projectKey: 'acme' };
const reading = (value: JsonObject, repos: Array<{ name: string; folder: string; base?: string; projectKey?: string }> = []) => ({ settings: { path: '/s', version: 'v1', value: value as Json, error: null }, repos, ...offers });

describe('copyProject', () => {
  it("adds the project's entries alone, without a repository's folder or a source's program and file paths", () => {
    const read = reading(
      {
        sources: { github: { ...mine, repo: 'acme/app', project: { owner: 'acme', number: 3 }, ghPath: '/opt/gh', rolesFile: '/home/alex/roles.json' }, harbor: { projectKey: 'harbor' } },
        playbooks: { 'dev:fix': { ...mine, template: 'Fix it.' }, 'harbor:fix': { projectKey: 'harbor' } },
        schedules: { nightly: { ...mine, playbook: 'dev:fix', repo: 'acme/app' } },
      },
      [{ name: 'acme/app', folder: '/home/alex/app', base: 'origin/develop', ...mine }, { name: 'harbor/app', folder: '/home/alex/harbor', projectKey: 'harbor' }],
    );
    // An older peer declares the paths as text; this environment's own declaration still names them.
    const { value, repos, notes } = copyProject({ sessions: { concurrency: 3 } }, join, { ...read, sourceFields: {} }, offers);

    expect(value).toEqual({
      sessions: { concurrency: 3 },
      projects: { acme: { name: 'ACME', color: 'pink', managedBy: MANAGER } },
      repos: [{ ...mine, name: 'acme/app', folder: '', base: 'origin/develop' }],
      playbooks: { 'dev:fix': { ...mine, template: 'Fix it.' } },
      sources: { github: { ...mine, repo: 'acme/app', project: { owner: 'acme', number: 3 } } },
      schedules: { nightly: { ...mine, playbook: 'dev:fix', repo: 'acme/app' } },
    });
    expect(repos).toEqual({ from: 0, count: 1 });
    expect(notes[0]).toBe('Settings copied from desk: 1 source, 1 playbook, 1 schedule and 1 repository.');
  });

  it('changes no entry here, and leaves out what another project holds with the sources and schedules that name it', () => {
    const here = {
      projects: { acme: { name: 'Mine', managedBy: { id: 'other' } }, harbor: { name: 'Harbor' } },
      repos: [{ projectKey: 'harbor', name: 'acme/app', folder: '/app' }],
      playbooks: { 'dev:fix': { projectKey: 'harbor', template: 'Theirs.' }, 'dev:own': { ...mine, template: 'Mine.' } },
    };
    const read = reading(
      { sources: { board: { ...mine, kind: 'github', repository: 'acme/app' }, forum: mine }, playbooks: { 'dev:fix': mine, 'dev:own': { ...mine, template: 'New.' } }, schedules: { nightly: { ...mine, playbook: 'dev:fix', repo: 'acme/web' } } },
      [{ name: 'acme/app', folder: '/a', ...mine }],
    );
    const { value, notes } = copyProject(here, join, read, offers);

    expect(value).toEqual({ ...here, sources: { forum: mine } });
    expect(notes).toEqual([
      'Settings copied from desk: 1 source.',
      'Nothing will be saved until you select "Save".',
      'These entries were not copied, because other projects on this environment already use the same names: repository acme/app, playbook dev:fix.',
      'These entries were not copied, because each entry uses a repository or playbook that was not copied: source board, schedule nightly.',
      'No plugin that is turned on supports these source kinds: forum (source forum). Install or turn on a plugin for each source kind in Settings › Plugins.',
    ]);
  });

  it('says so when there is nothing to copy', () => {
    const here = { projects: { acme: { name: 'ACME', managedBy: MANAGER } } };

    expect(copyProject(here, join, reading({}), offers)).toEqual({ value: here, repos: { from: 0, count: 0 }, notes: ['Nothing was copied from desk.'] });
  });
});
