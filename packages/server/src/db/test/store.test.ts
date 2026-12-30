import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersSql, storeOwners } from './owners.js';
import { Store } from '../store.js';
import { RECORDED_SCHEMA } from './recordedSchema.js';
import { FIRST_VERSION, MIGRATIONS, SCHEMA, SCHEMA_VERSION } from '../schema.js';
import { Rig, issue } from '../../flow/test/flowRig.js';
import { RECENT_FOLDER_COUNT } from '../pageState.js';
import type { SessionKind, SessionOutcome, SessionState, WorkItemStatus } from '../../../../domain/src/model.js';
import { migrated } from './migrated.js';
import { historyView } from '../../read-model/history.js';
import { HISTORY_HARNESSES } from '../../test/viewFixtures.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

describe('Store', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-store-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Writes a database file at `version` holding `schema`, with no disk flush per statement, which took a test past 30 s on Windows in CI. */
  function databaseAt(path: string, version: number, schema = RECORDED_SCHEMA): void {
    const raw = new DatabaseSync(path);

    raw.exec(`PRAGMA synchronous = OFF; ${schema}; PRAGMA user_version = ${version}`);
    raw.close();
  }

  /**
   * SQL that takes an empty `messages` table and the result table back to before migrations 141 and 142, which added them, and the tables
   * migrations 145 to 148 changed back to before them, without the table migration 161 added.
   */
  const MESSAGES_BEFORE_141 = [
    'DROP TABLE turnCalls;',
    'DROP TABLE childResults;',
    'DROP TABLE messages;',
    SCHEMA.match(/CREATE TABLE messages \([\s\S]*?\n {2}\);/)![0].replace(',\n    fromSession TEXT REFERENCES sessions(id) ON DELETE SET NULL,\n    sender TEXT,\n    queued TEXT', ''),
    ...SCHEMA.match(/CREATE INDEX messages\w+ ON messages [^;]*;/g)!,
    'DROP TABLE messageReplies;',
    'DROP TABLE messageApprovals;',
    'DROP TABLE messageGrants;',
    'ALTER TABLE links DROP COLUMN ownOf;',
    'ALTER TABLE linkPairs DROP COLUMN takesMessages;',
    'ALTER TABLE linkPairs DROP COLUMN takesWork;',
  ].join('\n');

  const version = (path: string): unknown => {
    const raw = new DatabaseSync(path);

    try {
      return raw.prepare('PRAGMA user_version').get()!['user_version'];
    } finally {
      raw.close();
    }
  };

  it('creates a new file at the current schema, in WAL mode, and reopens it as it is', () => {
    const path = join(dir, 'volant.db');
    const store = Store.open(path);

    store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: 'u', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: 5, repoRoot: '' });
    store.close();

    const raw = new DatabaseSync(path);
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    raw.close();

    const reopened = Store.open(path);
    expect(reopened.work.findTicket('github', '1')).toEqual({ id: 1, project: 'p', source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: 'u', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: 5, repoRoot: '', adhocKey: null, claimKey: null, blockers: [], keyed: false });
    reopened.close();
  });

  it('migrates a database the removed migrations left at version 112 to version 134, keeping its rows, and gives its work items no name, icon, color, pin or mode', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 112);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'unstarted', 5);`);
    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect(store.work.findTicket('github', 'o/r#2')).toMatchObject({ id: 1, title: 'Two', assigned: true });
    expect(store.work.workItem(1)).toMatchObject({ id: 1, ticketId: 1, status: 'unstarted', name: null, icon: null, color: null, pinnedAt: null, mode: null });
    store.work.updateWorkItem(1, { name: 'Mine' });
    expect(store.work.workItem(1)?.name).toBe('Mine');
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it("migrates a database at version 113 to version 134, keeping its work items' names, and takes an icon, a tile color and a pin", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 113, `${RECORDED_SCHEMA}; ${MIGRATIONS[0]!}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, name) VALUES (1, 'done', 5, 'Mine');`);
    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect(store.work.workItem(1)).toMatchObject({ id: 1, status: 'done', name: 'Mine', icon: null, color: null, pinnedAt: null });
    expect(store.work.pinnedWorkItems()).toEqual([]);
    store.work.updateWorkItem(1, { icon: 'rocket', color: 'green', pinnedAt: 9 });
    expect(store.work.workItem(1)).toMatchObject({ name: 'Mine', icon: 'rocket', color: 'green', pinnedAt: 9 });
    expect(store.work.pinnedWorkItems()).toEqual([1]);
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);

    // The column takes only a tile color.
    const after = new DatabaseSync(path);
    expect(() => after.exec("UPDATE workItems SET color = 'orange'")).toThrow(/CHECK constraint failed/);
    after.close();
  });

  it('migrates a database at version 114 to version 134, keeping its work items, and takes a mode of the two session modes only', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 114, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 2).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, name, pinnedAt) VALUES (1, 'running', 5, 'Mine', 3);`);
    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect(store.work.workItem(1)).toMatchObject({ id: 1, status: 'running', name: 'Mine', pinnedAt: 3, mode: null });
    store.work.updateWorkItem(1, { mode: 'structured' });
    expect(store.work.workItem(1)?.mode).toBe('structured');
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);

    const after = new DatabaseSync(path);
    expect(() => after.exec("UPDATE workItems SET mode = 'both'")).toThrow(/CHECK constraint failed/);
    after.close();
  });

  it('migrates a database at version 115 to version 134, making each session current once, from its start, so the work item keeps its latest-started session', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 115, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 3).join(' ')}`);

    const raw = new DatabaseSync(path);
    // Inserted out of start order, so the read follows the start, not the row order.
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'running', 5);
      INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('later', 1, 'task', 'claude', 'C:/w', 'running', 30, 30, 0);
      INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('first', 1, 'task', 'claude', 'C:/w', 'ended', 20, 10, 1);`);
    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect(store.sessions.sessionsFor(1).map((one) => [one.id, one.currentAt, one.currents])).toEqual([
      ['first', 10, [10]],
      ['later', 30, [30]],
    ]);
    // A reply that picks the earlier session makes it the current one, and records when.
    store.sessions.updateSession('first', { currentAt: 40, currents: [10, 40] });
    expect(store.sessions.session('first')!.currents).toEqual([10, 40]);
    expect(store.sessions.sessionsFor(1).map((one) => one.id)).toEqual(['later', 'first']);
    expect(store.sessions.sessionsAmong([1]).map((one) => one.id)).toEqual(['later', 'first']);
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 116 to version 134, clearing the error a turn or session that ended without its report left and keeping every other', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 116, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 4).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#3', 'Three', 'u', 1, '');
      INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#4', 'Four', 'u', 1, '');
      INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#5', 'Five', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, error) VALUES (1, 'blocked', 5, 'The session finished its turn without reporting done.');
      INSERT INTO workItems (ticketId, status, createdAt, error) VALUES (2, 'blocked', 6, 'The session ended without reporting done.');
      INSERT INTO workItems (ticketId, status, createdAt, error) VALUES (3, 'blocked', 7, 'The session finished its turn without reporting review.');
      INSERT INTO workItems (ticketId, status, createdAt, error) VALUES (4, 'blocked', 8, 'Stopped by you.');`);

    const insert = raw.prepare("INSERT INTO workItems (ticketId, status, createdAt, error) VALUES (3, 'done', 9, ?)");
    const earlier = [
      'The session ended without reporting review.',
      'The session ended without a done report.',
      'The turn ended without a done report.',
      'The session finished its turn without asking for approval.',
      'The session ended without asking for approval.',
      'The turn ended without an approval report.',
      'The session ended without an approval report.',
    ];

    for (const error of earlier) {
      insert.run(error);
    }

    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect([store.work.workItem(1), store.work.workItem(2), store.work.workItem(3)]).toMatchObject([
      { status: 'blocked', error: null },
      { status: 'blocked', error: null },
      { status: 'blocked', error: null },
    ]);
    expect(store.work.workItem(4)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
    expect(earlier.map((_, index) => store.work.workItem(5 + index)!.error)).toEqual(earlier.map(() => null));
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it("migrates a database at version 117 to version 134: each ticket's worktree is the first of its list, linked when its latest worktree report or link was, and viewed ticks move to that worktree", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 117, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 5).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, ''), (2, 'github', 'o/r#2', 'Two', 'u2', 1, ''), (3, 'github', 'o/r#3', 'Three', 'u3', 1, ''), (4, 'github', 'o/r#4', 'Four', 'u4', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 5), (2, 2, 'running', 5), (3, 3, 'running', 5);
      INSERT INTO worktrees (id, ticketId, path, branch, linkedBy) VALUES (7, 1, 'D:/wt/1', '1-fix', 'report'), (8, 2, 'D:/wt/2', '2-fix', 'convention'), (9, 4, 'D:/wt/4', null, 'report');
      INSERT INTO events (at, type, actor, ticketId, fact) VALUES
        (40, 'report', 'session', 1, '{"type":"report","report":{"kind":"worktree","path":"D:/wt/0"}}'),
        (50, 'report', 'session', 1, '{"type":"report","report":{"kind":"worktree","path":"D:/wt/1"}}'),
        (60, 'report', 'session', 1, '{"type":"report","report":{"kind":"stage","stage":"Testing"}}'),
        (30, 'worktree-found', 'source', 2, '{"type":"worktree-found","path":"D:/wt/2","branch":"2-fix"}');
      INSERT INTO events (at, type, actor, ticketId, refused, fact) VALUES (90, 'report', 'session', 1, 'D:/nope is not a git worktree.', '{"type":"report","report":{"kind":"worktree","path":"D:/nope"}}');
      INSERT INTO viewedFiles (workItemId, range, path, hash, at) VALUES (1, '', 'src/a.ts', 'h1', 1), (1, 'b..c', 'src/a.ts', 'c1', 2), (3, '', 'src/c.ts', 'h3', 3);`);
    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect(store.work.worktreesFor(1)).toEqual([{ id: 7, ticketId: 1, path: 'D:/wt/1', branch: '1-fix', linkedBy: 'report', linkedAt: 50 }]);
    expect(store.work.worktreesFor(2)).toEqual([{ id: 8, ticketId: 2, path: 'D:/wt/2', branch: '2-fix', linkedBy: 'convention', linkedAt: 30 }]);
    // A worktree whose report or link the log no longer has was linked at 0.
    expect(store.work.worktreesFor(4)).toEqual([{ id: 9, ticketId: 4, path: 'D:/wt/4', branch: null, linkedBy: 'report', linkedAt: 0 }]);
    expect(store.pageState.viewedFiles(1, 'D:/wt/1')).toEqual(new Map([['src/a.ts', 'h1']]));
    expect(store.pageState.viewedFiles(1, 'D:/wt/1', 'b..c')).toEqual(new Map([['src/a.ts', 'c1']]));
    expect(store.pageState.viewedFiles(1, '')).toEqual(new Map());
    // A work item whose ticket had no worktree keeps its ticks under the session's folder.
    expect(store.pageState.viewedFiles(3, '')).toEqual(new Map([['src/c.ts', 'h3']]));
    expect(store.pageState.worktreeView(1)).toEqual({ pick: null, seen: new Map(), bases: new Map() });
    // A ticket now takes a second worktree, which lists first.
    store.work.linkWorktree({ ticketId: 1, path: 'D:/wt/1b', branch: null, linkedBy: 'report', linkedAt: 100 });
    expect(store.work.worktreesFor(1).map((one) => one.path)).toEqual(['D:/wt/1b', 'D:/wt/1']);
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it("migrates a database at version 118 to version 134, keeping each work item's pick and seen stamps, with no worktree's base changed", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 118, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 6).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 5);
      INSERT INTO worktreeViews (workItemId, path, picked, seenStamp) VALUES (1, 'D:/wt/a', 1, 's1'), (1, 'D:/wt/b', 0, 's2');`);
    raw.close();

    const store = Store.open(path, { project: 'p' });
    expect(store.pageState.worktreeView(1)).toEqual({ pick: 'D:/wt/a', seen: new Map([['D:/wt/a', 's1'], ['D:/wt/b', 's2']]), bases: new Map() });
    store.pageState.setBase(1, 'D:/wt/b', 'origin/develop');
    expect(store.pageState.worktreeView(1).bases).toEqual(new Map([['D:/wt/b', 'origin/develop']]));
    store.pageState.setBase(1, 'D:/wt/b', null);
    expect(store.pageState.worktreeView(1)).toEqual({ pick: 'D:/wt/a', seen: new Map([['D:/wt/a', 's1'], ['D:/wt/b', 's2']]), bases: new Map() });
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('leaves a database at version 113 unchanged when the migration to 114 fails', () => {
    const path = join(dir, 'volant.db');

    // An index of the migration's name already there makes it fail after its columns were added.
    databaseAt(path, 113, `${RECORDED_SCHEMA}; ${MIGRATIONS[0]!} CREATE INDEX workItemsPinned ON workItems (status)`);

    expect(() => Store.open(path, { project: 'p' })).toThrow(/index workItemsPinned already exists/);
    expect(version(path)).toBe(113);

    const raw = new DatabaseSync(path);
    expect(raw.prepare('SELECT name FROM pragma_table_info(?) WHERE name IN (?, ?, ?)').all('workItems', 'icon', 'color', 'pinnedAt')).toEqual([]);
    raw.close();
    rmSync(path);
  });

  it("migrates a database at version 121 to version 134, naming each work item's and session's harness, title origins, continuations and History's field changes", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 121, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 9).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, provider, lastProviderName, titleOrigin) VALUES (1, 1, 'running', 5, 'codex', 'Fix the badge', 'provider-manual'), (2, 1, 'done', 5, NULL, NULL, 'generated');
      INSERT INTO sessions (id, workItemId, kind, provider, providerRecord, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'codex', '{"version":1,"data":{"provider":"kept"}}', 'C:/w', 'running', 1, 1, 0);
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, fact) VALUES
        (1, 10, 'item-session', 'operator', 1, 1, '{"type":"continued","provider":"Codex","model":"gpt-6.2","messages":3,"tokens":1200}'),
        (2, 20, 'conversation-title', 'session', 1, 1, '{"type":"conversation-titled","title":"Keep provider-manual as typed"}');
      INSERT INTO eventChanges (eventId, write, ticketId, workItemId, change) VALUES
        (1, 1, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"field","entity":"workItem","field":"provider","from":"claude","to":"codex"}'),
        (2, 1, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"field","entity":"workItem","field":"lastProviderName","from":null,"to":"Fix the badge"}'),
        (2, 2, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"field","entity":"workItem","field":"titleOrigin","from":"provider-auto","to":"provider-manual"}'),
        (2, 3, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"field","entity":"workItem","field":"name","from":null,"to":"provider-auto"}');`);
    raw.close();

    Store.open(path, { project: 'p' }).close();
    expect(version(path)).toBe(SCHEMA_VERSION);

    const after = new DatabaseSync(path);
    expect(after.prepare('SELECT id, harness, lastHarnessName, titleOrigin FROM workItems ORDER BY id').all()).toEqual([
      // Migration 155 takes a Codex thread's name as the harness's own title.
      { id: 1, harness: 'codex', lastHarnessName: 'Fix the badge', titleOrigin: 'harness-auto' },
      { id: 2, harness: null, lastHarnessName: null, titleOrigin: 'generated' },
    ]);
    // A harness's own record is kept as it was written.
    expect(after.prepare('SELECT harness, harnessRecord FROM sessions').all()).toEqual([{ harness: 'codex', harnessRecord: '{"version":1,"data":{"provider":"kept"}}' }]);
    expect(after.prepare('SELECT fact FROM events ORDER BY id').all().map((row) => JSON.parse(row['fact'] as string))).toEqual([
      { type: 'continued', harness: 'Codex', model: 'gpt-6.2', messages: 3, tokens: 1200 },
      { type: 'conversation-titled', title: 'Keep provider-manual as typed' },
    ]);
    expect(after.prepare('SELECT change FROM eventChanges ORDER BY id').all().map((row) => JSON.parse(row['change'] as string)).map(({ field, from, to }) => ({ field, from, to }))).toEqual([
      { field: 'harness', from: 'claude', to: 'codex' },
      { field: 'lastHarnessName', from: null, to: 'Fix the badge' },
      { field: 'titleOrigin', from: 'harness-auto', to: 'harness-manual' },
      { field: 'name', from: null, to: 'provider-auto' },
    ]);
    after.close();

    const store = Store.open(path, { project: 'p' });
    const entries = historyView(store.ticketHistory(1)!, 100, HISTORY_HARNESSES, BUILT_IN_KEY_LABELS).sections.flatMap((section) => section.entries).map(({ text, lines }) => [text, ...lines]);
    expect(entries).toEqual([
      ['You continued the work item on Codex (GPT-6.2) with 3 messages (about 1,200 tokens)', 'Harness: claude → codex'],
      ["The harness's title: — → Fix the badge", "Title from: the harness's title → the name given in the harness", 'Name: — → provider-auto'],
    ]);
    store.close();
  });

  it("releases the claims sessions still hold when it migrates to version 167, so the next poll brings the tickets in or ends their work", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 166, SCHEMA);

    const raw = new DatabaseSync(path);
    raw.exec(`ALTER TABLE sessions DROP COLUMN prunedTo; ALTER TABLE replies DROP COLUMN follows;
      INSERT INTO tickets (id, project, source, sourceKey, title, url, assigned, repoRoot, claimKey) VALUES
        (1, 'p', 'github', '1', 'Held', 'u1', 1, '', 'k1'), (2, 'p', 'github', '2', 'Held with work', 'u2', 1, '', 'k2'),
        (3, 'p', 'github', '3', 'Another environment', 'u3', 1, '', 'k3'), (4, 'p', 'github', '4', 'Released before', 'u4', 1, '', NULL);
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 2, 'unstarted', 1);
      INSERT INTO claims (ticketId, key, at, sessionId, workItemId, playbook, environment) VALUES (1, 'k1', 5, 's1', 9, 'dev', NULL), (2, 'k2', 5, 's1', 9, 'dev', NULL), (3, 'k3', 5, NULL, NULL, NULL, 'env-b'), (4, 'k4', 5, 's1', 9, 'dev', NULL)`);
    raw.close();

    const h = new Rig({ store: Store.open(path, { project: 'p' }) });

    expect(h.store.work.tickets('github').map(({ id, claimKey, assigned }) => [id, claimKey, assigned])).toEqual([[1, null, false], [2, null, true], [3, 'k3', true], [4, null, true]]);
    expect([1, 2, 3, 4].map((id) => h.store.claims.forTicket(id).length)).toEqual([1, 1, 0, 1]);

    // The poll lists the first ticket, whose triage learns of the session's earlier work, and misses the second.
    expect(h.poll(...['1', '3', '4'].map((key) => issue(key)))).toEqual([expect.objectContaining({ type: 'triage', actedOn: { at: 5, playbook: 'dev' } })]);
    expect([1, 2, 3, 4].map((id) => h.store.work.workItemsForTicket(id).map((item) => item.status))).toEqual([['triaging'], [], [], []]);
    h.store.close();
  });

  it("migrates a database at version 123 to version 134, keeping each session's claim, and takes another environment's claim in its place", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 123, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 11).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, sourceId, title, url, assigned, repoRoot) VALUES (1, 'github', '1', NULL, 'One', 'u', 1, ''), (2, 'github', '2', NULL, 'Two', 'v', 1, '')");
    raw.exec("INSERT INTO claims (ticketId, key, at, sessionId, workItemId, playbook) VALUES (1, 'k1', 5, 's1', 7, 'dev')");
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect([store.claims.forTicket(1), store.claims.environmentOf(1, 'k1')]).toEqual([[expect.objectContaining({ key: 'k1', workItemId: 7 })], null]);
    store.claims.claimForEnvironment(2, 'k2', 'env-b', 6);
    expect([store.claims.environmentOf(2, 'k2'), store.claims.forTicket(2)]).toEqual(['env-b', []]);
    store.close();

    expect(version(path)).toBe(SCHEMA_VERSION);

    // A claim names a session or an environment, never both or neither.
    const after = new DatabaseSync(path);
    expect(() => after.exec("INSERT INTO claims (ticketId, key, at, sessionId, workItemId, playbook, environment) VALUES (1, 'k3', 1, 's1', 7, 'dev', 'env-b')")).toThrow(/CHECK constraint failed/);
    expect(() => after.exec("INSERT INTO claims (ticketId, key, at) VALUES (1, 'k4', 1)")).toThrow(/CHECK constraint failed/);
    after.close();
  });

  it("migrates a database at version 125 to version 134, its sessions with no recorded model choice and its work items' model IDs kept as pinned references", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 125, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 13).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, sourceId, title, url, assigned, repoRoot) VALUES (1, 'github', '1', NULL, 'One', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, model) VALUES (1, 'running', 5, 'opus');
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'D:/x', 'running', 5, 5, 0);`);
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect(store.work.workItem(1)).toMatchObject({ model: { id: 'opus' }, effort: null, speed: null, startChoice: null });
    expect(store.sessions.session('s1')).toMatchObject({ requested: null, launched: null, effort: null, speed: null });
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 126 to version 134, its work items with no letter, and takes one', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 126, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 14).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, sourceId, title, url, assigned, repoRoot) VALUES (1, 'github', '1', NULL, 'One', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, icon) VALUES (1, 'running', 5, 'rocket');`);
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect(store.work.workItem(1)).toMatchObject({ icon: 'rocket', letter: null });
    store.work.updateWorkItem(1, { icon: null, letter: 'V2' });
    expect(store.work.workItem(1)).toMatchObject({ icon: null, letter: 'V2' });
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it("migrates a database at version 127 to version 134, making each work item's model ID a pinned reference and leaving no model as none, with no start choice", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 127, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 15).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, sourceId, title, url, assigned, repoRoot) VALUES (1, 'github', '1', NULL, 'One', 'u', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, model, effort) VALUES (1, 1, 'running', 5, 'claude-opus-9', 'high'), (2, 1, 'done', 6, NULL, NULL);`);
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect([store.work.workItem(1), store.work.workItem(2)]).toMatchObject([
      { model: { id: 'claude-opus-9' }, effort: 'high', startChoice: null },
      { model: null, effort: null, startChoice: null },
    ]);
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 128 to version 134, keeping its sign-ins, each with no name of its own and turned on', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 128, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 16).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO pageSessions (hash, createdAt, usedAt, label, host, login) VALUES ('p', 1, 2, 'Android · Chrome', 'pc.example.com', 'someone@example.com')");
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect(store.access.pageSession('p')).toEqual({ hash: 'p', createdAt: 1, usedAt: 2, label: 'Android · Chrome', host: 'pc.example.com', login: 'someone@example.com', pageOrigin: null, via: null, name: null, enabled: true });
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 129 to version 134, its work items with no edited start prompt, and takes one', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 129, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 17).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'adhoc', 'a1', 'One', '', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'unstarted', 1, 1)");
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect(store.work.workItem(1)?.startPrompt).toBeNull();
    store.work.updateWorkItem(1, { startPrompt: 'Fix it this way.' });
    expect(store.work.workItem(1)?.startPrompt).toBe('Fix it this way.');
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it("migrates a database at version 130 to version 134, keeping this environment's identity with its system's mark for an icon, and takes another", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 130, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 18).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO environment (only, id, machine, createdAt, copiedFrom) VALUES (1, 'env-a', 'hash', 5, NULL)");
    raw.close();

    const store = Store.open(path, { project: 'p' });

    // No icon chosen shows the system's mark, as does a stored Computer, which the set no longer has.
    const system = ({ win32: 'windows', darwin: 'apple', linux: 'linux' } as Record<string, string>)[process.platform] ?? 'monitor';

    expect([store.environment.get()?.id, store.environment.icon()]).toEqual(['env-a', system]);
    store.environment.setIcon('laptop');
    expect(store.environment.icon()).toBe('laptop');
    store.environment.setIcon('vm' as never);
    expect(store.environment.icon()).toBe(system);
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 131 to version 134, giving every stored ticket the project key it is given, and refuses to leave a ticket without one', () => {
    const path = join(dir, 'volant.db');
    const fill = () => {
      databaseAt(path, 131, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 19).join(' ')}`);

      const raw = new DatabaseSync(path);

      raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', 'u1', 1, ''), (2, 'retired-board', '2', 'Two', 'u2', 0, '')`);
      raw.close();
    };

    fill();
    expect(() => Store.open(path)).toThrow('Migration 132 gives each stored ticket its project, and no project key was given.');
    // The refused migration left the database as it was.
    expect(version(path)).toBe(131);

    const store = Store.open(path, { project: 'acme-shop' });

    // A ticket whose source settings no longer name takes the key too.
    expect([store.work.ticket(1)?.project, store.work.ticket(2)?.project]).toEqual(['acme-shop', 'acme-shop']);
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 132 to version 134, keeping its sign-ins as paired by hand, and keeps the environment a relayed one came through', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 132, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 20).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO pageSessions (hash, createdAt, usedAt, label, host, login) VALUES ('p', 1, 2, 'Android · Chrome', 'pc.example.com', 'someone@example.com')");
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect(store.access.pageSession('p')?.via).toBeNull();
    store.access.savePageSession('r', 3, { label: 'iPhone · Safari', host: 'pc.example.com', login: 'someone@example.com', pageOrigin: 'https://desktop.example.ts.net', via: { environment: 'env-m', device: 'abcd1234' } });
    expect(store.access.pageSession('r')?.via).toEqual({ environment: 'env-m', device: 'abcd1234' });
    store.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

  it('migrates a database at version 134 to version 135, dropping the one-way grants and peers and keeping the waiting notices', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 134, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 22).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO linkGrants (tokenHash, issuer, sender, machine, login, projects, secret, createdAt, usedAt) VALUES ('t1', 'env-m', 'env-a', 'laptop.example.ts.net', 'someone@example.com', '[]', 's', 1, 1);
      INSERT INTO linkPeers (self, manager, address, token, secret, projects, pairedAt) VALUES ('env-m', 'env-b', 'https://desk.example.ts.net', 't', 's', '["acme"]', 1);
      INSERT INTO linkNotices (requestId, self, project, source, sourceKey, url, key, createdAt) VALUES ('r1', 'env-m', 'acme', 'board', 'k', 'https://example.com/1', 'a', 1)`);
    raw.close();

    const store = Store.open(path, { project: 'p' });

    expect([store.link.pairs('env-m'), store.link.waiting('env-m').map((one) => one.requestId)]).toEqual([[], ['r1']]);
    store.close();

    const tables = new DatabaseSync(path);

    expect(tables.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('linkGrants', 'linkPeers', 'linkPairs', 'linkNotices') ORDER BY name").all().map((row) => row['name'])).toEqual(['linkNotices', 'linkPairs']);
    tables.close();
    expect(version(path)).toBe(SCHEMA_VERSION);
  });

    it("keeps a work item's model reference and start choice as written, and clears them", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: 'k', ref: '#k', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: 1, lastPolledAt: null, repoRoot: '' } as never);
    const { id } = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'unstarted', createdAt: 1 } as never);

    store.work.updateWorkItem(id, { model: { follow: 'opus' }, startChoice: { harness: 'codex', model: { id: 'gpt-9' }, effort: 'high', speed: 'fast' } });
    expect(store.work.workItem(id)).toMatchObject({ model: { follow: 'opus' }, startChoice: { harness: 'codex', model: { id: 'gpt-9' }, effort: 'high', speed: 'fast' } });
    store.work.updateWorkItem(id, { model: null, startChoice: null });
    expect(store.work.workItem(id)).toMatchObject({ model: null, startChoice: null });
    store.close();
  });

  it('migrates a database at version 135, clearing the "default" an older build stored for the harness\'s own model, and keeps a state\'s headline without its body', () => {
    const path = join(dir, 'volant.db');
    const store = Store.open(path);
    const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: 'k', ref: '#k', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: 1, lastPolledAt: null, repoRoot: '' } as never);
    const { id } = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'unstarted', createdAt: 1 } as never);
    const second = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: 'k2', ref: '#k2', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: 1, lastPolledAt: null, repoRoot: '' } as never);
    const other = store.work.insertWorkItem({ ticketId: second.id, playbook: null, status: 'unstarted', createdAt: 2 } as never);

    store.sessions.insertSession({ workItemId: id, kind: 'task', harness: 'claude', shortId: null, cwd: 'C:/r', stateAt: 1, startedAt: 1, released: false, id: 's1', nativeSessionId: null, state: 'ended', retiredIds: [] } as never);
    store.work.updateWorkItem(other.id, { model: { id: 'opus' }, startChoice: { harness: 'codex', model: { follow: 'gpt' } } });
    store.close();

    const raw = new DatabaseSync(path);
    raw.exec(`UPDATE sessions SET requested = '"default"', launched = NULL WHERE id = 's1';
      UPDATE workItems SET model = '"default"', startChoice = '{"harness":"claude","model":"default","effort":"high"}' WHERE id = ${id};
      DROP TABLE changeIntents;
      DROP TABLE sessionCredentials;
      ALTER TABLE workItems ADD COLUMN interactive INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE states ADD COLUMN body TEXT;
      ALTER TABLE states ADD COLUMN turnEnded INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE states ADD COLUMN seenAt INTEGER;
      INSERT INTO states (id, sessionId, workItemId, replyId, at, headline, body, seenAt) VALUES ('st1', 's1', ${id}, 'r1', 5, 'Fixing tests', '- one\n- two', NULL);
      ${MESSAGES_BEFORE_141}
      ALTER TABLE replies DROP COLUMN follows;
      PRAGMA user_version = 135;`);
    raw.close();

    const reopened = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(reopened.sessions.session('s1')).toMatchObject({ requested: null, launched: null });
    expect(reopened.conversations.state('st1')).toEqual({ id: 'st1', sessionId: 's1', workItemId: id, replyId: 'r1', at: 5, headline: 'Fixing tests' });
    expect(reopened.work.workItem(id)).toMatchObject({ model: null, startChoice: { harness: 'claude', effort: 'high' } });
    expect(reopened.work.workItem(id)!.startChoice).not.toHaveProperty('model');
    // Any other model stays as it was.
    expect(reopened.work.workItem(other.id)).toMatchObject({ model: { id: 'opus' }, startChoice: { harness: 'codex', model: { follow: 'gpt' } } });
    reopened.close();
  });

  it('migrates a database at version 138 to 139, adding the credential table with no credential for any session, a running one included', () => {
    const path = join(dir, 'volant.db');
    const store = Store.open(path);
    const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: 'k', ref: '#k', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: 1, lastPolledAt: null, repoRoot: '' } as never);
    const { id } = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 1 } as never);

    store.sessions.insertSession({ workItemId: id, kind: 'task', harness: 'claude', shortId: null, cwd: 'C:/r', stateAt: 1, startedAt: 1, released: false, id: 's1', nativeSessionId: null, state: 'running', retiredIds: [] } as never);
    store.close();

    const raw = new DatabaseSync(path);
    raw.exec(`DROP TABLE sessionCredentials; ALTER TABLE workItems ADD COLUMN interactive INTEGER NOT NULL DEFAULT 0; ${MESSAGES_BEFORE_141} ALTER TABLE replies DROP COLUMN follows; PRAGMA user_version = 138;`);
    raw.close();

    Store.open(path).close();
    expect(version(path)).toBe(SCHEMA_VERSION);

    const after = new DatabaseSync(path);
    expect(after.prepare('SELECT COUNT(*) AS rows FROM sessionCredentials').get()).toEqual({ rows: 0 });
    after.close();
  });

  it('migrates a database at version 139 to 140, keeping every session and the rows that reference one, and takes a child session that names its parent', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 139, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 139 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', 'k', 't', '', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released, reports, launchId, currentAt, currents, launched)
        VALUES ('s1', 1, 'task', 'claude', 'n1', 'abc', 'C:/r', 'running', 1, 1, 0, 'done', 'l1', 1, '[1]', 'opus');
      INSERT INTO sessionCredentials (sessionId, hash, launchId) VALUES ('s1', 'h', 'l1');`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(store.sessions.session('s1')).toMatchObject({ kind: 'task', parentId: null, nativeSessionId: 'n1', shortId: 'abc', state: 'running', reports: ['done'], launchId: 'l1', currents: [1], launched: 'opus' });
    store.close();

    const after = new DatabaseSync(path);
    expect(after.prepare('SELECT sessionId, hash FROM sessionCredentials').all()).toEqual([{ sessionId: 's1', hash: 'h' }]);
    after.exec('PRAGMA foreign_keys = ON;');
    after.exec("INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, parentId) VALUES ('c1', 1, 'child', 'codex', 'C:/r', 'starting', 2, 2, 0, 's1')");
    // A child's parent is a session, and the child goes with it.
    expect(() => after.exec("INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, parentId) VALUES ('c2', 1, 'child', 'codex', 'C:/r', 'starting', 2, 2, 0, 'gone')")).toThrow(/FOREIGN KEY constraint failed/);
    after.exec("DELETE FROM sessions WHERE id = 's1'");
    expect(after.prepare('SELECT COUNT(*) AS rows FROM sessions').get()).toEqual({ rows: 0 });
    after.close();
  });

  it("migrates a database at version 140 to 141, keeping its messages with no sender, and drops a sender that is deleted from the message", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 140, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 140 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', 'k', 't', '', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0), ('s2', 1, 'task', 'codex', 'C:/r', 'idle', 2, 2, 0);
      INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text) VALUES (1, 'm1', 's2', 1, 3, 'typed', 'Hello');`);
    raw.close();

    const store = Store.open(path);
    expect(store.conversations.message('m1')).not.toHaveProperty('fromSession');
    store.close();

    const after = new DatabaseSync(path);
    after.exec("PRAGMA foreign_keys = ON; UPDATE messages SET fromSession = 's1' WHERE id = 'm1'; DELETE FROM sessions WHERE id = 's1';");
    expect(after.prepare("SELECT text, fromSession FROM messages WHERE id = 'm1'").get()).toEqual({ text: 'Hello', fromSession: null });
    after.close();
  });

  it("migrates a database at version 144 to 148: a pairing takes no messages, a message has no other sender and can't have two, no session may reply yet, and no message waits for the operator's Allow", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 144, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 144 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO linkPairs (self, peer, machine, token, tokenHash, secret, pairedAt, usedAt) VALUES ('a', 'b', 'laptop.example.ts.net', 't', 'h', 's', 1, 1);
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', 'k', 't', '', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0);
      INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text) VALUES (1, 'm1', 's1', 1, 3, 'typed', 'Hello');`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(store.link.pair('a', 'b')).toMatchObject({ takesMessages: false, takesWork: false });
    expect(store.conversations.message('m1')).not.toHaveProperty('sender');
    expect([store.conversations.mayReply('s1', 'b', 's-9'), store.conversations.startedWith('s1', 'b', 's-9')]).toEqual([false, false]);
    expect([store.approvals.all(), store.approvals.granted(1, 'b', 'message')]).toEqual([[], false]);
    store.close();

    const after = new DatabaseSync(path);
    expect(() => after.exec(`INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text, fromSession, sender) VALUES (2, 'm2', 's1', 1, 4, 'typed', 'Hi', 's1', '{"server":true}')`)).toThrow(/A message has one sender\./);
    after.close();
  });

  it("migrates a database at version 148 to 149: awaiting-approval work items are in-review, sessions offer review for approval, rows that reference them stay, and History reads the logged names as the new ones", () => {
    const path = join(dir, 'volant.db');
    const MINUTE = 60_000;

    databaseAt(path, 148, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 148 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, 0, 'p', ''), (2, 'github', 'o/r#2', 'Two', 'u2', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, playbook, status, createdAt, readyAt) VALUES (1, 1, 'dev:question', 'awaiting-approval', 1, ${2 * MINUTE}), (2, 2, NULL, 'running', 1, NULL), (3, 2, NULL, 'done', 1, NULL);
      DELETE FROM workItems WHERE id = 3;
      INSERT INTO approvals (workItemId, prompt, summary, draft, state, approved) VALUES (1, '/publish', 'Post the answer', NULL, 'none', 0);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, reports) VALUES
        ('s1', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0, 'stage,worktree,done,approval,link'),
        ('s2', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0, 'approval'),
        ('s3', 2, 'task', 'codex', 'C:/r', 'idle', 1, 1, 0, 'stage,approvals,link');
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, parentId) VALUES ('c1', 2, 'child', 'codex', 'C:/r', 'idle', 1, 1, 0, 's3');
      INSERT INTO sessionCredentials (sessionId, hash, launchId) VALUES ('s1', 'h', 'l1');
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, sessionId, fact) VALUES
        (1, ${2 * MINUTE}, 'report', 'session', 1, 1, 's1', '{"type":"report","report":{"kind":"approval","summary":"Post the answer","report":"D:/draft.md"}}'),
        (2, ${7 * MINUTE}, 'roster', 'server', 1, 1, 's1', '{"type":"roster-read"}'),
        (3, ${9 * MINUTE}, 'roster', 'server', 1, 1, 's1', '{"type":"roster-read"}');
      INSERT INTO eventChanges (eventId, write, ticketId, workItemId, change) VALUES
        (1, 1, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"status","from":"running","to":"awaiting-approval","doneReason":null}'),
        (2, 1, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"status","from":"awaiting-approval","to":"running","doneReason":null}'),
        (3, 1, 1, 1, '{"ticketId":1,"workItemId":1,"sessionId":null,"type":"status","from":"running","to":"awaiting-approval","doneReason":null}');`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect([store.work.workItem(1)?.status, store.work.workItem(1)?.readyAt, store.work.workItem(2)?.status]).toEqual(['in-review', 2 * MINUTE, 'running']);
    expect(store.work.approval(1)).toMatchObject({ prompt: '/publish', caption: null, summary: 'Post the answer', state: 'none', approved: false });
    // Only a whole `approval` entry is renamed.
    expect(['s1', 's2', 's3', 'c1'].map((id) => [store.sessions.session(id)?.reports, store.sessions.session(id)?.parentId])).toEqual([
      [['stage', 'worktree', 'done', 'review', 'link'], null],
      [['review'], null],
      [['stage', 'approvals', 'link'], null],
      [['stage', 'worktree', 'done', 'review', 'link'], 's3'],
    ]);

    // History reads the report and the statuses an earlier server logged by their new names, and counts the time in review as waiting.
    const view = historyView(store.ticketHistory(1)!, 10 * MINUTE, HISTORY_HARNESSES, BUILT_IN_KEY_LABELS);
    const lines = view.sections.flatMap((section) => section.entries).flatMap(({ text, lines }) => [text, ...lines]);
    expect(lines).toEqual(expect.arrayContaining(['Ready for review: Post the answer', 'Status: In review → Running', 'Status: Running → In review']));
    expect(lines.join('\n')).not.toMatch(/undefined|Awaiting/);
    expect(view.facts).toContain('Waited 6m for you');
    store.close();

    const after = new DatabaseSync(path);
    after.exec('PRAGMA foreign_keys = ON;');
    expect(after.prepare('SELECT sessionId, hash FROM sessionCredentials').all()).toEqual([{ sessionId: 's1', hash: 'h' }]);
    // The old status is refused, a deleted work item's ID is not used again, and a session stored without its reports offers review.
    expect(() => after.exec("UPDATE workItems SET status = 'awaiting-approval' WHERE id = 1")).toThrow(/CHECK constraint failed/);
    after.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (2, 'done', 5); INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s4', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0);");
    expect(after.prepare('SELECT MAX(id) AS id FROM workItems').get()).toEqual({ id: 4 });
    expect(after.prepare("SELECT reports FROM sessions WHERE id = 's4'").get()).toEqual({ reports: 'stage,worktree,done,review,link' });
    // A child still goes with its parent, and a work item's sessions and approval with it.
    after.exec("DELETE FROM sessions WHERE id = 's3'; DELETE FROM workItems WHERE id = 1;");
    expect(after.prepare('SELECT id FROM sessions').all()).toEqual([]);
    expect(after.prepare('SELECT COUNT(*) AS rows FROM approvals').get()).toEqual({ rows: 0 });
    after.close();
  });

  it('migrates a database at version 149 to 150: approvals keep their rows, a review may have no prompt, and only one with a prompt can be approved', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 149, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 149 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, 0, 'p', ''), (2, 'github', 'o/r#2', 'Two', 'u2', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'in-review', 1), (2, 2, 'queued', 1);
      INSERT INTO approvals (workItemId, prompt, summary, draft, state, approved) VALUES (1, '/publish', 'Post the answer', '@1/reply.md', 'pending', 0), (2, '/send', NULL, NULL, 'none', 1);`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect([store.work.approval(1), store.work.approval(2)]).toEqual([
      { workItemId: 1, prompt: '/publish', caption: null, summary: 'Post the answer', draft: '@1/reply.md', state: 'pending', approved: false, sessionId: null, sending: null },
      { workItemId: 2, prompt: '/send', caption: null, summary: null, draft: null, state: 'none', approved: true, sessionId: null, sending: null },
    ]);
    store.work.setApproval({ workItemId: 1, prompt: null, caption: null, summary: 'Ready to read', draft: null, state: 'none', approved: false, sessionId: null, sending: null });
    expect(store.work.approval(1)).toEqual({ workItemId: 1, prompt: null, caption: null, summary: 'Ready to read', draft: null, state: 'none', approved: false, sessionId: null, sending: null });
    expect(() => store.work.setApproved(1, true)).toThrow(/CHECK constraint failed/);
    expect(store.work.approval(1)?.approved).toBe(false);
    store.close();

    const after = new DatabaseSync(path);
    after.exec('PRAGMA foreign_keys = ON; DELETE FROM workItems WHERE id = 2;');
    expect(after.prepare('SELECT workItemId FROM approvals').all()).toEqual([{ workItemId: 1 }]);
    after.close();
  });

  it('migrates a database at version 150 to 151: keeps the reviews a work item waits on, a run holds, Reopen restores or Approve approved, and drops settled ones', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 150, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 150 - FIRST_VERSION).join(' ')}`);

    const items: Array<[number, string, string, number]> = [
      [1, 'in-review', 'none', 0],
      // Reopened before the upgrade, after its approved follow-up reported done: the settled review would open the gate.
      [2, 'finished', 'none', 0],
      [3, 'running', 'pending', 0],
      [4, 'done', 'kept', 0],
      [5, 'done', 'none', 0],
      [6, 'failed', 'none', 1],
      [7, 'queued', 'none', 1],
      [8, 'blocked', 'none', 0],
    ];
    const raw = new DatabaseSync(path);
    raw.exec(items.map(([id, status, state, approved]) => `INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (${id}, 'github', 'o/r#${id}', 'T', 'u${id}', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (${id}, ${id}, '${status}', 1);
      INSERT INTO approvals (workItemId, prompt, summary, state, approved) VALUES (${id}, '/publish', 'S${id}', '${state}', ${approved});`).join('\n'));
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(items.filter(([id]) => store.work.approval(id) !== null).map(([id]) => id)).toEqual([1, 3, 4, 6, 7]);
    expect(store.work.approval(6)).toEqual({ workItemId: 6, prompt: '/publish', caption: null, summary: 'S6', draft: null, state: 'none', approved: true, sessionId: null, sending: null });
    store.close();
  });

  it('migrates a database at version 151 to 152: New session task sessions offer review and done, other ad-hoc sessions keep their offers, and the interactive flag is gone', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 151, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 151 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', '1', 'New session', '', 1, 0, 'p', 'D:/a'), (2, 'adhoc', '2', 'Fix it', '', 1, 0, 'p', 'D:/a');
      INSERT INTO workItems (id, ticketId, status, createdAt, interactive) VALUES (1, 1, 'running', 1, 1), (2, 2, 'running', 1, 0), (3, 2, 'done', 1, 0);
      DELETE FROM workItems WHERE id = 3;
      INSERT INTO approvals (workItemId, prompt, summary, state, approved) VALUES (2, '/publish', 'S', 'none', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, reports) VALUES
        ('s1', 1, 'task', 'claude', 'D:/a', 'ended', 1, 1, 1, 'stage,worktree,link'),
        ('s2', 1, 'task', 'claude', 'D:/a', 'idle', 2, 2, 0, ''),
        ('s3', 1, 'task', 'claude', 'D:/a', 'idle', 3, 3, 0, 'stage,done,link'),
        ('s4', 2, 'task', 'codex', 'D:/a', 'idle', 1, 1, 0, 'stage,worktree,done,link');
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, reports, parentId) VALUES ('c1', 1, 'child', 'codex', 'D:/a', 'idle', 1, 1, 0, 'link', 's3');`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(['s1', 's2', 's3', 'c1', 's4'].map((id) => store.sessions.session(id)!.reports)).toEqual([
      ['stage', 'worktree', 'link', 'done', 'review'],
      ['done', 'review'],
      ['stage', 'done', 'link', 'review'],
      // A child keeps its offers, and an ad-hoc item's approved follow-up offers no review.
      ['link'],
      ['stage', 'worktree', 'done', 'link'],
    ]);
    expect(store.work.workItem(1)).not.toHaveProperty('interactive');
    expect(store.work.approval(2)?.approved).toBe(true);
    // The work items' AUTOINCREMENT counter is kept, so a deleted work item's ID is not used again.
    expect(store.work.insertWorkItem({ ticketId: 1, playbook: null, status: 'done', createdAt: 2 } as never).id).toBe(4);
    store.close();

    const after = new DatabaseSync(path);
    expect(after.prepare("SELECT COUNT(*) AS columns FROM pragma_table_info('workItems') WHERE name = 'interactive'").get()).toEqual({ columns: 0 });
    after.close();
  });

  it('migrates a database at version 152 to 153: a review takes the task session of its latest logged review report made while that session was current, with its summary, else none, and loses it when that session goes', () => {
    const path = join(dir, 'volant.db');
    const long = 'x'.repeat(2500);
    const report = (summary: string | null, kind = 'review') => JSON.stringify({ type: 'report', report: { kind, ...(summary === null ? {} : { summary: summary.length > 2000 ? `${summary.slice(0, 2000)}…` : summary }) } });

    databaseAt(path, 152, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 152 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, 0, 'p', ''), (2, 'github', 'o/r#2', 'Two', 'u2', 1, 0, 'p', ''), (3, 'github', 'o/r#3', 'Three', 'u3', 1, 0, 'p', ''), (4, 'github', 'o/r#4', 'Four', 'u4', 1, 0, 'p', ''), (5, 'github', 'o/r#5', 'Five', 'u5', 1, 0, 'p', ''), (6, 'github', 'o/r#6', 'Six', 'u6', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'in-review', 1), (2, 2, 'in-review', 1), (3, 3, 'in-review', 1), (4, 4, 'in-review', 1), (5, 5, 'in-review', 1), (6, 6, 'in-review', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, currentAt, currents) VALUES
        ('a0', 1, 'setup', 'claude', 'D:/a', 'ended', 1, 1, 1, 1, '[1]'),
        ('a1', 1, 'task', 'claude', 'D:/a', 'ended', 2, 2, 1, 2, '[2]'),
        ('a2', 1, 'task', 'claude', 'D:/a', 'idle', 5, 5, 0, 5, '[5]'),
        ('b1', 2, 'task', 'claude', 'D:/b', 'idle', 2, 2, 0, 2, '[2]'),
        ('c1', 3, 'task', 'claude', 'D:/c', 'idle', 2, 2, 0, 2, '[2]'),
        ('d1', 4, 'task', 'claude', 'D:/d', 'idle', 2, 2, 0, 2, '[2]'),
        ('e1', 5, 'setup', 'claude', 'D:/e', 'idle', 2, 2, 0, 2, '[2]'),
        ('g2', 6, 'task', 'claude', 'D:/g', 'idle', 1, 1, 0, 1, '[1]'),
        ('g1', 6, 'task', 'claude', 'D:/g', 'idle', 5, 5, 0, 5, '[5]');
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, parentId, currentAt, currents) VALUES ('k1', 3, 'child', 'codex', 'D:/c', 'idle', 9, 9, 0, 'c1', 9, '[]');`);
    const event = raw.prepare("INSERT INTO events (at, type, actor, ticketId, workItemId, sessionId, refused, fact) VALUES (?, 'report', 'session', ?, ?, ?, ?, ?)");
    // 1: a1 reported the review and a2 replaced it since; a later refused report and an earlier one change nothing.
    event.run(3, 1, 1, 'a1', null, report('Old', 'approval'));
    event.run(4, 1, 1, 'a1', null, report('S1'));
    event.run(6, 1, 1, 'a2', 'Refused.', report('S1'));
    event.run(7, 1, 1, 'a2', null, report(null, 'progress'));
    // 2: the latest review report is not the stored review's, as History lost the one that was.
    event.run(3, 2, 2, 'b1', null, report('Older'));
    // 3: a child's report is never the review's; 4: History cut the summary; 5: only a setup session reported.
    event.run(3, 3, 3, 'c1', null, report(null));
    event.run(10, 3, 3, 'k1', null, report(null));
    event.run(3, 4, 4, 'd1', null, report(long));
    event.run(3, 5, 5, 'e1', null, report('S5'));
    // 6: g1, current since 5, reported the review; g2, which it replaced, reported one with the same summary later, which changed nothing.
    event.run(6, 6, 6, 'g1', null, report(null));
    event.run(8, 6, 6, 'g2', null, report(null));
    raw.exec(`INSERT INTO approvals (workItemId, prompt, summary, state, approved) VALUES (1, '/publish', 'S1', 'none', 0), (2, '/publish', 'S2', 'none', 0), (3, '/publish', NULL, 'none', 0), (4, '/publish', '${long}', 'none', 0), (5, '/publish', 'S5', 'none', 0), (6, '/publish', NULL, 'none', 0);`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect([1, 2, 3, 4, 5, 6].map((id) => store.work.approval(id)?.sessionId)).toEqual(['a1', null, 'c1', 'd1', null, 'g1']);
    expect(store.work.approval(1)?.sending).toBeNull();
    store.work.setApproval({ ...store.work.approval(2)!, sessionId: 'b1' });
    expect(store.work.approval(2)?.sessionId).toBe('b1');
    store.close();

    const after = new DatabaseSync(path);
    after.exec("PRAGMA foreign_keys = ON; DELETE FROM sessions WHERE id = 'a1';");
    expect(after.prepare('SELECT workItemId, sessionId FROM approvals WHERE workItemId <= 2 ORDER BY workItemId').all()).toEqual([{ workItemId: 1, sessionId: null }, { workItemId: 2, sessionId: 'b1' }]);
    after.close();
  });

  it('migrates a database at version 155 to 156: a gray tile is stored as gray, other colors and none kept, with the rows that reference a work item and its id sequence, and History logs canceled triages and releases', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 155, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 155 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'github', 'o/r#1', 'One', 'u1', 1, 0, 'p', ''), (2, 'github', 'o/r#2', 'Two', 'u2', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt, color, pinnedAt) VALUES (1, 1, 'unstarted', 1, 'grey', 5), (2, 2, 'done', 1, 'teal', NULL), (3, 2, 'running', 1, NULL, NULL), (4, 2, 'done', 1, 'grey', NULL);
      DELETE FROM workItems WHERE id = 4;
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'D:/a', 'idle', 1, 1, 0);
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, sessionId, triageId, fact) VALUES
        (1, 1, 'triage-cancelled', 'server', 1, 1, NULL, 3, '{"type":"triage-cancelled"}'),
        (2, 2, 'triage-cancelled', 'server', 1, 1, NULL, 4, '{"type":"triage-dropped"}'),
        (3, 3, 'release-cancelled', 'server', 1, 1, 's1', NULL, '{"type":"release-cancelled"}'),
        (4, 4, 'note', 'operator', 1, 1, NULL, NULL, '{"type":"note","text":"triage-cancelled"}');`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect([1, 2, 3].map((id) => store.work.workItem(id)?.color ?? null)).toEqual(['gray', 'teal', null]);
    expect([store.work.workItem(1)?.pinnedAt, store.sessions.session('s1')?.workItemId]).toEqual([5, 1]);
    // The next work item takes an id after the deleted highest one.
    expect(store.work.insertWorkItem({ ticketId: 1, playbook: null, status: 'done', createdAt: 2 } as never).id).toBe(5);
    store.close();

    const after = new DatabaseSync(path);
    expect(after.prepare('SELECT type, fact FROM events ORDER BY id').all().map((row) => [row['type'], row['fact']])).toEqual([
      ['triage-canceled', '{"type":"triage-canceled"}'],
      ['triage-canceled', '{"type":"triage-dropped"}'],
      ['release-canceled', '{"type":"release-canceled"}'],
      ['note', '{"type":"note","text":"triage-cancelled"}'],
    ]);
    expect(() => after.exec("UPDATE workItems SET color = 'grey' WHERE id = 1")).toThrow(/CHECK constraint failed/);
    expect(after.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'workItems' AND sql IS NOT NULL ORDER BY name").all().map((row) => row['name'])).toEqual(['workItemsByDoneAt', 'workItemsByStatus', 'workItemsByTicket', 'workItemsDone', 'workItemsOpenByTicket', 'workItemsPinned']);
    after.close();
  });

  it('migrates a database at version 161 to 162: a stored message is waiting in no queue', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 161, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 161 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', 'k', 't', '', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0);
      INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text, delivery, opId) VALUES (1, 'm1', 's1', 1, 2, 'typed', 'Hi.', 'open', 'op1');`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(store.conversations.openMessages()).toEqual([expect.objectContaining({ id: 'm1', delivery: 'open' })]);
    expect(store.conversations.message('m1')).not.toHaveProperty('queued');
    store.close();
  });

  it('migrates a database at version 157 to 158: held messages and grants stay messages, held ids go on after the deleted highest, and a request is a message or a new work item', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 157, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 157 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', 'k', 't', '', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1);
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0), ('s2', 1, 'task', 'claude', 'C:/r', 'idle', 1, 1, 0);
      INSERT INTO messageApprovals (id, sessionId, workItemId, environment, machine, target, text, at) VALUES (1, 's1', 1, 'b', 'laptop', 's-51', 'Hi.', 2), (2, 's2', 1, 'b', 'laptop', 's-52', 'Bye.', 3);
      DELETE FROM messageApprovals WHERE id = 2;
      INSERT INTO messageGrants (workItemId, environment, at) VALUES (1, 'b', 4);`);
    raw.close();

    const store = Store.open(path);
    expect(version(path)).toBe(SCHEMA_VERSION);
    expect(store.approvals.all()).toEqual([{ id: 1, sessionId: 's1', workItemId: 1, environment: 'b', machine: 'laptop', kind: 'message', target: 's-51', options: null, text: 'Hi.', at: 2 }]);
    expect([store.approvals.granted(1, 'b', 'message'), store.approvals.granted(1, 'b', 'new')]).toEqual([true, false]);
    expect(store.approvals.hold({ sessionId: 's2', workItemId: 1, environment: 'b', machine: 'laptop', kind: 'new', target: null, options: { harness: 'codex', folder: 'D:/git/app' }, text: 'Go.', at: 5 })).toMatchObject({ id: 3, options: { harness: 'codex', folder: 'D:/git/app' } });
    store.close();

    const after = new DatabaseSync(path);
    expect(() => after.exec("INSERT INTO messageApprovals (sessionId, workItemId, environment, machine, kind, target, options, text, at) VALUES ('s9', 1, 'b', 'laptop', 'new', 's-1', NULL, 'x', 1)")).toThrow(/CHECK constraint failed/);
    expect(() => after.exec("INSERT INTO messageApprovals (sessionId, workItemId, environment, machine, kind, target, options, text, at) VALUES ('s9', 1, 'b', 'laptop', 'message', 's-1', '{}', 'x', 1)")).toThrow(/CHECK constraint failed/);
    after.close();
  });

  it('rolls a migration back, leaving the database at the version before it, when a row then references a missing one, as foreign keys are off while it runs', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 140, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 140 - FIRST_VERSION).join(' ')}`);

    // A message whose session is gone, which only a migration with foreign keys off could leave.
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA foreign_keys = OFF; INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text) VALUES (1, 'm1', 'gone', 1, 3, 'typed', 'Hello');");
    raw.close();

    expect(() => Store.open(path)).toThrow('Migration 141 left a row that references a missing one.');
    expect(version(path)).toBe(140);

    const after = new DatabaseSync(path);
    expect(after.prepare("SELECT COUNT(*) AS columns FROM pragma_table_info('messages') WHERE name = 'fromSession'").get()).toEqual({ columns: 0 });
    after.close();
  });

  it('migrates a database at version 154 to 155: a session keeps the name its reply gives it, none for an existing one, across a reopen, and a Codex thread name stops counting as given', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 154, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 154 - FIRST_VERSION).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, project, repoRoot) VALUES (1, 'adhoc', '1', 'New session', 'u1', 1, 0, 'p', ''), (2, 'adhoc', '2', 'Try again', 'u2', 1, 0, 'p', ''), (3, 'adhoc', '3', 'Renamed', 'u3', 1, 0, 'p', ''), (4, 'adhoc', '4', 'Handed off', 'u4', 1, 0, 'p', '');
      INSERT INTO workItems (id, ticketId, status, createdAt, titleOrigin) VALUES (1, 1, 'running', 1, NULL), (2, 2, 'running', 1, 'harness-manual'), (3, 3, 'running', 1, 'harness-manual'), (4, 4, 'running', 1, 'harness-manual');
      INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released, currentAt, currents) VALUES ('a1', 1, 'task', 'claude', 'D:/a', 'idle', 1, 1, 0, 1, '[1]'),
        ('b1', 2, 'task', 'codex', 'D:/b', 'idle', 1, 1, 0, 1, '[1]'), ('c1', 3, 'task', 'codex', 'D:/c', 'idle', 1, 1, 0, 1, '[1]'), ('c2', 3, 'task', 'claude', 'D:/c', 'idle', 2, 2, 0, 2, '[2]'),
        ('d1', 4, 'task', 'codex', 'D:/d', 'idle', 1, 1, 0, 1, '[1]'), ('d2', 4, 'task', 'antigravity', 'D:/d', 'idle', 2, 2, 0, 2, '[2]');`);
    raw.close();

    const store = Store.open(path);
    expect(store.sessions.session('a1')?.title).toBeNull();
    // A Codex thread's name no longer counts as one given in the harness, also after a handoff to Antigravity; a work item a Claude session also
    // ran in keeps its name as given.
    expect([1, 2, 3, 4].map((id) => store.work.workItem(id)?.titleOrigin)).toEqual([null, 'harness-auto', 'harness-manual', 'harness-auto']);
    store.sessions.updateSession('a1', { title: 'Fix the plug icon' });
    store.close();

    const reopened = Store.open(path);
    expect(reopened.sessions.session('a1')?.title).toBe('Fix the plug icon');
    reopened.close();
  });

  it('enforces foreign keys again once the migrations ran', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 140, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 140 - FIRST_VERSION).join(' ')}`);
    const store = Store.open(path);

    expect(() => store.sessions.insertSession({ id: 'c1', workItemId: 9, kind: 'task', harness: 'claude', nativeSessionId: null, shortId: null, cwd: 'C:/r', state: 'starting', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] })).toThrow(/FOREIGN KEY constraint failed/);
    store.close();
  });

  it('opens a database at the current version as it is', () => {
    const path = join(dir, 'volant.db');

    migrated.write(path);

    const raw = new DatabaseSync(path);
    const objects = raw.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
    raw.close();

    Store.open(path, { project: 'p' }).close();

    const after = new DatabaseSync(path);
    expect([after.prepare('PRAGMA user_version').get()!['user_version'], after.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all()]).toEqual([SCHEMA_VERSION, objects]);
    after.close();
  });

  it('leaves a database at version 112 unchanged when its migration fails', () => {
    const path = join(dir, 'volant.db');

    // A column of the migration's name already there makes it fail.
    databaseAt(path, 112, `${RECORDED_SCHEMA}; ALTER TABLE workItems ADD COLUMN name TEXT`);

    expect(() => Store.open(path, { project: 'p' })).toThrow(/duplicate column name: name/);
    expect(version(path)).toBe(112);
    // The failed open closed its connection, so the file can be removed.
    rmSync(path);
  });

  it("refuses through openReadOnly a database at version 112, which the server's own open migrates first", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 112);

    expect(() => Store.openReadOnly(path)).toThrow(expect.objectContaining({ message: "The database is schema version 112, and this build needs version 169. Start this build's server (server.js start), which migrates it.", version: 112 }));
    expect(version(path)).toBe(112);
    rmSync(path);
  });

  const journal = (path: string): unknown => {
    const raw = new DatabaseSync(path);

    try {
      return raw.prepare('PRAGMA journal_mode').get()!['journal_mode'];
    } finally {
      raw.close();
    }
  };

  const refusals = [
    [111, 'The database is schema version 111, and this build needs version 169. Install the build tagged last-migrations (git checkout last-migrations, then npm run install-local) and start it (server.js start), which migrates the database to version 112, then install this build.'],
    [170, 'The database is schema version 170, and this build needs version 169. A newer build wrote it: install that build or a newer one.'],
  ] as const;

  it.each(refusals.flatMap(([at, message]) => [['open', at, message], ['openReadOnly', at, message]] as const))(
    'refuses through %s a database at version %i, saying which version it is, which this build needs and how to get there, and leaves it unchanged',
    (open, at, message) => {
      const path = join(dir, 'volant.db');

      databaseAt(path, at);

      expect(() => Store[open](path)).toThrow(expect.objectContaining({ name: 'Error', message, version: at }));
      expect([version(path), journal(path)]).toEqual([at, 'delete']);
      // The refused open closed its connection, so the file can be removed.
      rmSync(path);
    },
  );

  it('refuses a file with tables and no version, and leaves it unchanged', () => {
    const path = join(dir, 'other.db');

    databaseAt(path, 0, 'CREATE TABLE notes (text TEXT)');

    expect(() => Store.open(path)).toThrow(/^The database is schema version 0, and this build needs version 169\./);

    const raw = new DatabaseSync(path);
    expect([raw.prepare('SELECT name FROM sqlite_master').all(), raw.prepare('PRAGMA journal_mode').get()]).toEqual([[{ name: 'notes' }], { journal_mode: 'delete' }]);
    raw.close();
  });

  it.each(['open', 'openReadOnly'] as const)('closes the file when %s fails on a current-version database missing a table', (open) => {
    const path = join(dir, 'broken.db');

    databaseAt(path, SCHEMA_VERSION, `${RECORDED_SCHEMA}; ${MIGRATIONS.join(' ')} DROP TABLE pageSessions`);

    expect(() => Store[open](path)).toThrow(/no such table: pageSessions/);
    // An open connection would hold the file on Windows.
    rmSync(path);
  });

  it("records a source's default repository once it has tickets, keeps one already recorded, and gives its bare-key tickets with no repository that repository and their number", () => {
    const path = join(dir, 'repositories.db');

    migrated.write(path);

    const db = new DatabaseSync(path);
    // Ticket 1 is closed and has no repository, as tickets stored before repositories do; ticket 2 names another repository; ticket 3 is another source's.
    db.exec(`INSERT INTO sourceDefaultRepositories (source, repo) VALUES ('zoho-repos', 'acme/desk');
      INSERT INTO tickets (id, source, sourceKey, ref, repo, number, title, url, assigned, repoRoot) VALUES
        (1, 'github', '17', '#17', '', '', 'Closed', '', 0, ''),
        (2, 'github', 'acme/tools#3', 'acme/tools#3', 'acme/tools', '3', 'Another repository', '', 1, ''),
        (3, 'personal', '5', '#5', '', '', 'Another source', '', 1, '');`);
    db.close();

    const opened = Store.open(path);

    opened.work.fillDefaultRepository('github', 'acme/widgets');
    opened.work.fillDefaultRepository('zoho-repos', 'acme/other');
    opened.work.fillDefaultRepository('empty', 'acme/none');
    expect([1, 2, 3].map((id) => [opened.work.ticket(id)?.repo, opened.work.ticket(id)?.number])).toEqual([['acme/widgets', '17'], ['acme/tools', '3'], ['', '']]);
    expect(opened.work.defaultRepositories()).toEqual({ github: 'acme/widgets', 'zoho-repos': 'acme/desk' });
    opened.close();
  });

  it("checks a work item's status and a session's kind, state and outcome, and keeps one work item that is not done per ticket", () => {
    const db = migrated.connect();

    try {
      db.exec(ownersSql([1, 2], { s1: 1, s2: 2 }));
      // Every status and state the types name is stored, and any other value is refused.
      const statuses = { triaging: true, unstarted: true, queued: true, setup: true, running: true, 'in-review': true, finished: true, blocked: true, failed: true, done: true } satisfies Record<WorkItemStatus, true>;
      const states = { starting: true, running: true, waiting: true, idle: true, failed: true, ended: true } satisfies Record<SessionState, true>;
      for (const status of Object.keys(statuses)) {
        db.prepare('UPDATE workItems SET status = ? WHERE id = 2').run(status);
      }
      for (const state of Object.keys(states)) {
        db.prepare("UPDATE sessions SET state = ? WHERE id = 's2'").run(state);
      }
      expect(() => db.exec("UPDATE workItems SET status = 'paused' WHERE id = 2")).toThrow(/CHECK constraint failed: status IN/);
      expect(() => db.exec("UPDATE sessions SET state = 'paused' WHERE id = 's2'")).toThrow(/CHECK constraint failed: state IN/);
      expect(() => db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (2, 'Running', 1)")).toThrow(/CHECK constraint failed: status IN/);
      const kinds = { setup: true, task: true } satisfies Record<Exclude<SessionKind, 'child'>, true>;
      const outcomes = { done: true, failed: true, stopped: true, opened: true } satisfies Record<SessionOutcome, true>;
      for (const kind of Object.keys(kinds)) {
        db.prepare("UPDATE sessions SET kind = ? WHERE id = 's2'").run(kind);
      }
      // A child session names its parent, and only a child does.
      expect(() => db.exec("UPDATE sessions SET kind = 'child' WHERE id = 's2'")).toThrow(/CHECK constraint failed/);
      expect(() => db.exec("UPDATE sessions SET parentId = 's1' WHERE id = 's2'")).toThrow(/CHECK constraint failed/);
      db.exec("UPDATE sessions SET kind = 'child', parentId = 's1' WHERE id = 's2'");
      db.exec("UPDATE sessions SET kind = 'task', parentId = NULL WHERE id = 's2'");
      for (const outcome of [...Object.keys(outcomes), null]) {
        db.prepare("UPDATE sessions SET outcome = ? WHERE id = 's2'").run(outcome);
      }
      expect(() => db.exec("UPDATE sessions SET kind = 'pick' WHERE id = 's2'")).toThrow(/CHECK constraint failed: kind IN/);
      expect(() => db.exec("UPDATE sessions SET kind = 'Task' WHERE id = 's2'")).toThrow(/CHECK constraint failed: kind IN/);
      expect(() => db.exec("UPDATE sessions SET outcome = 'blocked' WHERE id = 's2'")).toThrow(/CHECK constraint failed: outcome IN/);
      // Ticket 1's work item 1 is not done: a second one is refused, a done one is kept, and once 1 is done another may start.
      expect(() => db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'unstarted', 1)")).toThrow(/UNIQUE constraint failed: workItems.ticketId/);
      db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'done', 1)");
      db.exec("UPDATE workItems SET status = 'done' WHERE id = 1");
      db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'unstarted', 1)");
      expect(db.prepare("SELECT status FROM workItems WHERE ticketId = 1 ORDER BY id").all().map((row) => row['status'])).toEqual(['done', 'done', 'unstarted']);
    } finally {
      db.close();
    }
  });

  it('lists ad-hoc keys with the ones an earlier server moved to a source', () => {
    const store = migrated.open();
    const ticket = { project: 'p', ref: '', sourceId: null, title: 'T', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' };

    store.work.insertTicket({ ...ticket, source: 'adhoc', sourceKey: '2' });
    store.work.insertTicket({ ...ticket, source: 'github', sourceKey: '117', adhocKey: '5' });

    expect(store.work.adhocKeys().sort()).toEqual(['2', '5']);
    store.close();
  });

  it('lists every native and retired ID of every session, ended ones too', () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ project: 'p', source: 'adhoc', sourceKey: 'k', ref: '#k', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: 1, lastPolledAt: null, repoRoot: '' } as never);
    const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 1 } as never);
    const session = { workItemId: item.id, kind: 'task', harness: 'claude', shortId: null, cwd: 'C:/r', stateAt: 1, startedAt: 1, released: false } as const;

    expect(store.sessions.nativeSessionIds()).toEqual(new Set());
    store.sessions.insertSession({ ...session, id: 's1', nativeSessionId: 'n3', state: 'ended', retiredIds: ['n1', 'n2'] } as never);
    store.sessions.insertSession({ ...session, id: 's2', nativeSessionId: null, state: 'starting', retiredIds: [] } as never);
    store.sessions.insertSession({ ...session, id: 's3', nativeSessionId: 't1', state: 'idle', retiredIds: [] } as never);

    expect(store.sessions.nativeSessionIds()).toEqual(new Set(['n1', 'n2', 'n3', 't1']));
    store.close();
  });

  it('keeps each source off until it is turned on, and keeps the latest state across reopening', () => {
    const path = join(dir, 'volant.db');

    migrated.write(path);

    const store = Store.open(path);

    expect(store.enabledSources()).toEqual(new Set());
    store.setSourceEnabled('github', true);
    store.setSourceEnabled('zoho', true);
    store.setSourceEnabled('zoho', false);
    store.close();

    const reopened = Store.open(path);

    expect(reopened.enabledSources()).toEqual(new Set(['github']));

    reopened.setSourceEnabled('forum', true);
    reopened.keepSourceStates(['forum', 'zoho']);
    expect(reopened.enabledSources()).toEqual(new Set(['forum']));
    reopened.keepSourceStates([]);
    expect(reopened.enabledSources()).toEqual(new Set());
    reopened.close();
  });

  it('finds the latest session with a Claude session ID', () => {
    const path = join(dir, 'native.db');
    migrated.write(path);
    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1)");
    raw.exec(
      "INSERT INTO sessions (id, workItemId, kind, harness, nativeSessionId, cwd, state, stateAt, startedAt, released) VALUES " +
        "('s1', 1, 'task', 'claude', 'n1', 'c', 'ended', 1, 1, 1), ('s2', 1, 'task', 'claude', 'n1', 'c', 'running', 2, 2, 0), ('s3', 1, 'task', 'claude', 'n2', 'c', 'running', 3, 3, 0)",
    );
    raw.close();

    const store = Store.open(path);

    expect(store.sessions.sessionByNativeId('n1')?.id).toBe('s2');
    expect(store.sessions.sessionByNativeId('n2')?.id).toBe('s3');
    expect(store.sessions.sessionByNativeId('n3')).toBeNull();
    store.close();
  });

  it('rolls back a transaction that throws', () => {
    const store = migrated.open();

    expect(() =>
      store.transaction(() => {
        store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'One', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(store.work.tickets('github')).toEqual([]);

    expect(store.transaction(() => store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '2', ref: '#2', repo: '', sourceId: null, title: 'Two', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' }).id)).toBe(1);
    expect(store.work.tickets('github')).toHaveLength(1);
  });

  it('throws when an update matches no row', () => {
    const store = migrated.open();

    expect(() => store.work.updateTicket(9, { title: 'x' })).toThrow('No tickets row with id 9.');
    expect(() => store.sessions.updateSession('nope', { released: true })).toThrow('No sessions row with id nope.');
  });

  it('reads a ticket\'s history: work items newest first, each with its sessions and triages, and pool triages, without contexts or prompts', () => {
    const path = join(dir, 'history.db');

    migrated.write(path);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, ''), (2, 'github', '2', 'b', 'u', 1, '')");
    raw.exec(
      "INSERT INTO workItems (id, ticketId, playbook, status, taskPrompt, createdAt) VALUES (1, 1, 'dev:review-pr', 'done', 'Review.', 10), (2, 1, 'dev:review-pr', 'running', 'Review again.', 20), (3, 2, 'dev:develop', 'running', NULL, 15)",
    );
    raw.exec(
      "INSERT INTO sessions (id, workItemId, kind, harness, cwd, state, stateAt, startedAt, released) VALUES ('t1', 1, 'task', 'claude', 'C:/r', 'ended', 1, 12, 0), ('s1', 1, 'setup', 'claude', 'C:/r', 'ended', 1, 11, 0), ('t2', 2, 'task', 'claude', 'C:/r', 'running', 1, 21, 0), ('x', 3, 'task', 'claude', 'C:/r', 'running', 1, 16, 0)",
    );
    raw.exec(
      "INSERT INTO triages (id, ticketId, workItemId, context, playbook, startedAt, endedAt, error) VALUES (1, 1, 1, 'Context one.', 'dev:review-pr', 10, 11, NULL), (2, 1, NULL, 'Pool context.', NULL, 5, 6, 'Timed out.'), (3, 1, 2, 'Context two.', 'dev:review-pr', 20, 21, NULL), (4, 2, 3, 'Other.', 'dev:develop', 15, 16, NULL)",
    );
    raw.close();

    const store = Store.open(path);
    const history = store.ticketHistory(1)!;

    expect(history.ticket.id).toBe(1);
    expect(history.workItems.map((item) => [item.id, item.sessions.map((session) => session.id), item.triages.map((triage) => triage.id)])).toEqual([
      [2, ['t2'], [3]],
      [1, ['s1', 't1'], [1]],
    ]);
    expect(history.poolTriages).toEqual([{ id: 2, ticketId: 1, workItemId: null, playbook: null, immediacy: null, severity: null, focus: null, model: null, startedAt: 5, endedAt: 6, error: 'Timed out.' }]);
    expect(history.workItems[0]).not.toHaveProperty('taskPrompt');
    expect(history.workItems[0]!.triages[0]).not.toHaveProperty('context');
    expect(store.ticketHistory(9)).toBeNull();
    store.close();
  });

  it("keeps a ticket's worktrees as a list, newest link first: a new path is added and a path linked again moves to the top", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'One', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/a', branch: '1-a', linkedBy: 'convention', linkedAt: 10 });
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/b', branch: null, linkedBy: 'report', linkedAt: 20 });
    expect(store.work.worktreesFor(ticket.id)).toEqual([
      { id: 2, ticketId: 1, path: 'D:/wt/b', branch: null, linkedBy: 'report', linkedAt: 20 },
      { id: 1, ticketId: 1, path: 'D:/wt/a', branch: '1-a', linkedBy: 'convention', linkedAt: 10 },
    ]);

    // The same folder spelled as git prints it on Windows is the same entry, which keeps its spelling, so its ticks and pick stay with it.
    store.work.linkWorktree({ ticketId: ticket.id, path: 'd:\\WT\\a\\', branch: '1-a', linkedBy: 'report', linkedAt: 30 }, 'win32');
    expect(store.work.worktreesFor(ticket.id)).toEqual([
      { id: 1, ticketId: 1, path: 'D:/wt/a', branch: '1-a', linkedBy: 'report', linkedAt: 30 },
      { id: 2, ticketId: 1, path: 'D:/wt/b', branch: null, linkedBy: 'report', linkedAt: 20 },
    ]);
    // B reported again in the same millisecond as A still lists first.
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/b', branch: null, linkedBy: 'report', linkedAt: 30 });
    expect(store.work.worktreesFor(ticket.id).map((one) => [one.path, one.linkedAt])).toEqual([['D:/wt/b', 31], ['D:/wt/a', 30]]);
    // B reported once more at that clock stays first.
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/b', branch: null, linkedBy: 'report', linkedAt: 30 });
    expect(store.work.worktreesFor(ticket.id).map((one) => [one.path, one.linkedAt])).toEqual([['D:/wt/b', 31], ['D:/wt/a', 30]]);
    expect(store.work.worktreesFor(99)).toEqual([]);
    store.close();
  });

  /** A path's newest use as the stack's branch rows read it: the work item and its title. */
  const use = (found: Map<string, { id: number; title: string }>, path: string) => {
    const one = found.get(path);

    return one === undefined ? null : { id: one.id, title: one.title };
  };

  it("finds the newest work item at a linked worktree's path", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ project: 'p', source: 'github', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'One', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    const item = (id: number) => ({ ticketId: ticket.id, playbook: 'dev', status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: id, statusAt: id, runStartedAt: null, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null }) as const;

    store.work.insertWorkItem({ ...item(1), status: 'done' });

    const newer = store.work.insertWorkItem(item(2));

    store.work.linkWorktree({ ticketId: ticket.id, path: '/wt/a', branch: '1-a', linkedBy: 'report', linkedAt: 0 });
    expect(use(store.work.workItemsAtWorktrees(['/wt/a']), '/wt/a')).toEqual({ id: newer.id, title: 'One' });
    expect(use(store.work.workItemsAtWorktrees(['/wt/b']), '/wt/b')).toBeNull();
    // On Windows a path stored with backslashes matches git's forward-slash spelling in any case, non-ASCII letters included.
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:\\Wörk\\wt-c\\', branch: '1-c', linkedBy: 'report', linkedAt: 0 });
    expect(use(store.work.workItemsAtWorktrees(['d:/wÖrk/WT-C'], 'win32'), 'd:/wÖrk/WT-C')).toEqual({ id: newer.id, title: 'One' });
    expect(use(store.work.workItemsAtWorktrees(['d:/wörk/wt'], 'win32'), 'd:/wörk/wt')).toBeNull();
    // Elsewhere case and backslashes count; only a trailing slash does not.
    store.work.linkWorktree({ ticketId: ticket.id, path: '/work/Wt-d/', branch: '1-d', linkedBy: 'report', linkedAt: 0 });
    expect(use(store.work.workItemsAtWorktrees(['/work/Wt-d'], 'linux'), '/work/Wt-d')).toEqual({ id: newer.id, title: 'One' });
    expect(use(store.work.workItemsAtWorktrees(['/work/wt-d'], 'linux'), '/work/wt-d')).toBeNull();
    // macOS compares as Linux does: a case-sensitive volume can hold both spellings, and these paths decide what a paired device may open.
    expect(use(store.work.workItemsAtWorktrees(['/work/Wt-d'], 'darwin'), '/work/Wt-d')).toEqual({ id: newer.id, title: 'One' });
    expect(use(store.work.workItemsAtWorktrees(['/work/wt-d'], 'darwin'), '/work/wt-d')).toBeNull();
  });

  it('tells apart worktree paths that differ only in case on Linux', () => {
    const store = migrated.open();
    const ticket = (key: string, title: string) => store.work.insertTicket({ project: 'p', source: 'github', sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    const item = (ticketId: number, id: number) => ({ ticketId, playbook: 'dev', status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: id, statusAt: id, runStartedAt: null, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null }) as const;
    const upper = ticket('1', 'Upper');
    const lower = ticket('2', 'Lower');
    const upperItem = store.work.insertWorkItem(item(upper.id, 1));
    // The newer work item is at the other path, so a case-insensitive match would find it first.
    store.work.insertWorkItem(item(lower.id, 2));
    store.work.linkWorktree({ ticketId: upper.id, path: '/work/Feature', branch: null, linkedBy: 'report', linkedAt: 0 }, 'linux');
    store.work.linkWorktree({ ticketId: lower.id, path: '/work/feature', branch: null, linkedBy: 'report', linkedAt: 0 }, 'linux');

    expect(use(store.work.workItemsAtWorktrees(['/work/Feature'], 'linux'), '/work/Feature')).toEqual({ id: upperItem.id, title: 'Upper' });
  });

  it("keeps a work item's web page tabs, replaces them whole, reads a malformed closed list as none, and drops them with the work item", () => {
    const path = join(dir, 'tabs.db');

    migrated.write(path);

    const store = Store.open(path);

    storeOwners(store, [7, 8]);
    expect(store.pageState.pageTabs(7)).toBeNull();
    store.pageState.setPageTabs(7, { tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] });
    expect(store.pageState.pageTabs(7)).toEqual({ tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] });
    store.pageState.setPageTabs(7, { tab: null, closed: [] });
    expect(store.pageState.pageTabs(7)).toEqual({ tab: null, closed: [] });
    expect(store.pageState.pageTabs(8)).toBeNull();
    // A choice for every work item.
    expect(store.pageState.pagePref('sample')).toBeNull();
    store.pageState.setPagePref('sample', 'browser');
    store.pageState.setPagePref('sample', 'status');
    expect(store.pageState.pagePref('sample')).toBe('status');
    store.close();

    const raw = new DatabaseSync(path);

    raw.exec("UPDATE pageTabs SET tab = 'status', closed = '[{\"path\":1},' WHERE workItemId = 7");
    raw.close();

    const again = Store.open(path);

    expect(again.pageState.pageTabs(7)).toEqual({ tab: 'status', closed: [] });
    again.deleteWorkItem(7);
    expect(again.pageState.pageTabs(7)).toBeNull();
    again.close();
  });

  it("keeps an artifact's first ID and time with its latest title and announcement when announced again, never moving that back, and removes it with its work item", () => {
    const store = migrated.open();

    storeOwners(store, [7, 8]);
    expect(store.conversations.artifacts(7)).toEqual([]);
    expect(store.conversations.announceArtifact(7, 'D:\\r\\report.md', null, null, 10)).toBe(true);
    expect(store.conversations.announceArtifact(7, 'D:\\r\\plan.md', 'Plan', 'plan', 11)).toBe(true);
    // The same announcement read again, or an earlier one, changes nothing, not even its title; a later one moves its time and takes its title.
    expect(store.conversations.announceArtifact(7, 'D:\\r\\report.md', null, null, 10)).toBe(false);
    expect(store.conversations.announceArtifact(7, 'D:\\r\\report.md', 'Older', null, 9)).toBe(false);
    expect(store.conversations.announceArtifact(7, 'D:\\r\\report.md', 'Report', 'research', 12)).toBe(true);
    expect(store.conversations.announceArtifact(7, 'D:\\r\\report.md', 'Stale', null, 11)).toBe(false);
    expect(store.conversations.announceArtifact(8, 'D:\\r\\report.md', null, null, 14)).toBe(true);
    expect(store.conversations.artifacts(7)).toEqual([
      { id: 1, path: 'D:\\r\\report.md', title: 'Report', kind: 'research', at: 10, announcedAt: 12, legacyName: null },
      { id: 2, path: 'D:\\r\\plan.md', title: 'Plan', kind: 'plan', at: 11, announcedAt: 11, legacyName: null },
    ]);
    store.deleteWorkItem(7);
    expect(store.conversations.artifacts(7)).toEqual([]);
    expect(store.conversations.artifacts(8)).toHaveLength(1);
    store.close();
  });

  it('keeps folders learned twice once per worktree and sorts them', () => {
    const store = migrated.open();

    expect(store.pageState.explorerFolders('D:\\wt\\a')).toEqual([]);
    expect(store.pageState.addExplorerFolder('D:\\wt\\a', 'out/reports', 10)).toBe(true);
    expect(store.pageState.addExplorerFolder('D:\\wt\\a', 'build/notes', 11)).toBe(true);
    expect(store.pageState.addExplorerFolder('D:\\wt\\a', 'out/reports', 12)).toBe(false);
    expect(store.pageState.addExplorerFolder('D:\\wt\\b', 'tmp', 13)).toBe(true);
    expect(store.pageState.explorerFolders('D:\\wt\\a')).toEqual(['build/notes', 'out/reports']);
    expect(store.pageState.explorerFolders('D:\\wt\\b')).toEqual(['tmp']);
    store.close();
  });

  it("keeps each project's recent folders newest first, each once, up to RECENT_FOLDER_COUNT", () => {
    const store = migrated.open();
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

    expect(store.pageState.recentFolders('acme')).toEqual([]);
    store.pageState.rememberFolders('acme', ['D:/a', 'D:/b'], same);
    store.pageState.rememberFolders('acme', ['d:/B'], same);
    expect(store.pageState.recentFolders('acme')).toEqual(['d:/B', 'D:/a']);
    expect(store.pageState.recentFolders('contoso')).toEqual([]);
    store.pageState.rememberFolders('acme', Array.from({ length: 12 }, (_, i) => `D:/f${i}`), same);
    expect(store.pageState.recentFolders('acme')).toHaveLength(RECENT_FOLDER_COUNT);
    expect(store.pageState.recentFolders('acme')[0]).toBe('D:/f0');
    store.pageState.setPagePref('recentFolders:acme', '{broken');
    expect(store.pageState.recentFolders('acme')).toEqual([]);
    store.close();
  });

  it("offers a project with no history none of the recent folders kept before projects kept their own, and moves a project's on Rename key", () => {
    const store = migrated.open();
    const same = (a: string, b: string) => a === b;

    store.pageState.setPagePref('recentFolders', JSON.stringify(['D:/old']));
    expect(store.pageState.recentFolders('acme')).toEqual([]);
    store.pageState.rememberFolders('acme', ['D:/new'], same);
    expect(store.pageState.recentFolders('acme')).toEqual(['D:/new']);
    store.pageState.moveRecentFolders('acme', 'acme-shop');
    expect(store.pageState.recentFolders('acme-shop')).toEqual(['D:/new']);
    expect(store.pageState.pagePref('recentFolders:acme')).toBeNull();
    // A key a removed project left recent folders under takes none of them from a project that had none.
    store.pageState.setPagePref('recentFolders:gone', JSON.stringify(['D:/removed']));
    store.pageState.moveRecentFolders('acme', 'gone');
    expect(store.pageState.pagePref('recentFolders:gone')).toBeNull();
    store.close();
  });

  it("keeps a work item's viewed ticks by path at a content hash, clears one, and drops them with the work item", () => {
    const store = migrated.open();

    storeOwners(store, [7, 8]);
    expect(store.pageState.viewedFiles(7, '')).toEqual(new Map());
    store.pageState.setViewedFile(7, '', 'src/a.ts', 'h1', 10);
    store.pageState.setViewedFile(7, '', 'src/b.ts', 'h2', 11);
    store.pageState.setViewedFile(7, '', 'src/a.ts', 'h3', 12);
    store.pageState.setViewedFile(8, '', 'src/a.ts', 'other', 13);
    expect(store.pageState.viewedFiles(7, '')).toEqual(new Map([['src/a.ts', 'h3'], ['src/b.ts', 'h2']]));
    store.pageState.setViewedFile(7, '', 'src/b.ts', null, 14);
    expect(store.pageState.viewedFiles(7, '')).toEqual(new Map([['src/a.ts', 'h3']]));
    // A commit range's ticks are kept apart from the changes to disk, cleared on their own, and dropped with the work item too.
    store.pageState.setViewedFile(7, '', 'src/a.ts', 'c1', 15, 'b..c');
    store.pageState.setViewedFile(7, '', 'src/b.ts', 'c2', 15, 'b..c');
    expect(store.pageState.viewedFiles(7, '', 'b..c')).toEqual(new Map([['src/a.ts', 'c1'], ['src/b.ts', 'c2']]));
    expect(store.pageState.viewedFiles(7, '')).toEqual(new Map([['src/a.ts', 'h3']]));
    store.pageState.setViewedFile(7, '', 'src/a.ts', null, 16, 'b..c');
    expect(store.pageState.viewedFiles(7, '', 'b..c')).toEqual(new Map([['src/b.ts', 'c2']]));
    expect(store.pageState.viewedFiles(7, '')).toEqual(new Map([['src/a.ts', 'h3']]));
    store.deleteWorkItem(7);
    expect(store.pageState.viewedFiles(7, '', 'b..c')).toEqual(new Map());
    expect(store.pageState.viewedFiles(7, '')).toEqual(new Map());
    expect(store.pageState.viewedFiles(8, '')).toEqual(new Map([['src/a.ts', 'other']]));
    store.close();
  });

  it('lists the sign-in stored last first, and keeps it when trimming, of several stored in the same millisecond', () => {
    const store = migrated.open();

    store.access.savePageSession('b', 100);
    store.access.savePageSession('a', 100);
    store.access.savePageSession('c', 100);
    expect(store.access.pageSessions().map((one) => one.hash)).toEqual(['c', 'a', 'b']);
    store.access.trimPageSessions(0, 1);
    expect(store.access.pageSessions().map((one) => one.hash)).toEqual(['c']);
    store.close();
  });

  it('keeps web page sign-ins by hash, records their use, forgets one or all, and trims the stale and the oldest past the limit', () => {
    const store = migrated.open();

    store.access.savePageSession('a', 100);
    store.access.savePageSession('b', 200);
    store.access.savePageSession('c', 300);
    store.access.savePageSession('a', 400);
    expect(store.access.pageSession('a')).toEqual({ hash: 'a', createdAt: 100, usedAt: 400, label: '', host: null, login: null, pageOrigin: null, via: null, name: null, enabled: true });
    expect(store.access.pageSession('missing')).toBeNull();
    expect(store.access.pageSessions().map((one) => one.hash)).toEqual(['a', 'c', 'b']);
    // Used before 250, or not among the 2 used last.
    store.access.trimPageSessions(250, 2);
    expect([store.access.pageSession('a'), store.access.pageSession('b'), store.access.pageSession('c')]).toEqual([{ hash: 'a', createdAt: 100, usedAt: 400, label: '', host: null, login: null, pageOrigin: null, via: null, name: null, enabled: true }, null, { hash: 'c', createdAt: 300, usedAt: 300, label: '', host: null, login: null, pageOrigin: null, via: null, name: null, enabled: true }]);
    store.access.trimPageSessions(0, 1);
    expect(store.access.pageSession('c')).toBeNull();
    store.access.savePageSession('d', 500);
    expect(store.access.deletePageSessions('a')).toBe(1);
    expect(store.access.deletePageSessions('a')).toBe(0);
    store.access.savePageSession('e', 600);
    expect(store.access.deletePageSessions()).toBe(2);
    expect(store.access.pageSession('e')).toBeNull();
    store.close();
  });

  it('keeps a paired device with its name, host and login, and a later use changes only when it was used', () => {
    const store = migrated.open();

    store.access.savePageSession('p', 100, { label: 'Android · Chrome', host: 'pc.tailnet.ts.net', login: 'alex@example.com' });
    store.access.savePageSession('p', 900, { label: 'other', host: 'other.ts.net', login: 'mallory@example.com' });
    expect(store.access.pageSession('p')).toEqual({ hash: 'p', createdAt: 100, usedAt: 900, label: 'Android · Chrome', host: 'pc.tailnet.ts.net', login: 'alex@example.com', pageOrigin: null, via: null, name: null, enabled: true });
    expect(store.access.pageSessions()).toEqual([store.access.pageSession('p')]);
    store.close();
  });

  it('renames a page session only from its current name', () => {
    const store = migrated.open();

    store.access.savePageSession('p', 100);
    expect(store.access.renamePageSession('p', 'Windows · Edge', 'Mac · Safari')).toBe(false);
    expect(store.access.renamePageSession('p', '', 'Windows · Edge')).toBe(true);
    // A second rename from the name it had loses to the first.
    expect(store.access.renamePageSession('p', '', 'Linux · Firefox')).toBe(false);
    expect(store.access.renamePageSession('missing', '', 'Windows · Edge')).toBe(false);
    expect(store.access.pageSession('p')).toMatchObject({ label: 'Windows · Edge', usedAt: 100 });
    store.close();
  });

});
