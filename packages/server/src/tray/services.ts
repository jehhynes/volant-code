import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { answers } from '@volant/core/folders/answers';
import { lockAddress } from '@volant/core/folders/hookFolders';
import { serverLogPath } from '@volant/core/folders/paths';
import { holderLockAddress, LOG_FILE, parseHolderRecord, recordPath } from '@volant/holder';
import { buildOf } from '../install/bundle.js';
import { currentHolderBuild } from '../install/holderInstall.js';
import { findServer, readServerRecord, recordedServerPid } from '../lifecycle/discover.js';
import { pendingHandover } from '../lifecycle/restart.js';
import { START_WAIT_MS } from '../lifecycle/start.js';
import { readStopped } from '../lifecycle/supervise.js';
import { connectHolder, olderHolder } from '../sessions/holderCli.js';
import type { HolderState, ServerState } from './state.js';

/** How much of the end of server.log the tray reads for the last start and the last failed start. */
const LOG_TAIL_BYTES = 64 * 1024;
/** The longest reason a menu line shows. */
const REASON_CHARS = 80;

const STARTED = ' server: started on build ';
/** The server's own line, and the tray's when it could not start one, with why. */
const FAILED = / (?:server:|tray: the server) did not start: (.*)$/;

/** The timestamp that starts each log entry; an entry's later lines have none. */
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /;

/** The last failed start in the end of a server log, the server's or the tray's, when it is newer than the last start; its time and why, without a stack. */
export function failedStart(log: string): { at: number; reason: string } | null {
  let started = -Infinity;
  let failed: { at: number; reason: string } | null = null;
  let inReason = false;

  for (const line of log.split('\n').map((one) => one.trimEnd())) {
    if (!STAMP.test(line)) {
      if (inReason && failed !== null && line !== '' && !/^\s+at /.test(line)) {
        failed.reason += `\n${line}`;
      }

      continue;
    }

    const at = Date.parse(line.slice(0, 24));
    const reason = FAILED.exec(line)?.[1];

    inReason = reason !== undefined;

    if (line.includes(STARTED)) {
      started = at;
    } else if (reason !== undefined) {
      failed = { at, reason };
    }
  }

  return failed !== null && failed.at > started ? failed : null;
}

/** Why the server of a Volant Code folder did not start at or after `since`, from its log; null when the log gives no reason. */
export function startFailure(home: string, since: number): string | null {
  const failed = failedStart(logTail(serverLogPath(home)));

  return failed !== null && failed.at >= since ? failed.reason : null;
}

/** The first line of a reason, shortened to what a menu line shows. */
function menuReason(reason: string): string {
  const line = reason.split('\n')[0]!;

  return line.length > REASON_CHARS ? `${line.slice(0, REASON_CHARS - 1)}…` : line;
}

function logTail(path: string): string {
  let fd: number;

  try {
    fd = openSync(path, 'r');
  } catch {
    return '';
  }

  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);

    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The build of a bundle, hashed again only when its size or time changed, since a bundle is several megabytes. */
export function bundleBuilds(): (bundle: string) => string | null {
  let last: { key: string; build: string } | null = null;

  return (bundle) => {
    try {
      const info = statSync(bundle);
      const key = `${bundle} ${info.size} ${info.mtimeMs}`;

      if (last?.key !== key) {
        last = { key, build: buildOf(bundle) };
      }

      return last.build;
    } catch {
      return null;
    }
  };
}

/** When the server began starting: when the tray started it, or first found it holding its lock without answering; null otherwise. */
export interface StartWatch {
  since: number | null;
}

/**
 * The server of a Volant Code folder: running when it answers with its record's token and pid, and stopped once it wrote its stopped record,
 * while it still holds its lock. One that is handing over to a new build is starting, and so is one that `watch` saw begin within
 * `START_WAIT_MS` unless the log shows a start that failed since; one that holds its lock without answering after that is not answering.
 * Otherwise it was stopped on purpose, did not start, or is not running, by the stopped record and the server log, whichever is newer.
 */
export async function readServer(home: string, bundle: string, build: (bundle: string) => string | null, watch: StartWatch, now: number): Promise<ServerState> {
  const found = await findServer(home);

  if (found !== null) {
    watch.since = null;
    return { kind: 'running', version: found.version, build: found.build, installed: build(bundle) };
  }

  const locked = await answers(lockAddress(home));
  const stopped = readStopped(home);

  if (locked && stopped !== null && stopped.pid === readServerRecord(home)?.pid) {
    watch.since = null;
    return { kind: 'stopped', at: stopped.at };
  }

  if (locked && watch.since === null) {
    watch.since = now;
  }

  const failed = locked ? null : failedStart(logTail(serverLogPath(home)));
  // A start that failed since the watch began ends the wait.
  const failedSince = failed !== null && watch.since !== null && failed.at >= watch.since;

  if (pendingHandover(home) !== null || (watch.since !== null && now - watch.since < START_WAIT_MS && !failedSince)) {
    return { kind: 'starting' };
  }

  if (locked) {
    return { kind: 'not-answering', pid: recordedServerPid(home) };
  }

  watch.since = null;

  if (failed !== null && (stopped === null || failed.at > stopped.at)) {
    const reason = menuReason(failed.reason);

    return { kind: 'did-not-start', reason, settings: reason.includes('settings.json') };
  }

  return stopped === null ? { kind: 'not-running' } : { kind: 'stopped', at: stopped.at };
}

/** The pid `holder.json` names, or null. */
export function recordedHolderPid(volantFolder: string): number | null {
  try {
    return parseHolderRecord(readFileSync(recordPath(volantFolder), 'utf8'))?.pid ?? null;
  } catch {
    return null;
  }
}

/**
 * The terminal host of a Volant Code folder: not running while nothing holds its lock, running when the holder `holder.json` names answers the
 * holder client, from an older build when that is not the installed one, and otherwise not answering.
 */
export async function readHolder(volantFolder: string): Promise<HolderState> {
  if (!(await answers(holderLockAddress(volantFolder)))) {
    return { kind: 'not-running', logged: existsSync(join(volantFolder, LOG_FILE)) };
  }

  const holder = await connectHolder(volantFolder);

  if (holder === null) {
    return { kind: 'not-answering', pid: recordedHolderPid(volantFolder) };
  }

  holder.close();

  return { kind: 'running', build: holder.welcome.build, older: olderHolder(holder.welcome, currentHolderBuild(volantFolder)) };
}
