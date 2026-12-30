import { existsSync } from 'node:fs';
import type { RecordItem } from '@volant/domain/contract/conversation';
import { TranscriptFile } from './file.js';
import { parseLine } from './transcript.js';

/**
 * The messages and replies of the transcripts at `paths`, the session's copies oldest first, in line order, as the conversation stores them: the
 * lines of one API message make one reply under its first line's UUID. A line a `/branch` or `/resume` copied keeps its UUID, so it counts once.
 * Null when the current copy, the last, is not found: an earlier one may be deleted. A transcript that cannot be opened for now throws.
 */
export async function recordItems(paths: readonly string[]): Promise<RecordItem[] | null> {
  if (!existsSync(paths.at(-1)!)) return null;

  const items = new Map<string, RecordItem>();
  const seen = new Set<string>();

  for (const path of paths) {
    const file = new TranscriptFile(path);
    const cursor = file.cursor({ at: 0 }, (lines) => {
      for (const line of lines) {
        const { entry } = parseLine(line);

        if (entry === null || entry.uuid === null || seen.has(entry.uuid)) continue;
        seen.add(entry.uuid);

        // A reply's later lines join its first; any other line stands alone.
        const key = entry.kind === 'reply' ? (entry.messageId ?? entry.uuid) : entry.uuid;
        const first = items.get(key);

        if (first !== undefined) first.text += `\n\n${entry.text}`;
        else items.set(key, { type: entry.kind === 'reply' ? 'reply' : 'message', nativeId: entry.uuid, text: entry.text, at: entry.at, ...(entry.kind === 'reply' && entry.toolUse === true ? { aside: true } : {}) });
      }
    });

    try {
      await file.read(cursor, { strict: true });
    } finally {
      cursor.close();
    }
  }

  return [...items.values()];
}
