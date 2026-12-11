import type { PipeChild } from '../pipeChild.js';

/** A program held with pipes that a test writes output to and closes, as a program would; a fake, since the host listens to it across calls. */
export class FakePipe implements PipeChild {
  readonly written: string[] = [];
  ended = false;
  /** The error the next writes report. */
  writeError: Error | null = null;
  /** Runs when stdin ends, as a program that exits on the end of its input would. */
  onEnd: ((pipe: FakePipe) => void) | null = null;
  #stdout: Array<(chunk: Buffer) => void> = [];
  #stderr: Array<(text: string) => void> = [];
  #close: Array<(exitCode: number | null, held: boolean) => void> = [];
  #closed = false;
  #exit: Array<() => void> = [];

  constructor(readonly pid: number, readonly file: string, readonly args: string[], readonly options: { cwd: string; env: Record<string, string> }) {}

  write(data: string, done: (error: Error | null) => void): void {
    this.written.push(data);
    done(this.writeError);
  }

  end(): void {
    this.ended = true;
    this.onEnd?.(this);
  }

  onStdout(listener: (chunk: Buffer) => void): void {
    this.#stdout.push(listener);
  }

  onStderr(listener: (text: string) => void): void {
    this.#stderr.push(listener);
  }

  onExit(listener: () => void): void {
    this.#exit.push(listener);
  }

  /** The program's own process exits; its output may stay open until `close`. */
  exit(): void {
    this.#exit.forEach((listener) => listener());
  }

  onClose(listener: (exitCode: number | null, held: boolean) => void): void {
    this.#close.push(listener);
  }

  out(text: string | Buffer): void {
    for (const listener of this.#stdout) {
      listener(typeof text === 'string' ? Buffer.from(text, 'utf8') : text);
    }
  }

  err(text: string): void {
    for (const listener of this.#stderr) {
      listener(text);
    }
  }

  close(exitCode: number | null, held = false): void {
    if (this.#closed) {
      return;
    }

    this.#closed = true;
    this.exit();

    for (const listener of this.#close) {
      listener(exitCode, held);
    }
  }
}
