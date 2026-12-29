import { t } from '@volant/shared/language/serverTexts';
import { execFile } from 'node:child_process';

export type GhResult = { json: unknown } | { error: string };

/** Runs `gh api graphql` with string and integer variables; `signal` stops gh, answering an error. */
export type Gh = (query: string, variables: Record<string, string | number>, signal?: AbortSignal) => Promise<GhResult>;

const TIMEOUT_MS = 30_000;

/** Turns gh's failure output into the message the page shows. */
export function ghError(ghPath: string, code: string | number | null | undefined, killed: boolean, stderr: string): string {
  if (code === 'ENOENT') {
    return t('github.noCli.error', { path: ghPath });
  }

  if (/gh auth login|Bad credentials|HTTP 401|requires authentication/i.test(stderr)) {
    return t('github.signedOut.error');
  }

  if (killed) {
    return t('github.timedOut.error', { seconds: TIMEOUT_MS / 1000 });
  }

  return stderr.trim() || t('github.exited.error', { code: String(String(code)) });
}

/** Whether a failure stops every read of GitHub for now: gh is not signed in, or GitHub limits the rate. */
export const stopsReads = (error: string): boolean => error === t('github.signedOut.error') || /rate limit|submitted too quickly|HTTP 403/i.test(error);

/** `-f` sends a string; `-F` sends a number as a number. */
export function ghArgs(query: string, variables: Record<string, string | number>): string[] {
  const args = ['api', 'graphql', '-f', `query=${query}`];

  for (const [name, value] of Object.entries(variables)) {
    args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`);
  }

  return args;
}

export function spawnGh(ghPath: string): Gh {
  return (query, variables, signal) =>
    new Promise((resolve) => {
      execFile(ghPath, ghArgs(query, variables), { maxBuffer: 32 * 1024 * 1024, windowsHide: true, timeout: TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) }, (error, stdout, stderr) => {
        if (signal?.aborted === true) {
          resolve({ error: t('github.stopped.error') });
          return;
        }

        if (error !== null) {
          resolve({ error: ghError(ghPath, error.code, error.killed === true, stderr) });
          return;
        }

        try {
          resolve({ json: JSON.parse(stdout) });
        } catch {
          resolve({ error: t('github.notJson.error') });
        }
      });
    });
}
