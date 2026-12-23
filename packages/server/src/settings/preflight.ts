// The startup step that gives every ticket and every settings entry its project (docs/architecture.md § Server lifecycle): it runs before
// the store opens, on a database the migration that adds `tickets.project` has not reached, and on a new install.
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HarnessDeclarations } from '@volant/domain/contract/harness';
import { parseSettings, PROJECT_ENTRY_KEY } from '@volant/domain/settings/settings';
import { retirePermissionModes } from '@volant/domain/settings/retiredModes';
import { endSentence } from '@volant/domain/sentence';
import { FIRST_VERSION, TICKET_PROJECT_VERSION } from '../db/schema.js';
import { readText, settingsPath, writeAtomic } from './config.js';

/** The project a file without one gets. */
export const DEFAULT_PROJECT = { key: 'default', name: 'My project' };

/** The copy of volant.db the preflight makes before the migration stamps its tickets. */
export const PREFLIGHT_BACKUP = `volant.db.before-${TICKET_PROJECT_VERSION}`;

/** Why the server does not start; nothing has been changed. */
export class PreflightStop extends Error {}

/** The settings sections whose entries each name their project: maps by name, and `repos`, a list. */
const ENTRY_SECTIONS = ['sources', 'schedules', 'playbooks'] as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The database's schema version: null for a new install, which has no file or an empty one. Reading it writes nothing, though opening a
 * database in WAL mode may recover its log.
 */
export function databaseVersion(path: string): number | null {
  if (!existsSync(path)) {
    return null;
  }

  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  const db = new Database(path);

  try {
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

    return version === 0 && db.prepare('SELECT 1 FROM sqlite_master').get() === undefined ? null : version;
  } finally {
    db.close();
  }
}

/**
 * Copies the database beside it with `VACUUM INTO`, which reads committed rows from its log too, under a scratch name that is renamed once the
 * copy is whole; a copy an earlier start made is kept.
 */
function backUp(database: string, log: (line: string) => void): void {
  const target = join(database, '..', PREFLIGHT_BACKUP);
  const scratch = `${target}.partial`;

  if (existsSync(target)) {
    log(`Kept ${target}, the copy an earlier start made before the migration.`);
    return;
  }

  rmSync(scratch, { force: true });

  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  const db = new Database(database);

  try {
    db.prepare('VACUUM INTO ?').run(scratch);
  } finally {
    db.close();
  }

  renameSync(scratch, target);

  log(`Copied volant.db to ${target} before giving its tickets their project.`);
}

/** `value` with `key` written into `projectKey` on every entry of `sources`, `schedules`, `playbooks` and `repos` that names none. */
function stamped(value: Json, key: string): Json {
  const stamp = (entry: unknown): unknown => (isObject(entry) && entry[PROJECT_ENTRY_KEY] === undefined ? { ...entry, [PROJECT_ENTRY_KEY]: key } : entry);
  const next: Json = { ...value };

  for (const section of ENTRY_SECTIONS) {
    const entries = value[section];

    if (isObject(entries)) {
      next[section] = Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, stamp(entry)]));
    }
  }

  if (Array.isArray(value['repos'])) {
    next['repos'] = value['repos'].map(stamp);
  }

  return next;
}

export interface PreflightDeps {
  configDir: string;
  /** The path of volant.db. */
  database: string;
  harnesses: HarnessDeclarations;
  log(line: string): void;
}

/**
 * Gives settings.json a project and every entry its project, and backs up volant.db, before the migration that stamps its tickets; returns
 * the key the migration stamps, or undefined when there is nothing to do: a database already migrated, one `Store.open` refuses, or a new
 * install whose settings.json lists several projects. It throws `PreflightStop`, having changed nothing, when settings.json is missing
 * beside an existing database, cannot be read, has an error, or lists several projects beside a database with tickets to stamp.
 */
export function projectPreflight({ configDir, database, harnesses, log }: PreflightDeps): string | undefined {
  const version = databaseVersion(database);

  if (version !== null && (version < FIRST_VERSION || version >= TICKET_PROJECT_VERSION)) {
    return undefined;
  }

  const path = settingsPath(configDir);
  let text: string | null;

  try {
    text = readText(path);
  } catch (error) {
    throw new PreflightStop(`${endSentence(`${path} could not be read: ${(error as Error).message}`)} Make it readable, then start the server again.`);
  }

  if (text === null && version !== null) {
    throw new PreflightStop(
      `${path} was not found, and this build gives each ticket in volant.db the project settings.json names. Restore the file, or point config.json at the folder that holds it, then start the server again. Creating it holding {} instead puts every stored ticket in a new project named ${DEFAULT_PROJECT.name}.`,
    );
  }

  let value: unknown;

  try {
    value = text === null ? {} : JSON.parse(text);
  } catch (error) {
    throw new PreflightStop(`${endSentence(`${path} is not valid JSON: ${(error as Error).message}`)} Fix it, then start the server again.`);
  }

  if (!isObject(value) || (value['projects'] !== undefined && !isObject(value['projects']))) {
    throw new PreflightStop(`${path} must hold an object whose projects is an object. Fix it, then start the server again.`);
  }

  const projects = (value['projects'] ?? {}) as Json;
  const keys = Object.keys(projects);

  // A new install has no tickets to stamp, so several projects are accepted as written; their entries must already name theirs.
  const several = keys.length > 1;

  if (several && version !== null) {
    throw new PreflightStop(`${path} lists ${keys.length} projects (${keys.join(', ')}), and this build gives every ticket one project. Keep one project in settings.json, then start the server again.`);
  }

  const key = keys[0] ?? DEFAULT_PROJECT.key;
  const next = several ? value : stamped(keys.length === 0 ? { ...value, projects: { [key]: { name: DEFAULT_PROJECT.name } } } : value, key);
  const nextText = `${JSON.stringify(next, null, 2)}\n`;
  // Retired permission modes are checked as their replacements, which the settings load writes and reports.
  const parsed = parseSettings(JSON.stringify(retirePermissionModes(next, harnesses).value), harnesses);

  if ('errors' in parsed) {
    throw new PreflightStop(`${path} has errors, so the server did not give its entries and tickets a project:\n${parsed.errors.map((issue) => `- ${issue.message}`).join('\n')}\nFix them, then start the server again.`);
  }

  if (several) {
    return undefined;
  }

  if (version !== null) {
    backUp(database, log);
  }

  if (JSON.stringify(next) !== JSON.stringify(value)) {
    writeAtomic(path, nextText);
    log(`Gave settings.json's entries the project ${key}.`);
  }

  return key;
}
