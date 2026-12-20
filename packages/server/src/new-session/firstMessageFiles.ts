// Files sent with a work item's first message, by New session, New session in this work item… and Start, saved where its pages read them back.
import { mentionOf } from '@volant/shared/fileMention';
import { rmSync } from 'node:fs';
import { MAX_SESSION_FILE_BYTES } from '@volant/shared/routes/newSessionRoutes';
import type { SessionFile } from '@volant/shared/routes/newSessionRoutes';
import { writeUpload } from '../conversation/uploads.js';

/** A file sent with a first message that was not saved, with why. */
export class AttachmentError extends Error {}

/**
 * Files sent with a first message: `prompt` saves each under its work item and returns `text` with an `@` mention of each saved file, throwing
 * `AttachmentError` with why one was not saved; `discard` deletes those it saved.
 */
export function firstMessageFiles(files: SessionFile[], text: string, now: number, dir?: string) {
  const paths: string[] = [];
  return {
    prompt(workItemId: number): string {
      const decoded = files.map(({ name, base64 }) => {
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.toString('base64') !== base64) throw new AttachmentError(`${name} is not a valid attachment.`);
        return { name, bytes };
      });

      if (decoded.reduce((size, file) => size + file.bytes.length, 0) > MAX_SESSION_FILE_BYTES) {
        throw new AttachmentError('Files in the first message must total at most 10 MB.');
      }

      const mentions = decoded.map(({ name, bytes }) => {
        let saved: ReturnType<typeof writeUpload>;
        try {
          saved = writeUpload(name, bytes, now, workItemId, dir);
        } catch (error) {
          throw new AttachmentError(`${name} was not saved: ${(error as Error).message}`);
        }

        if ('error' in saved) throw new AttachmentError(saved.error);
        paths.push(saved.path);
        const mention = mentionOf(saved.path.replaceAll('\\', '/'));
        if (mention === null) throw new AttachmentError(`${name} could not be attached because its path contains quotes or line breaks.`);
        return mention;
      });

      return [text.trimEnd(), ...mentions].filter(Boolean).join(' ');
    },
    discard(): void {
      for (const path of paths) rmSync(path, { force: true });
    },
  };
}
