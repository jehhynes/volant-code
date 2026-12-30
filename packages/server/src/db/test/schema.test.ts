import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { FIRST_VERSION, MIGRATIONS, SCHEMA, SCHEMA_VERSION } from '../schema.js';
import { RECORDED_SCHEMA } from './recordedSchema.js';

/** A statement as SQLite stores it, without comments, quotes around names, or spacing that changes nothing; string literals stay as written. */
function normalized(sql: string | null): string | null {
  return sql === null
    ? null
    : sql
        .split(/('(?:[^']|'')*')/)
        .map((part, index) =>
          index % 2 === 1
            ? part
            : part
                .replace(/--[^\n]*/g, '')
                .replaceAll('"', '')
                .replace(/\s+/g, ' ')
                .replace(/\s*([(),])\s*/g, '$1'),
        )
        .join('')
        .trim();
}

/** Every table, column, type, default, key, constraint, index and trigger of `db`, by name. */
function shape(db: DatabaseSync): unknown {
  const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name").all();
  const tables = objects.filter((one) => one['type'] === 'table').map((one) => String(one['name']));

  return {
    objects: objects.map((one) => ({ ...one, sql: normalized(one['sql'] as string | null) })),
    tables: Object.fromEntries(
      tables.map((table) => [
        table,
        {
          list: db.prepare(`PRAGMA table_list(${table})`).all(),
          columns: db.prepare(`PRAGMA table_xinfo(${table})`).all(),
          foreignKeys: db.prepare(`PRAGMA foreign_key_list(${table})`).all(),
          indexes: db
            .prepare(`PRAGMA index_list(${table})`)
            .all()
            .sort((a, b) => String(a['name']).localeCompare(String(b['name'])))
            .map((index) => ({ ...index, seq: null, columns: db.prepare(`PRAGMA index_xinfo(${String(index['name'])})`).all() })),
        },
      ]),
    ),
  };
}

/** A database holding `sql`'s schema. */
function schemaOf(sql: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');

  db.exec(sql);
  return db;
}

describe('the current schema', () => {
  it('equals the schema the migration chain reached at version 112 with the later migrations run on it: every table, column, type, default, constraint, key, index and trigger', () => {
    const recorded = schemaOf(`${RECORDED_SCHEMA}; ${MIGRATIONS.join(' ')}`);
    const current = schemaOf(SCHEMA);

    try {
      expect([FIRST_VERSION, SCHEMA_VERSION]).toEqual([112, 169]);
      expect(shape(current)).toEqual(shape(recorded));
    } finally {
      current.close();
      recorded.close();
    }
  });

  // Each changes one thing the comparison must see; a mutation that no longer matches the schema's text fails before it compares.
  it.each([
    ['a column removed', 'blockers TEXT NOT NULL DEFAULT \'[]\',', ''],
    ['a type changed', 'lastPolledAt INTEGER,', 'lastPolledAt TEXT,'],
    ['a default changed', "state TEXT NOT NULL DEFAULT 'none'", "state TEXT NOT NULL DEFAULT 'kept'"],
    ['a check dropped', " CHECK (kind IN ('setup', 'task', 'child'))", ''],
    ['a cascade dropped', 'sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE', 'sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id)'],
    ['an index dropped', 'CREATE INDEX ticketsByPool ON tickets (pool);', ''],
    ['a uniqueness dropped', ',\n    UNIQUE (ticketId, target)', ''],
    ['a table added whose name starts like an internal one', 'CREATE TABLE tickets (', 'CREATE TABLE sqliteX (a); CREATE TABLE tickets ('],
    ['a partial index condition changed', "WHERE status != 'done';", "WHERE status != 'failed';"],
    ['AUTOINCREMENT dropped', 'attempt INTEGER PRIMARY KEY AUTOINCREMENT,', 'attempt INTEGER PRIMARY KEY,'],
    ["a migration's column left out", '    name TEXT,\n    icon TEXT,\n', '    name TEXT,\n'],
    ["a migration's check dropped", " CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'gray'))", ''],
    ["a migration's index dropped", 'CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;', ''],
    ["a migration's mode check dropped", " CHECK (mode IS NULL OR mode IN ('terminal', 'structured'))", ''],
    ["a migration's list key changed", '    UNIQUE (ticketId, path)\n', '    UNIQUE (ticketId)\n'],
    ["a migration's partial index dropped", 'CREATE UNIQUE INDEX worktreeViewsPicked ON worktreeViews (workItemId) WHERE picked = 1;', ''],
    ["a migration's key column left out", 'PRIMARY KEY (workItemId, worktree, range, path)', 'PRIMARY KEY (workItemId, range, path)'],
  ])('differs from the recorded schema with %s', (_name, from, to) => {
    const mutated = SCHEMA.replace(from, to);
    const recorded = schemaOf(`${RECORDED_SCHEMA}; ${MIGRATIONS.join(' ')}`);
    const current = schemaOf(mutated);

    try {
      expect(mutated).not.toBe(SCHEMA);
      expect(shape(current)).not.toEqual(shape(recorded));
    } finally {
      current.close();
      recorded.close();
    }
  });
});

describe('migration 164', () => {
  it('takes a work item whose review Approve used out of review, blocked where its run had ended, and drops a used review kept for Reopen', () => {
    const db = schemaOf(`
      CREATE TABLE workItems (id INTEGER PRIMARY KEY, status TEXT NOT NULL, error TEXT, readyAt INTEGER);
      CREATE TABLE approvals (workItemId INTEGER, state TEXT NOT NULL, approved INTEGER NOT NULL, sending TEXT, taken INTEGER NOT NULL DEFAULT 0 CHECK (taken IN (0, 1) AND (taken = 0 OR sending IS NOT NULL)));
    `);
    const rows: [string, string | null, number | null, string, number, string | null, number][] = [
      ['in-review', null, 5, 'none', 0, null, 0], // open
      ['running', null, 5, 'pending', 0, null, 0], // open, a reply's turn
      ['in-review', null, 5, 'none', 0, 'm-1', 0], // on its way
      ['in-review', null, 5, 'none', 0, 'm-1', 1], // between turns
      ['running', null, 5, 'pending', 0, 'm-1', 1], // in its turn
      ['in-review', 'The turn failed.', 5, 'none', 0, 'm-1', 1],
      ['blocked', 'Still assigned.', 5, 'none', 0, 'm-1', 1],
      ['queued', null, 5, 'none', 1, null, 0], // approved in a new session
      ['done', null, 5, 'kept', 0, 'm-1', 1],
      ['done', null, 5, 'kept', 0, null, 0], // open when it became done
    ];

    try {
      rows.forEach(([status, error, readyAt, state, approved, sending, taken], id) => {
        db.prepare('INSERT INTO workItems VALUES (?, ?, ?, ?)').run(id, status, error, readyAt);
        db.prepare('INSERT INTO approvals VALUES (?, ?, ?, ?, ?)').run(id, state, approved, sending, taken);
      });
      db.exec(MIGRATIONS[164 - FIRST_VERSION - 1]!);
      expect(db.prepare('SELECT status, readyAt, state, sending FROM workItems JOIN approvals ON workItemId = id ORDER BY id').all().map((row) => Object.values(row))).toEqual([
        ['in-review', 5, 'none', null],
        ['running', 5, 'pending', null],
        ['blocked', null, 'none', 'm-1'],
        ['blocked', null, 'none', 'm-1'],
        ['running', null, 'none', 'm-1'],
        ['blocked', null, 'none', 'm-1'],
        ['blocked', null, 'none', 'm-1'],
        ['queued', null, 'none', null],
        ['done', 5, 'none', 'm-1'],
        ['done', 5, 'kept', null],
      ]);
    } finally {
      db.close();
    }
  });
});

describe('migration 169', () => {
  it('marks a session at the limit of 500 items, or short of it by messages that were not sent, as one whose record may hold more, and no shorter one', () => {
    const db = schemaOf('CREATE TABLE sessions (id TEXT); CREATE TABLE messages (sessionId TEXT); CREATE TABLE replies (sessionId TEXT);');

    try {
      db.exec("INSERT INTO sessions VALUES ('full'), ('unsent'), ('short')");
      for (let at = 0; at < 499; at++) db.exec(`INSERT INTO replies VALUES ('full'), ('unsent')${at < 480 ? ", ('short')" : ''}`);
      db.exec("INSERT INTO messages VALUES ('full')");
      db.exec(MIGRATIONS[169 - FIRST_VERSION - 1]!);
      expect(db.prepare('SELECT id, prunedTo FROM sessions ORDER BY id').all().map((row) => Object.values(row))).toEqual([['full', ''], ['short', null], ['unsent', '']]);
    } finally {
      db.close();
    }
  });
});
