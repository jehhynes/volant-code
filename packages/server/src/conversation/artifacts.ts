import type { LogLevel } from '@volant/domain/contract/log';
import { realInsideSync, realPathSync, under } from '../files/realPath.js';
import { readdirSync, readFileSync, realpathSync, statSync, watch } from 'node:fs';
import type { Dirent, FSWatcher } from 'node:fs';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { LATE_WATCH_MS, watchStartsLate } from '@volant/core/watchRules';

/** How the web page opens an artifact: by its file's extension. */
export type ArtifactType = 'markdown' | 'html' | 'image' | 'audio' | 'video' | 'file';

/**
 * An artifact of a work item: a file a reply or report announced (`AnnouncedArtifacts`), named `@<id>/<file name>` (`artifactName`).
 * `updatedAt` is when it or a file it uses last changed, epoch milliseconds.
 */
export interface Artifact {
  path: string;
  owner: string;
  kind: string;
  title: string;
  ext: string;
  type: ArtifactType;
  updatedAt: number;
  /** Its real path with forward slashes. */
  file?: string;
  /** When a reply or report last announced it. */
  announcedAt?: number;
  /** The name it had in its work item's artifact folder before artifacts were announced, `<owner>/<file>`. */
  was?: string;
}

/** A folder segment or file name: no segment starts with a dot, so neither `..` nor a dotfile such as `.gitignore` is an artifact. */
const SEGMENT = '[\\w-][\\w.-]*';
/** A name in a work item's artifact folder before artifacts were announced, `<owner>/<file>`, which the migration reads (`announceFolderArtifacts`). */
export const FOLDER_NAME = new RegExp(`^${SEGMENT}/${SEGMENT}$`);

const TYPES: Record<string, ArtifactType> = {
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  flac: 'audio',
  mp4: 'video',
  webm: 'video',
  mov: 'video',
};

export function artifactType(name: string): ArtifactType {
  return TYPES[extname(name).slice(1).toLowerCase()] ?? 'file';
}

/** Only text types are read for a title, and only up to this size. */
const TITLE_READ_BYTES = 4_000_000;

/** A read artifact's stat stamp and, for a file up to `DIGEST_MAX_BYTES`, its content's SHA-256. */
type Stamped = { stamp: string; digest: string | null };

/** Larger files, such as videos, are not hashed, so a rewrite of one counts as a change whatever its bytes. */
const DIGEST_MAX_BYTES = 8 * 1024 * 1024;

function contentDigest(path: string, size: number): string | null {
  if (size > DIGEST_MAX_BYTES) {
    return null;
  }

  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

/**
 * An artifact's kind and title: a Markdown file's front matter `kind` and `title`, else its first `#` heading, an HTML page's `<title>`; the
 * kind else the file name's first word, as `comparison` of `comparison-speech.md`; the title else the file name without its extension.
 */
export function parseArtifact(text: string, name: string): { owner: string; kind: string; title: string } {
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta: Record<string, string> = {};

  for (const line of front?.[1]?.split(/\r?\n/) ?? []) {
    const field = /^(\w+):\s*(.*?)\s*$/.exec(line);

    if (field !== null) {
      meta[field[1]!] = field[2]!.replace(/^["']|["']$/g, '');
    }
  }

  const body = front === null ? text : text.slice(front[0].length);
  const [owner = '', file = ''] = name.split('/');
  const kind = meta['kind'] || /^[a-z]+/i.exec(file)?.[0]?.toLowerCase() || 'note';
  const title = meta['title'] || /^#\s+(.+)$/m.exec(body)?.[1]?.trim() || /<title>([^<]+)<\/title>/i.exec(body)?.[1]?.trim() || file.replace(/\.[^.]+$/, '');

  return { owner, kind, title };
}

/** A file a reply or report announced as an artifact of a work item, as the store keeps it: `path` is its real path. */
export interface AnnouncedEntry {
  id: number;
  path: string;
  title: string | null;
  kind: string | null;
  /** When it was last announced. */
  announcedAt: number;
  /** Its `<owner>/<file>` name in the artifact folder, for an artifact listed there before artifacts were announced. */
  legacyName: string | null;
}

/** An artifact's name, `@<id>/<file name>`, which a file it uses extends, as `@<id>/screenshots/a.png`. */
export const artifactName = (entry: Pick<AnnouncedEntry, 'id' | 'path'>): string => `@${entry.id}/${basename(entry.path)}`;

/** An artifact's name or the name of a file it uses: the store's ID, and the rest. */
export const ARTIFACT_NAME = /^@(\d{1,15})\/(.+)$/;

/** Whether a real path lies in or is a `.git` folder, which is never read. */
export const inGit = (real: string): boolean => real.split(/[\\/]/).some((part) => part.toLowerCase() === '.git');

/**
 * A segment of an artifact's file, or of a file an artifact uses, as the page names it. It does not start with a dot, end with a dot or a space,
 * which Windows drops, hold a backslash, a colon (a drive or an NTFS stream) or a control character, or name a Windows device such as `nul.png`;
 * spaces, `#` and other letters are allowed, as in a screenshot's name.
 */
export const ARTIFACT_SEGMENT = /^(?!(?:con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(?:\.|$))[^./\\:\x00-\x1f](?:[^/\\:\x00-\x1f]*[^/\\:\x00-\x1f. ])?$/i;

/**
 * The real path of an artifact's file or a file it uses: `rest` is a path under the folder the artifact's file is in, the file itself included,
 * as an HTML page's pictures beside it (the operator's decision). Null for a segment that is no `ARTIFACT_SEGMENT`, so no `..` or dot segment, a
 * link or junction out of that folder, a `.git` path, or a folder that is no longer the one the file was announced in, by real path, as one a
 * link or junction has since replaced.
 */
export function artifactFile(entry: Pick<AnnouncedEntry, 'path'>, rest: string): string | null {
  const parts = rest.split('/');

  if (!parts.every((part) => ARTIFACT_SEGMENT.test(part)) || realPathSync(dirname(entry.path)) !== dirname(entry.path)) {
    return null;
  }

  // Resolved inside the file's own folder, so a link or junction in it leads nowhere else, and checked against that folder as it was announced,
  // so a folder replaced between the two reads leads nowhere else either.
  const real = realInsideSync(dirname(entry.path), parts.join('/'));

  return real === null || inGit(real) || !under(dirname(entry.path), real) ? null : real;
}

/** The folder of files an artifact uses, `<stem>/` beside its file, by real path inside the file's own folder; null when there is none. */
const stemFolder = (entry: Pick<AnnouncedEntry, 'path'>): string | null => realInsideSync(dirname(entry.path), basename(entry.path).replace(/\.[^.]+$/, ''));

/** The most files and folders of an artifact's `<stem>/` folder read for its version; a change past them shows only with the artifact's own. */
const USES_MAX = 500;

/** The names, times and sizes of the files an artifact uses, in its `<stem>/` folder, so a change to one is a new version. */
function usesStamp(entry: Pick<AnnouncedEntry, 'path'>): string {
  // Only a folder in the file's own folder by real path, never one a link or junction leads elsewhere.
  const root = stemFolder(entry);
  const seen: string[] = [];
  let visited = 0;

  if (root === null) {
    return '';
  }

  const walk = (dir: string): void => {
    let names: Dirent[];

    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const one of names) {
      if (++visited > USES_MAX || one.name.startsWith('.')) {
        continue;
      }

      const path = join(dir, one.name);

      if (one.isDirectory()) {
        walk(path);
      } else if (one.isFile()) {
        try {
          const stat = statSync(path);

          seen.push(`${relative(root, path)}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`);
        } catch {
          // A file gone since its folder was read counts for nothing.
        }
      }
    }
  };

  walk(root);

  return seen.join('|');
}

export interface AnnouncedArtifactsDeps {
  onChange(change: { artifact: Artifact } | { path: string; removed: true }): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
  /** How often an entry whose folder cannot be watched is read again; two seconds by default. */
  pollMs?: number;
  /** How often every entry is read again, for a change its watches missed; 30 seconds by default. */
  rescanMs?: number;
  /** How long a file's changes settle before it is read; 150 ms by default. */
  settleMs?: number;
  /** Whether a folder's watch misses what changes as it starts (`watchStartsLate`); this computer's by default. */
  watchStartsLate?: boolean;
}

/**
 * A work item's artifacts: the files its sessions announced, each listed while it is a file at the real path it was announced by, with its type
 * by extension, its kind and title from the announcement, else from the file, and its time from the file's. The folder of each file is watched,
 * and each existing `<stem>/` folder of files an artifact uses, recursively, so a change reads only the entries it concerns; an entry whose folder
 * cannot be watched is read every `pollMs`, and every entry every `rescanMs`, for a change a watch missed, as a deep `<stem>/` change on a system
 * without recursive watches; where a watch starts late, the entries a new watch covers are also read `LATE_WATCH_MS` after it starts. So a quiet list of hundreds costs a read of each only every `rescanMs`.
 */
export class AnnouncedArtifacts {
  readonly #items = new Map<number, Artifact & Stamped & { meta: string; uses: string }>();
  #entries = new Map<number, AnnouncedEntry>();
  /** The watch of each entry's folder (`file:<dir>`) and of each existing `<stem>/` folder (`stem:<dir>`). */
  readonly #watchers = new Map<string, FSWatcher>();
  readonly #timers = new Map<number, NodeJS.Timeout>();
  /** The reads, `LATE_WATCH_MS` after a late-starting watch starts, of the entries it watches. */
  readonly #late = new Set<NodeJS.Timeout>();
  readonly #poll: NodeJS.Timeout;
  readonly #rescan: NodeJS.Timeout;
  #closed = false;
  #quiet = true;

  constructor(entries: AnnouncedEntry[], private readonly deps: AnnouncedArtifactsDeps) {
    this.set(entries);
    this.#quiet = false;
    this.#poll = setInterval(() => this.#entries.forEach((entry) => this.#watchers.has(`file:${dirname(entry.path)}`) || this.#scan(entry)), deps.pollMs ?? 2_000);
    this.#poll.unref();
    this.#rescan = setInterval(() => {
      this.#entries.forEach((entry) => this.#scan(entry));
      this.#follow();
    }, deps.rescanMs ?? 30_000);
    this.#rescan.unref();
  }

  /** The work item's entries now, as the store lists them: new or changed ones are read, and ones no longer listed removed. */
  set(entries: AnnouncedEntry[]): void {
    const next = new Map(entries.map((entry) => [entry.id, entry]));
    const before = this.#entries;

    for (const id of [...before.keys()].filter((one) => !next.has(one))) {
      this.#remove(id);
    }

    this.#entries = next;

    for (const entry of next.values()) {
      const known = before.get(entry.id);

      if (known === undefined || !this.#items.has(entry.id) || JSON.stringify(known) !== JSON.stringify(entry)) {
        this.#scan(entry);
      }
    }

    this.#follow();
  }

  /** The artifacts, newest first. */
  list(): Artifact[] {
    return [...this.#items.values()].map(({ stamp: _stamp, digest: _digest, meta: _meta, uses: _uses, ...artifact }) => artifact).sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));
  }

  /** An entry by its ID, while it is listed. */
  entry(id: number): AnnouncedEntry | null {
    return this.#items.has(id) ? (this.#entries.get(id) ?? null) : null;
  }

  /** The listed entry whose file is at `real`, a real path; null for none. */
  at(real: string): AnnouncedEntry | null {
    for (const [id, entry] of this.#entries) {
      if (entry.path === real && this.#items.has(id)) {
        return entry;
      }
    }

    return null;
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#poll);
    clearInterval(this.#rescan);
    this.#watchers.forEach((watcher) => watcher.close());
    this.#watchers.clear();
    this.#timers.forEach((timer) => clearTimeout(timer));
    this.#timers.clear();
    this.#late.forEach((timer) => clearTimeout(timer));
    this.#late.clear();
  }

  /** Watches the folder of each entry's file and each existing `<stem>/` folder, and stops watching folders no entry needs. */
  #follow(): void {
    const wanted = new Map<string, { dir: string; recursive: boolean }>();

    for (const entry of this.#entries.values()) {
      wanted.set(`file:${dirname(entry.path)}`, { dir: dirname(entry.path), recursive: false });

      const stem = stemFolder(entry);

      if (stem !== null && !inGit(stem)) {
        wanted.set(`stem:${stem}`, { dir: stem, recursive: true });
      }
    }

    for (const [key, watcher] of this.#watchers) {
      if (!wanted.has(key)) {
        watcher.close();
        this.#watchers.delete(key);
      }
    }

    const started = new Set<string>();

    for (const [key, { dir, recursive }] of wanted) {
      if (this.#watchers.has(key)) {
        continue;
      }

      try {
        const watcher = watch(dir, { recursive }, (_event, name) => this.#event(key, dir, name?.toString() ?? null));

        watcher.on('error', () => {
          watcher.close();
          this.#watchers.delete(key);
        });
        watcher.unref();
        this.#watchers.set(key, watcher);
        started.add(key);
      } catch {
        // A folder that cannot be watched is read every `pollMs`, and a `<stem>/` folder every `rescanMs`.
      }
    }

    // A late-starting watch misses what changes as it starts, as a file removed just after it was announced, so the entries it covers are read
    // again `LATE_WATCH_MS` later: those it covered as it started, whose `<stem>/` folder may since be gone, and those it covers then.
    if (started.size > 0 && (this.deps.watchStartsLate ?? watchStartsLate())) {
      const covers = (entry: AnnouncedEntry): boolean => {
        const stem = stemFolder(entry);

        return started.has(`file:${dirname(entry.path)}`) || (stem !== null && started.has(`stem:${stem}`));
      };
      const covered = new Set([...this.#entries.values()].filter(covers).map((entry) => entry.id));
      const late = setTimeout(() => {
        this.#late.delete(late);

        if (this.#closed) {
          return;
        }

        let changed = false;

        for (const entry of this.#entries.values()) {
          if (covered.has(entry.id) || covers(entry)) {
            const before = this.#items.get(entry.id);

            this.#scan(entry);
            changed ||= this.#items.get(entry.id) !== before;
          }
        }

        // Only a change, as a `<stem>/` folder made, starts more watches, so a watch that keeps failing is retried every `rescanMs`, not every
        // `LATE_WATCH_MS`.
        if (changed) {
          this.#follow();
        }
      }, LATE_WATCH_MS);

      late.unref();
      this.#late.add(late);
    }
  }

  /** A change in a watched folder: reads each entry whose file or `<stem>/` folder it touches, once its changes settle. */
  #event(key: string, dir: string, name: string | null): void {
    const stem = key.startsWith('stem:');

    for (const entry of this.#entries.values()) {
      const file = basename(entry.path);
      const touched = stem ? stemFolder(entry) === dir : dirname(entry.path) === dir && (name === null || name === file || name === file.replace(/\.[^.]+$/, ''));

      if (!touched) {
        continue;
      }

      clearTimeout(this.#timers.get(entry.id));
      this.#timers.set(
        entry.id,
        setTimeout(() => {
          this.#timers.delete(entry.id);

          // The entry as listed now, which an announcement of another artifact may have read again from the store.
          const current = this.#entries.get(entry.id);

          if (!this.#closed && current !== undefined && current.path === entry.path) {
            this.#scan(current);
            // A `<stem>/` folder made or removed starts or stops its watch.
            this.#follow();
          }
        }, this.deps.settleMs ?? 150),
      );
    }
  }

  #remove(id: number): void {
    const known = this.#items.get(id);

    if (known !== undefined) {
      this.#items.delete(id);
      this.deps.onChange({ path: known.path, removed: true });
    }
  }

  /** Reads one entry: listed while it is a file at the real path it was announced by, outside any `.git` folder; removed otherwise. */
  #scan(entry: AnnouncedEntry): void {
    let stat;

    try {
      stat = !inGit(entry.path) && realpathSync.native(entry.path) === entry.path ? statSync(entry.path) : null;
    } catch {
      stat = null;
    }

    if (stat === null || !stat.isFile()) {
      this.#remove(entry.id);
      return;
    }

    const known = this.#items.get(entry.id);
    const uses = usesStamp(entry);
    const meta = JSON.stringify([entry.title, entry.kind, entry.announcedAt, entry.legacyName]);
    const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;

    if (known !== undefined && known.stamp === stamp && known.uses === uses && known.meta === meta) {
      return;
    }

    const digest = known !== undefined && known.stamp === stamp ? known.digest : contentDigest(entry.path, stat.size);
    // The same bytes written again, as a git checkout or rebase does, are not a new version; nor is a new announcement, title or kind alone.
    const sameBytes = known !== undefined && known.uses === uses && (known.stamp === stamp || (digest !== null && known.digest === digest));

    if (sameBytes && known.meta === meta) {
      known.stamp = stamp;
      return;
    }

    const name = basename(entry.path);
    const type = artifactType(name);
    let text = '';

    if ((type === 'markdown' || type === 'html') && stat.size < TITLE_READ_BYTES) {
      try {
        text = readFileSync(entry.path, 'utf8');
      } catch {
        return;
      }
    }

    const owner = entry.legacyName?.split('/')[0] ?? basename(dirname(entry.path));
    const read = parseArtifact(text, `${owner}/${name}`);
    const artifact = {
      path: artifactName(entry),
      owner,
      kind: entry.kind ?? read.kind,
      title: entry.title ?? read.title,
      ext: extname(name).slice(1).toLowerCase(),
      type,
      updatedAt: Math.max(stat.mtimeMs, known?.updatedAt ?? 0),
      file: entry.path.split(sep).join('/'),
      announcedAt: entry.announcedAt,
      ...(entry.legacyName === null ? {} : { was: entry.legacyName }),
      stamp,
      digest,
      meta,
      uses,
    };

    // A rewrite that kept the file's time, or a change to a file it uses, is still a newer version.
    if (known !== undefined && !sameBytes && artifact.updatedAt === known.updatedAt) {
      artifact.updatedAt = Math.max(this.deps.now(), known.updatedAt + 1);
    }

    this.#items.set(entry.id, artifact);

    if (!this.#quiet) {
      const { stamp: _stamp, digest: _digest, meta: _meta, uses: _uses, ...view } = artifact;

      this.deps.log(`artifact updated: ${entry.path}`);
      this.deps.onChange({ artifact: view });
    }
  }
}
