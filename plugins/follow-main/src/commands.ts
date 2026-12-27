// The programs Follow main runs: git, npm and the built installer, each ended with everything it started when it takes too long or the plugin stops.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { delimiter, dirname } from 'node:path';

export interface Outcome {
  /** Null when it did not start or was ended. */
  code: number | null;
  stdout: string;
  /** What it wrote to standard output and error, as it came. */
  output: string;
}

/** The server's environment, with Node.js's own folder first on PATH, where npm sits beside it, and Git asking nothing. */
function environment(): NodeJS.ProcessEnv {
  const path = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';

  return { ...process.env, [path]: `${dirname(process.execPath)}${delimiter}${process.env[path] ?? ''}`, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
}

export class Commands {
  readonly #running = new Set<ChildProcess>();
  #stopped = false;

  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  /** Runs `file` with `args` in `cwd`; without `args`, `file` is a shell command, which on Windows is what finds npm. */
  run(file: string, args: readonly string[] | null, cwd: string, timeoutMs: number): Promise<Outcome> {
    if (this.#stopped) return Promise.reject(new Error('Follow main has stopped.'));

    return new Promise((resolve) => {
      const child = spawn(file, args ?? [], {
        cwd,
        env: environment(),
        shell: args === null,
        // Its own process group, by which `#end` reaches what it started.
        detached: this.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let output = '';
      const timer = setTimeout(() => {
        output += `\nIt did not finish in ${timeoutMs / 1000} seconds.`;
        this.#end(child);
      }, timeoutMs);
      const done = (code: number | null): void => {
        clearTimeout(timer);
        this.#running.delete(child);
        resolve({ code, stdout, output });
      };

      this.#running.add(child);
      child.stdout.setEncoding('utf8').on('data', (text: string) => ((stdout += text), (output += text)));
      child.stderr.setEncoding('utf8').on('data', (text: string) => (output += text));
      child.on('error', (error) => {
        output += error.message;
        done(null);
      });
      child.on('close', (code) => done(code));
    });
  }

  /** Ends what runs and starts nothing more. */
  stop(): void {
    this.#stopped = true;
    for (const child of this.#running) this.#end(child);
  }

  /** Ends `child` and every process it started. */
  #end(child: ChildProcess): void {
    if (child.pid === undefined) return;

    if (this.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
      return;
    }

    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // It has ended.
    }
  }
}
