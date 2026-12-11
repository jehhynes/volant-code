import { spawn } from 'node:child_process';
import { CLOSE_GRACE_MS } from './protocol.js';

/** The part of a program held with pipes that the host uses, so tests can pass a fake. */
export interface PipeChild {
  readonly pid: number;
  /** Writes to the program's stdin, calling `done` once the data is written, or with why not. */
  write(data: string, done: (error: Error | null) => void): void;
  /** Ends the program's stdin. */
  end(): void;
  onStdout(listener: (chunk: Buffer) => void): void;
  onStderr(listener: (text: string) => void): void;
  /** Called once when the program's own process exits, which can come before its output is read, or before a descendant that holds it ends. */
  onExit(listener: () => void): void;
  /**
   * Called once, after the program exited and its output was read; `exitCode` is null when a signal ended it. `held`: a descendant still
   * held its output streams, which were closed without it.
   */
  onClose(listener: (exitCode: number | null, held: boolean) => void): void;
}

/** Starts a program with pipes; resolves once it has started, and rejects when it cannot, such as for a missing file. */
export type PipeFactory = (file: string, args: string[], options: { cwd: string; env: Record<string, string> }) => Promise<PipeChild>;

/**
 * Starts a program with pipes through `child_process`. Its close is reported once its output streams have ended, so every line is read
 * first, or `exitWaitMs` after its exit when a descendant keeps a stream open.
 */
export function spawnPipe(file: string, args: string[], options: { cwd: string; env: Record<string, string> }, exitWaitMs = CLOSE_GRACE_MS): Promise<PipeChild> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: 'pipe', windowsHide: true });
    let closed: { exitCode: number | null; held: boolean } | null = null;
    let onClose: ((exitCode: number | null, held: boolean) => void) | null = null;
    let exitTimer: NodeJS.Timeout | null = null;
    let exitCode: number | null = null;
    let exited = false;
    let onExit: (() => void) | null = null;

    const finish = (held: boolean): void => {
      if (closed !== null) {
        return;
      }

      if (exitTimer !== null) {
        clearTimeout(exitTimer);
      }

      closed = { exitCode, held };
      child.stdout.destroy();
      child.stderr.destroy();
      onClose?.(exitCode, held);
    };

    child.stdin.on('error', () => undefined);
    child.stderr.setEncoding('utf8');
    child.once('error', (error) => reject(error));
    child.once('exit', (code) => {
      exitCode = code;
      exited = true;
      onExit?.();
      exitTimer = setTimeout(() => finish(true), exitWaitMs);
      exitTimer.unref();
    });
    child.once('close', () => finish(false));
    child.once('spawn', () =>
      resolve({
        pid: child.pid!,
        write(data, done) {
          if (!child.stdin.writable) {
            done(new Error('The program has closed its input.'));
            return;
          }

          child.stdin.write(data, (error) => done(error ?? null));
        },
        end: () => child.stdin.end(),
        onStdout: (listener) => child.stdout.on('data', listener),
        onStderr: (listener) => child.stderr.on('data', listener),
        onExit(listener) {
          onExit = listener;

          if (exited) {
            listener();
          }
        },
        onClose(listener) {
          onClose = listener;

          if (closed !== null) {
            listener(closed.exitCode, closed.held);
          }
        },
      }),
    );
  });
}
