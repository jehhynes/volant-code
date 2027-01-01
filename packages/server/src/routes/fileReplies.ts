// How the router sends files: a file route's and an artifact route's answers and the page's own files, each file's bytes under its media type and
// its headers, never JSON.
import { createHash } from 'node:crypto';
import { closeSync, createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import { ARTIFACT_PAGE_END } from '@volant/shared/routes/fileRoutes';
import type { FileRoute } from '@volant/shared/routes/route';
import { ARTIFACT_CSP } from '../files/artifactFiles.js';
import { BROWSER_EXTENSION_ID } from '@volant/shared/folders/serverRecord';
import { pageCsp } from '../access/pageAccess.js';
import type { PageOrigin, RemoteAccess } from '../access/pageAccess.js';
import { json, takesGzip, vary } from './jsonReplies.js';
import { noArtifact } from './commandResult.js';

/** A file a file route answers with: its bytes, or a file opened for it, streamed from its start and no further than `size`. */
export type ServedFile = { mime: string; bytes: Buffer } | { mime: string; handle: FileHandle; size: number };

/**
 * An artifact's file, or a file an artifact uses, as the server found it: its real path, its media type, whether it goes out under the sandbox,
 * and `fd`, the file opened and checked as the one found, to be read no further than its checked `size`; the router's stream closes it.
 */
/** An artifact's or a plugin frame's file: opened, read from its handle no further than its checked size, or bytes the server holds. */
export type ArtifactFile = { path: string; mime: string; sandboxed: boolean } & ({ fd: number; size: number } | { bytes: Buffer });

/** What a request reads of a file: its status, the headers that say so, and its first and last byte, or null for no bytes. */
interface FilePart {
  status: 200 | 206 | 416;
  headers: Record<string, string | number>;
  bytes: { start: number; end: number } | null;
}

/**
 * The part of a file of `size` bytes that `range`, the request's `Range` header, asks for. Safari plays audio and video only from a server that
 * answers ranges. Any other file, several ranges and a malformed header get the whole file.
 */
function partOf(mime: string, size: number, range: string | undefined): FilePart {
  const whole = size > 0 ? { start: 0, end: size - 1 } : null;

  if (!/^(audio|video)\//.test(mime)) {
    return { status: 200, headers: {}, bytes: whole };
  }

  const headers = { 'Accept-Ranges': 'bytes', 'Content-Length': size };
  const [, first = '', last = ''] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? [];

  if ((first === '' && last === '') || (first !== '' && last !== '' && Number(last) < Number(first))) {
    return { status: 200, headers, bytes: whole };
  }

  // With no first byte, the last number counts bytes from the file's end.
  const start = first === '' ? Math.max(0, size - Number(last)) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);

  if (start >= size) {
    return { status: 416, headers: { ...headers, 'Content-Length': 0, 'Content-Range': `bytes */${size}` }, bytes: null };
  }

  return { status: 206, headers: { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}` }, bytes: { start, end } };
}

/**
 * A file route's answer, under its media type, inline, and under the artifacts' sandbox when its route sandboxes every file or it
 * is an SVG, so an SVG's scripts run with an opaque origin. A file opened for it is read from that handle, no further than its checked size.
 * Never cached, but for one with an `ETag`: the browser keeps it and asks again each time, and gets 304 while `asked`, the request's
 * `If-None-Match`, names that `ETag`. `range` is the request's `Range`.
 */
export function sendFile(response: ServerResponse, route: FileRoute<unknown>, file: ServedFile, range: string | undefined, cache?: { etag: string; asked: string | undefined }): void {
  const size = 'bytes' in file ? file.bytes.length : file.size;
  const sandboxed = route.sandbox === 'every file' || file.mime === 'image/svg+xml';
  const cached = cache === undefined ? { 'Cache-Control': 'no-store' } : { 'Cache-Control': 'private, no-cache', ETag: cache.etag };

  // A client gone while the file opened: piping into its closed response would throw and leave the handle open.
  if (response.destroyed) {
    if ('handle' in file) {
      void file.handle.close();
    }

    return;
  }

  if (cache !== undefined && cache.asked === cache.etag) {
    response.writeHead(304, cached);
    response.end();

    if ('handle' in file) {
      void file.handle.close();
    }

    return;
  }

  const part = partOf(file.mime, size, range);

  response.writeHead(part.status, { 'Content-Type': file.mime, 'Content-Length': size, ...part.headers, ...cached, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', ...(sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

  if (part.bytes === null) {
    response.end();

    if ('handle' in file) {
      void file.handle.close();
    }
  } else if ('bytes' in file) {
    response.end(file.bytes.subarray(part.bytes.start, part.bytes.end + 1));
  } else {
    pipeline(file.handle.createReadStream(part.bytes), response, () => {});
  }
}

/** Who asked for an artifact's file and for which bytes: the request's `Origin` and `Range`, and the address of its page key's files, `<origin><route path><key>/`. */
export interface ArtifactRequest {
  origin: string | undefined;
  range: string | undefined;
  files: string;
}

/**
 * An artifact route's answer, under its media type and, for an HTML page, an SVG or an unknown type, the artifacts' sandbox with a
 * `connect-src` of its page key's files; for none, `noArtifact`'s error as plain text, which the frame that asked shows as a line. The file
 * comes open, checked as the file listed, and is read from that handle, at most its checked size. An HTML page is followed by what lets it
 * scroll (`ARTIFACT_PAGE_END`).
 *
 * A sandboxed page has the opaque origin `null`, and the browser fetches its fonts and its scripts' `fetch()` in CORS mode, so they need
 * `Access-Control-Allow-Origin: null`. It goes only to a request whose `Origin` is `null`, never with credentials, which this route does not
 * read anyway: the page key in the path, which only the page and its frames hold, and where its page signed in still gate every read. No other
 * route sends it, so a sandboxed page reads no other answer of the server, and its `connect-src` reaches no other address.
 */
export function sendArtifact(response: ServerResponse, file: ArtifactFile | null, asked: ArtifactRequest): void {
  if (file === null) {
    response.writeHead(noArtifact().status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(noArtifact().body.error);
    return;
  }

  const part = partOf(file.mime, 'bytes' in file ? file.bytes.length : file.size, asked.range);

  response.writeHead(part.status, {
    'Content-Type': file.mime,
    ...part.headers,
    'Cache-Control': 'no-cache',
    Vary: vary(response, 'Origin'),
    ...(file.sandboxed ? { 'Content-Security-Policy': `${ARTIFACT_CSP}; connect-src ${asked.files}` } : {}),
    ...(asked.origin === 'null' ? { 'Access-Control-Allow-Origin': 'null' } : {}),
  });

  if (part.bytes === null) {
    if ('fd' in file) {
      closeSync(file.fd);
    }

    response.end();
    return;
  }

  if ('bytes' in file) {
    response.end(file.bytes.subarray(part.bytes.start, part.bytes.end + 1));
    return;
  }

  const contents = createReadStream('', { fd: file.fd, ...part.bytes });

  if (file.mime.startsWith('text/html')) {
    pipeline(contents, async function* (chunks: AsyncIterable<Buffer>) {
      yield* chunks;
      yield ARTIFACT_PAGE_END;
    }, response, () => {});
  } else {
    pipeline(contents, response, () => {});
  }
}

/** A file of the web page itself, as `PageRoutes.asset` finds it. */
export interface PageAsset {
  mime: string;
  body: Buffer | string;
  /** Never changes under its name, as the diff viewer's under its build, so the browser keeps it. */
  immutable?: boolean;
  gzip?: Buffer;
}

/**
 * Sends a file of the page under the page's own headers: 404 for none. `index.html` carries the server's build, so the page can tell when a
 * restarted server serves another page, and an `ETag` the browser asks with; `framed` lets the browser extension frame the page; its CSP is the
 * one for where it is served (`pageCsp`).
 */
export function sendPageAsset(request: IncomingMessage, response: ServerResponse, name: string, asset: PageAsset | null, build: string, framed: boolean, origin: PageOrigin, remote: RemoteAccess): void {
  if (asset === null) {
    json(response, 404, { error: 'not found' });
    return;
  }

  const gzip = asset.gzip !== undefined && takesGzip(request.headers['accept-encoding']);
  const body = name === 'index.html' ? String(asset.body).replaceAll('{{build}}', build) : asset.body;
  const own = pageCsp(origin, remote);
  const csp = framed ? own.replace("frame-ancestors 'none'", `frame-ancestors chrome-extension://${BROWSER_EXTENSION_ID}`) : own;
  // A 304 keeps the browser's cached CSP, so the validator must change with the framing policy too.
  const etag = name === 'index.html' ? { ETag: `"${createHash('sha256').update(body).update(csp).digest('base64url').slice(0, 22)}"` } : {};

  if (etag.ETag !== undefined && request.headers['if-none-match'] === etag.ETag) {
    response.writeHead(304, { ...etag, 'Cache-Control': 'no-cache' });
    response.end();
    return;
  }

  response.writeHead(200, {
    'Content-Type': asset.mime,
    'Cache-Control': asset.immutable === true ? 'private, max-age=31536000, immutable' : 'no-cache',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': csp,
    ...(asset.gzip === undefined ? {} : { Vary: vary(response, 'Accept-Encoding') }),
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...etag,
  });
  response.end(gzip ? asset.gzip : body);
}
