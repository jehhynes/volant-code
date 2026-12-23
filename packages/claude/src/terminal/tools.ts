// A terminal launch's running tool calls, from the lines its own hook entries (`toolHookSettings`) append to `activity/<launch>.tools.jsonl`,
// for the turn row. The permission log never takes these lines, so its reads do not grow with tool traffic.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TranscriptFile } from '@volant/core/transcript/jsonlFile';
import type { TranscriptCursor } from '@volant/core/transcript/jsonlFile';
import { runningLabel } from '@volant/domain/conversation/tools';
import { claudeLabel, countsAsCall } from '../transcript/tools.js';

/** A terminal launch's tools log, beside its permission log. */
export function toolsLogPath(volantFolder: string, launch: string): string {
  return join(volantFolder, 'activity', `${launch}.tools.jsonl`);
}

/** Creates a terminal launch's empty tools log before its process starts; the hook writer appends only to a log that exists. */
export function createToolsLog(volantFolder: string, launch: string): void {
  mkdirSync(join(volantFolder, 'activity'), { recursive: true });
  writeFileSync(toolsLogPath(volantFolder, launch), '', { flag: 'a' });
}

type Json = Record<string, unknown>;

/**
 * The calls running now, replayed from a tools log in file order. A `turn` line (a prompt the operator or a task gave, not Code Mode's
 * `poll_event`) and a `stop` line empty the set. An `end`, or a `batch` for each call it settles, removes its call, or, when it comes
 * before its `start`, as async hooks may, drops that `start`. A `start` that comes after its turn's `stop` stays in the set until its `end` or
 * the next `turn`; the page shows the set only while the session runs, so it never shows.
 */
export class RunningCalls {
  readonly #running = new Map<string, string>();
  readonly #ended = new Set<string>();

  apply(line: Json): void {
    const id = typeof line['id'] === 'string' ? line['id'] : null;

    switch (line['e']) {
      case 'turn':
      case 'stop':
        this.#running.clear();
        this.#ended.clear();
        break;
      case 'start': {
        const tool = typeof line['tool'] === 'string' ? line['tool'] : null;

        if (id === null || tool === null || !countsAsCall(tool, line['input'])) break;
        if (this.#ended.delete(id)) break;
        this.#running.set(id, claudeLabel(tool, line['input']));
        break;
      }
      case 'end':
        if (id !== null) this.#end(id);
        break;
      case 'batch':
        for (const one of Array.isArray(line['ids']) ? line['ids'] : []) if (typeof one === 'string') this.#end(one);
        break;
    }
  }

  #end(id: string): void {
    if (!this.#running.delete(id)) this.#ended.add(id);
  }

  /** What the turn row shows: the newest running call's label and how many others run; null for none. */
  label(): string | null {
    return runningLabel([...this.#running.values()]);
  }
}

/** Each terminal session's launch, its tools log with the cursor that reads it, and its running calls. */
interface Read {
  launch: string;
  file: TranscriptFile;
  cursor: TranscriptCursor;
  calls: RunningCalls;
  /** Whether a line was read since `read` last answered. */
  changed: boolean;
}

/** The running calls of terminal launches, each read incrementally from its tools log; a session's new launch starts again from its own log. */
export class TerminalTools {
  readonly #reads = new Map<string, Read>();

  constructor(private readonly volantFolder: string) {}

  /** Reads what the session's launch's tools log added; whether it added a line, so a call that started and ended since counts too. */
  read(sessionId: string, launch: string): boolean {
    const read = this.#advance(sessionId, launch);
    const { changed } = read;

    read.changed = false;

    return changed;
  }

  #advance(sessionId: string, launch: string): Read {
    let read = this.#reads.get(sessionId);

    if (read?.launch !== launch) {
      const file = new TranscriptFile(toolsLogPath(this.volantFolder, launch));
      const calls = new RunningCalls();
      const cursor = file.cursor({ at: 0 }, (lines) => {
        for (const line of lines) if (line.json !== null) calls.apply(line.json);
        if (lines.length > 0) own.changed = true;
      });
      const own: Read = { launch, file, cursor, calls, changed: false };

      read = own;
      this.#reads.set(sessionId, read);
    }

    while (read.file.readBatch(read.cursor)) {
      // Each batch is bounded; a launch's log is small.
    }

    return read;
  }

  /** The session's running calls as the turn row shows them, after reading what its launch's log added; null for none. */
  activity(sessionId: string, launch: string): string | null {
    return this.#advance(sessionId, launch).calls.label();
  }

  /** Forgets a session's reads. */
  forget(sessionId: string): void {
    this.#reads.delete(sessionId);
  }
}
