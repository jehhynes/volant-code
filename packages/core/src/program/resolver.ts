import type { posix } from 'node:path';
import type { Launch } from '@volant/domain/contract/harness';

/** What a lookup reads of the file system; a test gives its own. */
export interface ProgramFiles {
  /** Whether `path` is a file the server may run. */
  runnable(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
}

/**
 * What differs by OS when a program is found: the path rules, the files a command name stands for and their order, whether a file runs, and how
 * a file found runs without a shell (`findProgram` keeps the search order: override, PATH, known locations).
 */
export interface ProgramResolver {
  /** The platform whose known install locations are tried. */
  readonly platform: NodeJS.Platform;
  readonly path: typeof posix;
  /** Whether `file` names one file wherever the server runs, so a session's working folder cannot change it. */
  qualified(file: string): boolean;
  /** The files `full`, a path without an extension or with one, stands for, in the order they are tried in one folder. */
  named(full: string, env: Readonly<Record<string, string | undefined>>): string[];
  /** The files found on PATH, in all its folders, in the order they are tried. */
  order(files: readonly string[]): string[];
  runnable(path: string): Promise<boolean>;
  /** How `found` runs without a shell, or why it cannot; `onPath` finds another command on PATH, such as Node.js. */
  launch(found: string, command: string, onPath: (name: string) => Promise<string | null>): Promise<{ launch: Launch } | { error: string }>;
}
