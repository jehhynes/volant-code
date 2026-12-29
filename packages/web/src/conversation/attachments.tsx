// Files attached to a message from the composer: each work item's files in the attachments slice, which only this
// module writes, kept over a reload; each one's upload to the server; their chips above the box; and a sent message's files.
import { useState } from 'preact/hooks';
import { LOCAL_FILE_RAW } from '@volant/shared/routes/fileRoutes';
import { UPLOAD } from '@volant/shared/routes/sessionInputRoutes';
import { t } from '../language/pageTexts.js';
import { routeUrl, upload as post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { RequestDeps } from '../connection/request.js';
import { FileIcon } from '../files/fileIcons.js';
import { device } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import type { PageKey } from '../connection/environment.js';

/** Where the page keeps each work item's attached files, over a reload. */
const ATTACHMENTS = 'volant.attachments';
/** The largest file the composer attaches, the server's limit. */
export const MAX_ATTACH_BYTES = UPLOAD.maxBytes;
/** The most files one message carries. */
export const MAX_ATTACHMENTS = 10;

/** A file attached to a work item's next message; `path` is null while the server takes the file, whose upload `abort` ends. */
export interface Attached {
  readonly id: number;
  readonly name: string;
  readonly path: string | null;
  readonly image: boolean;
  readonly abort: AbortController | null;
  /**
   * A picture's preview, an address of its bytes in this page, made once the server took it as a picture and released when its chip goes; null
   * for any other file and for a picture kept from before a reload, whose bytes the page no longer has (`kept`).
   */
  readonly preview: string | null;
}

/**
 * The files as their chips draw them: a picture kept from before a reload, which has no preview of its own, reads its preview from the server,
 * by the path the server wrote it to, through the page key `key`'s local file route; with no key, it has none.
 */
export function previewed(files: readonly Attached[], key: PageKey | null): readonly Attached[] {
  return key === null ? files : files.map((one) => (one.image && one.path !== null && one.preview === null ? { ...one, preview: routeUrl(LOCAL_FILE_RAW, key, { path: one.path }) } : one));
}

type Kept = Record<string, Array<{ name: string; path: string; image: boolean }>>;

const kept = (): Kept => {
  const all = device.readJson(ATTACHMENTS);

  return typeof all === 'object' && all !== null ? (all as Kept) : {};
};

/**
 * Adds the attached files' slice to the store, each work item's files, and gives its selectors and commands. `requests` sends the files; the
 * connection asks whether the sign-in is gone when the server answers 401; `refused` hears that the server did not take a work item's file, with why.
 */
export function attachments(store: Store, requests: RequestDeps, connection: Pick<ConnectionSlice, 'check'>, refused: (workItemId: string, error: string) => void) {
  let attachedId = 0;
  const slice = store.own<'attachments', ReadonlyMap<string, readonly Attached[]>>('attachments', new Map());
  const of = (workItemId: string): readonly Attached[] => slice.get().get(workItemId) ?? [];
  /** Reads the files this device kept for a work item, the first time the page shows it, so another tab's files kept meanwhile come too. */
  const load = (workItemId: string): void => {
    if (slice.get().has(workItemId)) {
      return;
    }

    const stored = kept()[workItemId];
    const next = new Map(slice.get());

    next.set(
      workItemId,
      (Array.isArray(stored) ? stored : []).filter((one) => typeof one?.name === 'string' && typeof one.path === 'string').map((one) => ({ id: ++attachedId, name: one.name, path: one.path, image: one.image === true, abort: null, preview: null })),
    );
    slice.set(next);
  };
  /** Sets a work item's files, and keeps those the server took on this device. */
  const put = (workItemId: string, list: readonly Attached[]): void => {
    const next = new Map(slice.get());

    next.set(workItemId, list);
    slice.set(next);

    const all = kept();
    const ready = list.flatMap((one) => (one.path === null ? [] : [{ name: one.name, path: one.path, image: one.image }]));

    if (ready.length === 0) {
      delete all[workItemId];
    } else {
      all[workItemId] = ready;
    }

    // Best effort: a device that cannot store them, such as one out of space, still sends the files; they are only lost on a reload.
    device.writeJson(ATTACHMENTS, all);
  };
  /** Lets the page free a chip's preview once the chip goes. */
  const release = (entry: Attached): void => {
    if (entry.preview !== null) URL.revokeObjectURL(entry.preview);
  };
  /** Sends one file to the server for the work item it was attached to, and puts its path on its chip, or drops the chip and says why. */
  const upload = async (workItemId: string, key: PageKey, scopeGen: number, file: File, entry: Attached): Promise<void> => {
    let error: string | null = null;
    let taken: { path: string; image: boolean } | null = null;

    try {
      const send = (retry: boolean) => post(requests, UPLOAD, key, { scopeGen: String(scopeGen), name: entry.name, ...(retry ? { retry: '1' as const } : {}) }, file, entry.abort!.signal);
      let answer: Awaited<ReturnType<typeof send>>;

      try {
        answer = await send(false);
      } catch (failure) {
        if (!(failure instanceof TypeError) || entry.abort?.signal.aborted === true) {
          throw failure;
        }

        answer = await send(true);
      }

      if ('value' in answer) {
        taken = { path: answer.value.path, image: answer.value.image };
      } else {
        if (answer.failed.status === 401) {
          connection.check();
        }

        error = String(answer.failed.body['error'] ?? t('conversation.attach.failedStatus.error', { file: entry.name, status: String(answer.failed.status) }));
      }
    } catch (failure) {
      // A chip removed while its file was sent ends its request.
      if (entry.abort?.signal.aborted === true) {
        return;
      }

      error = t('conversation.attach.noAnswer.error', { file: entry.name, reason: String(failure) });
    }

    const list = of(workItemId);

    if (!list.some((one) => one.id === entry.id)) {
      return;
    }

    if (error !== null) {
      release(entry);
      put(workItemId, list.filter((one) => one.id !== entry.id));
      refused(workItemId, error);
    } else {
      // The server reads what the file is from its bytes; only a picture it took gets a preview.
      const preview = taken!.image && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;

      put(workItemId, list.map((one) => (one.id === entry.id ? { ...one, ...taken!, abort: null, preview } : one)));
    }
  };

  return {
    // ---- Selectors ----
    /** A work item's files. */
    of,
    /** Runs `listener` after each change of the files. */
    subscribe: slice.subscribe,

    // ---- Commands ----
    load,
    /**
     * Sends files to the server for a work item's next message, at most 10 MB each and 10 to a message, each as a chip at once; answers why any
     * were refused.
     */
    add(workItemId: string, key: PageKey, scopeGen: number, files: readonly File[]): string[] {
      load(workItemId);
      const added: Array<{ entry: Attached; file: File }> = [];
      const refused: string[] = [];

      for (const file of files) {
        const name = file.name === '' ? t('conversation.attach.pasted.label') : file.name;

        if (of(workItemId).length + added.length >= MAX_ATTACHMENTS) {
          refused.push(t('conversation.attach.tooMany.error', { most: MAX_ATTACHMENTS }));
          break;
        }

        if (file.size === 0 || file.size > MAX_ATTACH_BYTES) {
          refused.push(t(file.size === 0 ? 'conversation.attach.empty.error' : 'conversation.attach.tooLarge.error', { file: name }));
          continue;
        }

        added.push({ entry: { id: ++attachedId, name, path: null, image: file.type.startsWith('image/'), abort: new AbortController(), preview: null }, file });
      }

      if (added.length > 0) {
        put(workItemId, [...of(workItemId), ...added.map((one) => one.entry)]);
      }

      for (const { entry, file } of added) {
        void upload(workItemId, key, scopeGen, file, entry);
      }

      return refused;
    },
    /** Removes a work item's file and ends its upload; false when it has no such file. */
    remove(workItemId: string, id: number): boolean {
      load(workItemId);
      const entry = of(workItemId).find((one) => one.id === id);

      if (entry === undefined) {
        return false;
      }

      entry.abort?.abort();
      release(entry);
      put(workItemId, of(workItemId).filter((one) => one.id !== id));
      return true;
    },
    /** Drops the files a sent message carried; files attached while it was sent stay. */
    sent(workItemId: string, files: readonly Attached[]): void {
      load(workItemId);

      for (const one of of(workItemId).filter((kept) => files.some((sent) => sent.id === kept.id))) release(one);
      put(workItemId, of(workItemId).filter((one) => !files.some((sent) => sent.id === one.id)));
    },
    /**
     * Gives back the files of a message the server did not send, before those attached since, as many as the limit leaves room for; their
     * previews were released when it went. Answers why any were not given back.
     */
    restore(workItemId: string, files: readonly Attached[]): string | null {
      load(workItemId);

      const missing = files.filter((one) => !of(workItemId).some((kept) => kept.id === one.id));
      const room = Math.max(0, MAX_ATTACHMENTS - of(workItemId).length);
      const back = missing.slice(0, room).map((one) => ({ ...one, abort: null, preview: null }));

      if (back.length > 0) put(workItemId, [...back, ...of(workItemId)]);

      const left = missing.slice(room).map((one) => one.name);

      return left.length === 0 ? null : t('conversation.attach.notPutBack.error', { most: MAX_ATTACHMENTS, files: left.join(', ') });
    },
  };
}

export type Attachments = ReturnType<typeof attachments>;

/**
 * One attached file: a spinner while the server takes it, then a picture's preview, which opens it in the picture viewer (`view-picture`,
 * pageFeatures.ts), or its file type icon, as for a preview that did not load, such as one the server deleted after a week; its name; and a
 * button that removes it.
 */
function Chip({ file, onRemove, readOnly }: { file: Attached; onRemove(id: number): void; readOnly: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);

  return (
    <span class="attachment" role="listitem" data-attachment={file.id} data-tip={file.path === null ? t('conversation.attach.attaching.status', { file: file.name }) : file.name}>
      {file.path !== null && file.preview !== null && failed !== file.preview ? (
        <img class="attachment-preview" src={file.preview} alt={file.name} role="button" tabIndex={0} data-tip={t('conversation.attach.openPicture.tip', { file: file.name })} data-action="view-picture" draggable={false} onError={() => setFailed(file.preview)} />
      ) : (
        file.path === null ? <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span> : <FileIcon path={file.name} />
      )}
      <span class="attachment-name">{file.name}</span>
      <button type="button" class="attachment-remove" disabled={readOnly} aria-label={t('conversation.attach.remove.label', { file: file.name })} onClick={() => onRemove(file.id)}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </span>
  );
}

/** The shown work item's files as chips above the box, whose list is hidden while there are none. */
export function AttachedFiles({ files, onRemove, readOnly = false }: { files: readonly Attached[]; onRemove(id: number): void; readOnly?: boolean }) {
  return (
    <div class="attachments" role="list" aria-label={t('conversation.attach.list.label')} hidden={files.length === 0}>
      {files.map((file) => (
        <Chip key={file.id} file={file} onRemove={onRemove} readOnly={readOnly} />
      ))}
    </div>
  );
}

/** A mention the composer ends a message with for an attached file, by the path and name the server wrote it to (uploads.ts). */
const SENT_FILE = /(?:^|\s)@(?:"([^"\n]+)"|(\S+))\s*$/;
const SENT_PATH = /\/volant-pasted[^/]*\/w\d+\/(?:(pasted-)|attached-)\d{8}-\d{6}-[0-9a-f]{6}[-.]([A-Za-z0-9._-]+)$/;

/** A file sent with a message: its path, whether it is a picture, and its name, a pasted picture's being its file's. */
export interface SentFile {
  readonly path: string;
  readonly image: boolean;
  readonly name: string;
}

/** A sent message's text without the mentions of its attached files at its end, and those files in order. */
export function sentFiles(message: string): { text: string; files: readonly SentFile[] } {
  const files: SentFile[] = [];
  let text = message;

  for (;;) {
    const mention = SENT_FILE.exec(text);
    const path = mention?.[1] ?? mention?.[2] ?? '';
    const sent = SENT_PATH.exec(path);

    if (mention === null || sent === null) {
      return { text, files };
    }

    const image = sent[1] !== undefined;

    files.unshift({ path, image, name: image ? path.split('/').at(-1)! : sent[2]! });
    text = text.slice(0, mention.index);
  }
}

/** One file of a sent message: a picture, which opens in the picture viewer, or a chip with its type icon and name, as for a picture the server deleted. */
function Sent({ file, pageKey }: { file: SentFile; pageKey: PageKey | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = file.image && pageKey !== null ? routeUrl(LOCAL_FILE_RAW, pageKey, { path: file.path }) : null;

  return src !== null && failed !== src ? (
    <img class="sent-picture" src={src} alt={t('conversation.attach.picture.label')} role="button" tabIndex={0} data-tip={t('conversation.attach.picture.tip')} data-action="view-picture" draggable={false} onError={() => setFailed(src)} />
  ) : (
    <span class="attachment sent-file" data-tip={file.name}>
      <FileIcon path={file.name} />
      <span class="attachment-name">{file.name}</span>
    </span>
  );
}

/** A sent message's files, under its text where it has any (`text`), read through the page key's local file route. */
export function SentFiles({ files, pageKey, text }: { files: readonly SentFile[]; pageKey: PageKey | null; text: boolean }) {
  return (
    <div class={`sent-files${text ? ' under-text' : ''}`}>
      {files.map((file) => (
        <Sent key={file.path} file={file} pageKey={pageKey} />
      ))}
    </div>
  );
}
