import { t } from '@volant/shared/language/serverTexts';
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '@volant/domain/model';
import { MAX_UPLOAD_BYTES, UPLOAD } from '@volant/shared/routes/sessionInputRoutes';

import type { SessionScope } from '../access/pageScopes.js';
import { sharedTempOwner } from '../files/pathRules.js';
import { handleUpload } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';

/**
 * Where the files a web page attaches are written, so a message can mention them, each work item's in its own folder (`uploadFolder`). Outside
 * Windows the temporary folder is shared by every user, so the folder name carries the user ID.
 */
export const UPLOAD_DIR = join(tmpdir(), `volant-pasted${sharedTempOwner() === undefined ? '' : `-${String(sharedTempOwner())}`}`);
/** A work item's folder in the upload folder. */
const ITEM_FOLDER = /^w\d+$/;

/** The folder in the upload folder `dir` that holds the files attached in work item `workItemId`, which only that work item's pages read back. */
export function uploadFolder(workItemId: number, dir = UPLOAD_DIR): string {
  return join(dir, `w${workItemId}`);
}
const UPLOAD_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** The longest name an attached file keeps after its time and random part. */
const NAME_CHARS = 80;
/** The names Volant Code gives attached files and pasted images; cleanup deletes only these. */
export const UPLOADED_NAME = /^(pasted-\d{8}-\d{6}-[0-9a-f]{6}\.(png|jpg|gif|webp)|attached-\d{8}-\d{6}-[0-9a-f]{6}-[A-Za-z0-9._-]+)$/;
/** The upload folder as the local file routes read it back: a work item's folder's files with these names, the folder this user's outside Windows. */
export const UPLOADS = { root: UPLOAD_DIR, folder: (workItemId: number) => uploadFolder(workItemId), names: UPLOADED_NAME, ...(sharedTempOwner() === undefined ? {} : { owner: sharedTempOwner()! }) };
/** File extensions that require a supported image signature. */
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp)$/i;

/** The picture type a file's first bytes show, of those the composer takes (PNG, JPEG, GIF, WebP), as the extension it is written with; null for any other. */
export function imageType(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  const starts = (...values: number[]): boolean => values.every((value, index) => bytes[index] === value);
  const ascii = (at: number, text: string): boolean => [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));

  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return 'png';
  }

  if (starts(0xff, 0xd8, 0xff)) {
    return 'jpg';
  }

  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) {
    return 'gif';
  }

  return ascii(0, 'RIFF') && ascii(8, 'WEBP') ? 'webp' : null;
}

/**
 * A file name safe to write on any platform: its last path part, with every character but ASCII letters, digits, `.`, `_` and `-` made `_`,
 * no leading or trailing dot, and at most 80 characters, cut before its extension; `file` when nothing is left.
 */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const plain = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '');

  if (plain.length <= NAME_CHARS) {
    return plain === '' ? 'file' : plain;
  }

  const extension = /\.[A-Za-z0-9]{1,16}$/.exec(plain)?.[0] ?? '';

  return `${plain.slice(0, NAME_CHARS - extension.length)}${extension}`;
}

/**
 * Makes `dir` when it is missing and checks that it is a plain folder, not a link or junction, which could point the cleanup elsewhere; outside
 * Windows also that `uid` owns it, tightening it to that user. Why not, or null.
 */
function ownFolder(dir: string, shown: string, uid: number | undefined): string | null {
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const folder = lstatSync(dir);

  if (folder.isSymbolicLink() || !folder.isDirectory()) {
    return t('session.upload.folderBad.error', { file: shown, folder: dir });
  }

  // Outside Windows, only this user may own or read the folder: another user could have made it first in a shared temporary folder.
  if (uid !== undefined) {
    if (folder.uid !== uid) {
      return t('session.upload.folderOthers.error', { file: shown, folder: dir });
    }

    if ((folder.mode & 0o077) !== 0) {
      chmodSync(dir, 0o700);
    }
  }

  return null;
}

/** Deletes the files with an uploaded file's name in `dir` that are older than a week, and only those. */
function deleteOld(dir: string, now: number): void {
  for (const old of readdirSync(dir).filter((one) => UPLOADED_NAME.test(one))) {
    try {
      const file = lstatSync(join(dir, old));

      if (file.isFile() && now - file.mtimeMs > UPLOAD_KEPT_MS) {
        unlinkSync(join(dir, old));
      }
    } catch {
      // Gone already, or in use.
    }
  }
}

/**
 * Writes a file a web page attached in work item `workItemId` to its folder in `dir` (`uploadFolder`) under a new name with its time and returns
 * its path. A PNG, JPEG, GIF or WebP picture, known by its first bytes, gets a pasted image's name, as the Conversation view writes one; any
 * other file `attached-<time>-<random>-<its name>`. Refuses an empty file, one larger than 10 MB, one with a picture extension but no supported
 * image signature, and a folder that is a link or junction. Deletes the files it wrote in `dir`, in any work item's folder or in `dir` itself,
 * that are older than a week, and only those, and a work item's folder left empty.
 */
export function writeUpload(name: string, bytes: Uint8Array, now: number, workItemId: number, dir = UPLOAD_DIR, uid: number | undefined = sharedTempOwner()): { path: string; image: boolean } | { error: string } {
  const shown = name.trim() === '' ? t('session.upload.theFile.label') : name;

  if (bytes.length === 0) {
    return { error: t('session.upload.empty.error', { file: shown }) };
  }

  if (bytes.length > MAX_UPLOAD_BYTES) {
    return { error: t('session.upload.large.error', { file: shown }) };
  }

  const image = imageType(bytes);

  // The name written, since a trailing dot or an invisible character can hide a picture's extension in the name given.
  if (image === null && IMAGE_EXTENSION.test(safeName(name))) {
    return { error: t('session.upload.notImage.error', { file: shown }) };
  }

  const refused = ownFolder(dir, shown, uid);

  if (refused !== null) {
    return { error: refused };
  }

  const target = uploadFolder(workItemId, dir);

  // Files written before each work item had its folder sit in `dir` itself.
  deleteOld(dir, now);

  for (const item of readdirSync(dir).filter((one) => ITEM_FOLDER.test(one) && join(dir, one) !== target)) {
    const folder = join(dir, item);

    if (lstatSync(folder).isDirectory()) {
      deleteOld(folder, now);

      try {
        rmdirSync(folder);
      } catch {
        // It still holds files.
      }
    }
  }

  const refusedItem = ownFolder(target, shown, uid);

  if (refusedItem !== null) {
    return { error: refusedItem };
  }

  deleteOld(target, now);

  const at = new Date(now);
  const two = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}-${randomBytes(3).toString('hex')}`;
  const path = join(target, image === null ? `attached-${stamp}-${safeName(name)}` : `pasted-${stamp}.${image}`);

  // A new file only: never one already there.
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return { path, image: image !== null };
}

export interface PageUploadDeps {
  session(id: string): Session | null;
  /** Why the session takes no message from the page now; null while it takes one. */
  refusesMessages(session: Session): string | null;
  now(): number;
  /** The folder the files a page attaches are written to; `UPLOAD_DIR` by default. */
  dir?: string;
}

/**
 * A file the page's composer attaches, written for a mention in its next message to its work item's upload folder: only while the page's current
 * session, which the router checked, can take a message. `{path, image}`, or why not.
 */
export function pageUpload(deps: PageUploadDeps, scope: SessionScope, name: string, bytes: Uint8Array): ReplyTo<typeof UPLOAD> {
  // The router found the session in the store.
  const session = deps.session(scope.sessionId)!;
  const refusesMessages = deps.refusesMessages(session);

  if (refusesMessages !== null) {
    return { status: 409, body: { error: refusesMessages } };
  }

  try {
    const written = writeUpload(name, bytes, deps.now(), scope.workItemId, deps.dir);

    return 'error' in written ? { status: 400, body: written } : { status: 200, body: written };
  } catch (error) {
    return { status: 500, body: { error: t('session.upload.notSaved.error', { file: name === '' ? t('session.upload.theFile.label') : name, why: (error as Error).message }) } };
  }
}

/** The `upload` route, for the page's current session. */
export function pageUploadRoute(deps: PageUploadDeps): RouteHandler {
  return handleUpload(UPLOAD, async ({ name }, bytes, scope) => pageUpload(deps, scope, name, bytes), true);
}
