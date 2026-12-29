import { t } from '@volant/shared/language/serverTexts';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { nodeGit } from './command.js';
import type { Git, GitOptions, GitResult } from './command.js';

/**
 * The server's git, started from a small process of its own. Starting a process blocks the one that starts it, and longer the more memory it
 * holds (3 ms at 50 MB, 28 ms at 450 MB on Linux, which copies its page tables), so a page's reads of a worktree, dozens of git commands,
 * would keep the server from answering anything else for up to a second. A worker thread shares the server's memory and would not help.
 */

/** The argument that runs the server bundle as the git process; a restart's successor also has a channel to its parent, so that alone does not. */
export const GIT_PROCESS = 'git-process';

interface GitRequest {
  readonly id: number;
  readonly args: string[];
  readonly cwd: string;
  readonly options: GitOptions | undefined;
}

interface GitAnswer {
  readonly id: number;
  readonly result: GitResult;
}

const failed = (why: string): GitResult => ({ code: null, stdout: Buffer.alloc(0), stderr: why, tooLarge: false });

/** Whether this process is the server's git process, which the server bundle runs as its own script. */
export function isGitProcess(): boolean {
  return process.argv[2] === GIT_PROCESS && process.send !== undefined;
}

/** The git process's entry: answers each command, and ends with the server. */
export function runGitProcess(): void {
  process.on('message', ({ id, args, cwd, options }: GitRequest) => {
    // Starting git throws for arguments it cannot take, such as a path with a null byte.
    void nodeGit(args, cwd, options)
      .catch((error: unknown) => failed(String(error)))
      .then((result) => process.send?.({ id, result } satisfies GitAnswer));
  });
  process.on('disconnect', () => process.exit(0));
}

/**
 * Git run by a process of `script`, started at the first command. When that process ends, the commands it had not answered fail as a git that
 * could not start does, and the next command starts another. `close` ends it.
 */
export function gitProcess(script: string, log: (line: string, level: 'warn') => void): { git: Git; close(): void } {
  const waiting = new Map<number, (result: GitResult) => void>();
  let running: ChildProcess | null = null;
  let closed = false;
  let last = 0;

  const start = (): ChildProcess => {
    // Advanced serialization keeps the output a Buffer.
    const child = spawn(process.execPath, [script, GIT_PROCESS], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced', windowsHide: true });
    const ended = (why: string): void => {
      if (running !== child) return;

      running = null;
      if (!closed) log(`git process: ${why}`, 'warn');
      for (const answer of waiting.values()) answer(failed(why));
      waiting.clear();
    };

    child.on('message', ({ id, result }: GitAnswer) => {
      waiting.get(id)?.(result);
      waiting.delete(id);
    });
    child.on('error', (error) => ended(error.message));
    child.on('exit', (code, signal) => ended(`it ended (${signal ?? `code ${String(code)}`}).`));
    child.unref();
    child.channel?.unref();
    return child;
  };

  return {
    git: (args, cwd, options) =>
      new Promise((resolve) => {
        if (closed) {
          resolve(failed(t('common.stopping.error')));
          return;
        }

        running ??= start();

        const id = ++last;

        waiting.set(id, resolve);
        running.send({ id, args, cwd, options } satisfies GitRequest, (error) => {
          if (error !== null && waiting.delete(id)) resolve(failed(error.message));
        });
      }),
    close: () => {
      closed = true;
      if (running?.connected === true) running.disconnect();
    },
  };
}
