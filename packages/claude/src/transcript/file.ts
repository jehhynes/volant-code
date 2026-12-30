// Claude's one transcript reader: every part that reads a session's transcript reads it through its
// `TranscriptFile`, with one rule for a replaced file and one decode per line.
import { TranscriptFile, READ_BATCH_BYTES } from '@volant/core/transcript/jsonlFile';
import { transcriptGone } from '@volant/core/transcript/gone';
import { findTranscript, projectSlug } from '../sessions/transcript.js';

export { MAX_LINE_BYTES, READ_BATCH_BYTES, READ_BATCH_LINES, TranscriptFile, TranscriptLine } from '@volant/core/transcript/jsonlFile';
export type { CursorScope, CursorStart, TranscriptConsumer, TranscriptCursor } from '@volant/core/transcript/jsonlFile';

/** Claude's transcript files by Claude session ID, each found once in Claude's projects folder and shared by every part that reads it. */
export class ClaudeTranscripts {
  readonly #files = new Map<string, TranscriptFile>();

  /** `batchBytes`: the most one batch reads; `READ_BATCH_BYTES` by default, smaller in tests. */
  constructor(
    readonly projectsDir: string,
    private readonly batchBytes = READ_BATCH_BYTES,
  ) {}

  /** The transcript of Claude session `nativeId`, started in `cwd`; null while Claude has not written one, looked for again on the next call. */
  file(cwd: string, nativeId: string): TranscriptFile | null {
    let file = this.#files.get(nativeId);

    if (file === undefined) {
      const found = findTranscript(this.projectsDir, cwd, nativeId);

      if (found === null) {
        return null;
      }

      file = new TranscriptFile(found.path, this.batchBytes);
      this.#files.set(nativeId, file);
    }

    return file;
  }

  /** Whether Claude deleted the transcript of Claude session `nativeId`, started in `cwd`. */
  gone(cwd: string, nativeId: string): boolean {
    return transcriptGone(this.file(cwd, nativeId)?.path ?? `${this.projectsDir}/${projectSlug(cwd)}/${nativeId}.jsonl`, this.projectsDir);
  }
}
