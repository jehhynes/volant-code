import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { autoStartOf, parseSettings } from '@volant/domain/settings/settings';
import { MIGRATIONS } from '../../db/schema.js';
import { Store } from '../../db/store.js';
import { RECORDED_SCHEMA } from '../../db/test/recordedSchema.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { PREFLIGHT_BACKUP, PreflightStop, projectPreflight } from '../preflight.js';

describe('projectPreflight', () => {
  let dir: string;
  let lines: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-preflight-'));
    lines = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const database = () => join(dir, 'volant.db');
  const settingsFile = () => join(dir, 'settings.json');
  const backup = () => join(dir, PREFLIGHT_BACKUP);
  const run = () => projectPreflight({ configDir: dir, database: database(), harnesses: BUILT_IN_HARNESSES, log: (line) => lines.push(line) });
  const writeSettings = (value: unknown) => writeFileSync(settingsFile(), `${JSON.stringify(value, null, 2)}\n`);
  const readSettings = () => JSON.parse(readFileSync(settingsFile(), 'utf8')) as Record<string, unknown>;

  /** A database in WAL mode at `version` (130 or 131), holding two tickets, the second of a source settings no longer name. */
  function databaseAt(version: 130 | 131): void {
    const db = new DatabaseSync(database());

    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; ${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, version - 112).join(' ')} PRAGMA user_version = ${version};`);
    db.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'board', '1', 'One', 'u1', 1, ''), (2, 'retired', '2', 'Two', 'u2', 0, '')`);
    db.close();
  }

  /** A settings file with one entry of each kind, none naming a project. */
  const unstamped = (projects?: Record<string, unknown>) => ({
    sessions: { autoStart: false },
    ...(projects === undefined ? {} : { projects }),
    repos: [{ name: 'acme/app', folder: 'D:/git/app' }],
    // A GitHub source's own `project` is its board, not a Volant Code project.
    sources: { board: { kind: 'github', repository: 'acme/app', triagePlaybook: 'dev:triage', project: { owner: 'acme', number: 4 } } },
    playbooks: { 'dev:triage': { description: 'Sorts the board.', kind: 'triage', template: 'Sort it.' } },
    schedules: { nightly: { playbook: 'dev:triage', repo: 'acme/app' } },
  });
  /** The entries' projects, in the order `unstamped` lists them. */
  const entryProjects = (value: Record<string, unknown>) => {
    const at = (section: string, name: string) => ((value[section] as Record<string, Record<string, unknown>>)[name]!['projectKey'] ?? null) as string | null;

    return [((value['repos'] as Record<string, unknown>[])[0]!['projectKey'] ?? null) as string | null, at('sources', 'board'), at('playbooks', 'dev:triage'), at('schedules', 'nightly')];
  };
  const tickets = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });

    try {
      return db.prepare('SELECT id, project FROM tickets ORDER BY id').all();
    } finally {
      db.close();
    }
  };

  it.each([130, 131] as const)('gives a database at %i with no project the project My project, every entry its key, and every ticket it after a backup', (version) => {
    databaseAt(version);
    writeSettings(unstamped());

    expect(run()).toBe('default');

    const value = readSettings();

    expect(value['projects']).toEqual({ default: { name: 'My project' } });
    expect(entryProjects(value)).toEqual(['default', 'default', 'default', 'default']);
    // The backup holds the database as it was: both tickets, no project column, the version before.
    const kept = new DatabaseSync(backup(), { readOnly: true });

    expect([kept.prepare('PRAGMA user_version').get()!['user_version'], kept.prepare('SELECT COUNT(*) AS n FROM tickets').get()!['n'], kept.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('tickets') WHERE name = 'project'").get()!['n']]).toEqual([version, 2, 0]);
    kept.close();
    expect(existsSync(`${backup()}.partial`)).toBe(false);

    const store = Store.open(database(), { project: 'default' });

    store.close();
    expect(tickets(database())).toEqual([
      { id: 1, project: 'default' },
      { id: 2, project: 'default' },
    ]);
  });

  it("reuses the one project settings name, keeping its managing environment, and leaves an entry's own project", () => {
    const managedBy = { id: '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f', address: 'https://pc.example.ts.net' };
    const value = unstamped({ 'acme-shop': { name: 'ACME Shop', managedBy } });

    databaseAt(131);
    writeSettings({ ...value, repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'acme-shop' }] });

    expect(run()).toBe('acme-shop');
    expect(readSettings()['projects']).toEqual({ 'acme-shop': { name: 'ACME Shop', managedBy } });
    expect(entryProjects(readSettings())).toEqual(['acme-shop', 'acme-shop', 'acme-shop', 'acme-shop']);
  });

  it("reads sessions.autoStart false through the one rule once the file is stamped, as no project sets its own", () => {
    databaseAt(131);
    writeSettings(unstamped({ 'acme-shop': { name: 'ACME Shop' } }));
    run();

    const parsed = parseSettings(readFileSync(settingsFile(), 'utf8'), BUILT_IN_HARNESSES);

    expect('settings' in parsed && autoStartOf(parsed.settings, 'acme-shop', () => true)).toBe(false);
  });

  it('on a new install writes My project into a missing settings.json, makes no backup, and stamps nothing', () => {
    expect(run()).toBe('default');
    expect(readSettings()).toEqual({ projects: { default: { name: 'My project' } } });
    expect(existsSync(backup())).toBe(false);
    expect(existsSync(database())).toBe(false);
  });

  it('on a new install accepts several projects as written: it changes nothing and gives no key, as there is no ticket to stamp', () => {
    const projects = { 'acme-shop': { name: 'ACME Shop' }, 'home-lab': { name: 'Home lab' } };
    const settings = { projects, repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'home-lab' }] };

    writeSettings(settings);

    expect(run()).toBeUndefined();
    expect(readSettings()).toEqual(settings);
    expect(existsSync(database())).toBe(false);

    // The store then creates the database, with no ticket to stamp.
    Store.open(database()).close();
  });

  it('on a new install with several projects stops on an entry that names none, as it cannot tell which', () => {
    writeSettings({ projects: { 'acme-shop': { name: 'ACME Shop' }, 'home-lab': { name: 'Home lab' } }, repos: [{ name: 'acme/app', folder: 'D:/git/app' }] });

    expect(run).toThrow(/has errors, so the server did not give its entries and tickets a project:\n- repos\[0\]\.projectKey/);
  });

  it('runs again after a start that stopped before the migration: the stamped file is kept as it is and the earlier backup too', () => {
    databaseAt(131);
    writeSettings(unstamped());
    run();

    const written = readFileSync(settingsFile(), 'utf8');
    const kept = readFileSync(backup());

    expect(run()).toBe('default');
    expect(readFileSync(settingsFile(), 'utf8')).toBe(written);
    expect(readFileSync(backup())).toEqual(kept);
    expect(lines.at(-1)).toBe(`Kept ${backup()}, the copy an earlier start made before the migration.`);
  });

  it('does nothing once the database is migrated', () => {
    const store = Store.open(database());

    store.close();
    writeSettings({ sources: { board: { kind: 'github' } } });

    expect(run()).toBeUndefined();
    expect(readSettings()).toEqual({ sources: { board: { kind: 'github' } } });
  });

  it('backs up a committed ticket that is still only in the write-ahead log', () => {
    databaseAt(131);
    writeSettings(unstamped());

    // A writer that keeps the log open, so the row is not checkpointed into the file.
    const writer = new DatabaseSync(database());

    writer.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (3, 'board', '3', 'Three', 'u3', 1, '')");

    try {
      run();
    } finally {
      writer.close();
    }

    const kept = new DatabaseSync(backup(), { readOnly: true });

    expect(kept.prepare('SELECT id, title FROM tickets ORDER BY id').all()).toEqual([
      { id: 1, title: 'One' },
      { id: 2, title: 'Two' },
      { id: 3, title: 'Three' },
    ]);
    kept.close();
  });

  describe('stops, changing nothing', () => {
    /** Every file in the folder with its bytes. */
    const files = () => Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name)).toString('base64')]));
    const stops = (message: RegExp) => {
      const before = files();

      expect(run).toThrow(PreflightStop);
      expect(run).toThrow(message);
      expect(files()).toEqual(before);
    };

    it('with several projects', () => {
      databaseAt(131);
      writeSettings(unstamped({ 'acme-shop': { name: 'ACME Shop' }, 'home-lab': { name: 'Home lab' } }));
      stops(/lists 2 projects \(acme-shop, home-lab\).*Keep one project in settings\.json, then start the server again\.$/);
    });

    it('with no settings.json beside an existing database', () => {
      databaseAt(130);
      stops(/settings\.json was not found.*Restore the file, or point config\.json at the folder that holds it/);
    });

    it('with a settings.json that is not JSON', () => {
      databaseAt(131);
      writeFileSync(settingsFile(), '{ "sources": ');
      stops(/settings\.json is not valid JSON: .*Fix it, then start the server again\.$/);
    });

    it('with a settings.json that has errors, listing them', () => {
      databaseAt(131);
      writeSettings({ ...unstamped(), sessions: { concurrency: 40 } });
      stops(/has errors, so the server did not give its entries and tickets a project:\n- sessions\.concurrency must be a whole number from 1 to 10\.\nFix them/);
    });

    it("with an entry that names a project settings do not list", () => {
      databaseAt(131);
      writeSettings({ ...unstamped({ 'acme-shop': { name: 'ACME Shop' } }), schedules: { nightly: { playbook: 'dev:triage', repo: 'acme/app', projectKey: 'gone' } } });
      stops(/- schedules\.nightly\.projectKey must name a project of the project picker in Settings\./);
    });
  });
});
