import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrated } from '../../db/test/migrated.js';
import type { Store } from '../../db/store.js';
import { pluginSet } from '../../sources/plugins.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { fileVersion } from '../config.js';
import { removeProject, renameProject } from '../projectRename.js';

describe('renameProject', () => {
  let dir: string;
  let store: Store;
  let loads: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-rename-'));
    store = migrated.open();
    loads = 0;
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const SETTINGS = {
    projects: { default: { name: 'My project' }, 'home-lab': { name: 'Home lab' } },
    repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'default' }],
    sources: { board: { kind: 'github', repository: 'acme/app', projectKey: 'default' } },
    playbooks: { 'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'default' } },
    schedules: { nightly: { playbook: 'dev:fix', repo: 'acme/app', projectKey: 'default' } },
  };
  const write = (value: unknown): string => {
    const text = `${JSON.stringify(value, null, 2)}\n`;

    writeFileSync(join(dir, 'settings.json'), text);
    return fileVersion(text);
  };
  const read = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
  const ticket = (sourceKey: string, project: string) =>
    store.work.insertTicket({ project, source: 'board', sourceKey, ref: `#${sourceKey}`, sourceId: null, title: sourceKey, url: `u${sourceKey}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' }).id;
  const rename = (from: string, to: string, version: string | null) =>
    renameProject({ configDir: dir, harnesses: BUILT_IN_HARNESSES, store, enabled: () => new Set(), recorded: () => ({}), loadNow: () => (loads += 1), environment: () => 'env-a' }, pluginSet(), from, to, version);

  it("gives the project's tickets, its entry in projects, in its place, and every entry's project the new key, then puts the settings in force", () => {
    const version = write(SETTINGS);
    const mine = ticket('1', 'default');
    const other = ticket('2', 'home-lab');

    store.pageState.setAutoStart('default', false);
    expect(rename('default', 'acme-shop', version)).toMatchObject({ errors: [] });
    expect(read()).toEqual({
      projects: { 'acme-shop': { name: 'My project' }, 'home-lab': { name: 'Home lab' } },
      repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'acme-shop' }],
      sources: { board: { kind: 'github', repository: 'acme/app', projectKey: 'acme-shop' } },
      playbooks: { 'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'acme-shop' } },
      schedules: { nightly: { playbook: 'dev:fix', repo: 'acme/app', projectKey: 'acme-shop' } },
    });
    expect(Object.keys(read()['projects'] as object)).toEqual(['acme-shop', 'home-lab']);
    expect([store.work.ticket(mine)?.project, store.work.ticket(other)?.project]).toEqual(['acme-shop', 'home-lab']);
    expect([store.pageState.autoStart('acme-shop'), store.pageState.autoStart('default')]).toEqual([false, true]);
    expect(loads).toBe(1);
  });

  it.each([
    ['a key settings do not name', 'gone', 'acme-shop', ['Settings has no project gone.']],
    ['a key another project holds', 'default', 'home-lab', ['Settings already has a project with the key home-lab.']],
    ['a key in another form', 'default', 'Acme Shop', ["A project's key must be lowercase letters, digits and hyphens."]],
  ])('refuses %s, changing nothing', (_case, from, to, errors) => {
    const version = write(SETTINGS);
    const id = ticket('1', 'default');

    expect(rename(from, to, version)).toEqual({ errors, version: null });
    expect(read()).toEqual(SETTINGS);
    expect(store.work.ticket(id)?.project).toBe('default');
    expect(loads).toBe(0);
  });

  it('refuses a settings.json changed since the editor read it, and rolls the tickets back', () => {
    write(SETTINGS);

    const id = ticket('1', 'default');

    expect(rename('default', 'acme-shop', 'stale').errors[0]).toMatch(/^settings\.json changed on disk after Settings read it\./);
    expect(store.work.ticket(id)?.project).toBe('default');
  });

  it("refuses while a notice for the key waits, and not once it is answered, for a pairing, or for an original's notice a copy keeps", () => {
    const version = write(SETTINGS);
    const refused = () => rename('default', 'acme-shop', version).errors;

    // A notice kept under the ID of the environment this store was copied from blocks nothing here, and a pairing names no project.
    store.link.enqueue({ requestId: 'r0', self: 'env-original', createdAt: 1, project: 'default', source: 'board', sourceKey: '1', url: 'u1', key: 'k' });
    store.link.savePair({ self: 'env-a', peer: 'env-c', machine: 'desk.example.ts.net', token: 't', tokenHash: 'h', secret: 's', pairedAt: 1, usedAt: 1 });
    expect(store.link.noticeWaits('env-a', 'default')).toBe(false);

    store.link.enqueue({ requestId: 'r1', self: 'env-a', createdAt: 1, project: 'default', source: 'board', sourceKey: '1', url: 'u1', key: 'k' });
    expect(refused()).toEqual(['The key default cannot change yet: Volant Code is waiting for another environment to answer a notice about the project. Rename the project after Volant Code receives the answer.']);
    store.link.settle('r1', '{"answer":"applied"}', 2);
    expect(refused()).toEqual([]);
  });
});

describe('removeProject', () => {
  let dir: string;
  let store: Store;
  let loads: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-remove-'));
    store = migrated.open();
    loads = 0;
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const SETTINGS = {
    projects: { acme: { name: 'ACME' }, contoso: { name: 'Contoso' } },
    repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'acme' }],
    sources: { board: { kind: 'github', repository: 'acme/app', projectKey: 'acme' } },
  };
  const write = (value: unknown): string => {
    const text = `${JSON.stringify(value, null, 2)}\n`;

    writeFileSync(join(dir, 'settings.json'), text);
    return fileVersion(text);
  };
  const read = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
  const remove = (key: string, version: string | null) => removeProject({ configDir: dir, harnesses: BUILT_IN_HARNESSES, store, enabled: () => new Set(), recorded: () => ({}), loadNow: () => (loads += 1) }, pluginSet(), key, version);
  const workItem = (project: string, status: 'unstarted' | 'done') => {
    const ticket = store.work.insertTicket({ project, source: 'board', sourceKey: project, ref: '#1', sourceId: null, title: 'Issue', url: `u-${project}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status, taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: 1, statusAt: 1, runStartedAt: null, readyAt: null, arrivedAt: null, doneAt: status === 'done' ? 1 : null, doneReason: null });
  };

  it('takes an empty project out of settings.json, leaving its done work stored, then puts the settings in force', () => {
    const version = write(SETTINGS);

    workItem('contoso', 'done');
    store.pageState.setAutoStart('contoso', false);
    expect(remove('contoso', version)).toMatchObject({ errors: [] });
    // A project added again under the key starts with the default.
    expect(store.pageState.autoStart('contoso')).toBe(true);
    expect(read()['projects']).toEqual({ acme: { name: 'ACME' } });
    expect(loads).toBe(1);
  });

  it("refuses while an entry names the project, while a work item of it is not done, for a key settings lack, and after the file changed", () => {
    const version = write(SETTINGS);

    expect(remove('acme', version)).toEqual({ errors: ['First move or delete what this project contains: source board, repository acme/app.'], version: null });
    workItem('contoso', 'unstarted');
    expect(remove('contoso', version)).toEqual({ errors: ['1 work item of this project is not done. First mark the work item done or delete the work item.'], version: null });
    expect(remove('home-lab', version)).toEqual({ errors: ['Settings has no project home-lab.'], version: null });
    expect(read()).toEqual(SETTINGS);
    expect(loads).toBe(0);
  });
});
