import { readFileSync, writeFileSync } from 'node:fs';
import { DRAFT_CHECK, DRAFT_READ, DRAFT_SAVE, PLUGIN_LOAD, SOURCE_CHECK } from '@volant/shared/routes/controlRoutes';
import type { ControlRoute } from '@volant/shared/routes/route';
import { jsonProblem } from '@volant/shared/jsonProblem';

/** What `server.js settings`, `source` and `plugin` run against: the server's control port and the caller's files. */
export interface SettingsCommandDeps {
  /** Posts to the running server: its status, refusal and body; null when no server answered. */
  post(path: string, body: unknown): Promise<{ status: number; error: string | null; body: unknown } | null>;
  /** Why no server took the command, as `report` says it. */
  noServer(): string;
  /** A file's text; throws when it cannot be read. */
  readText?(path: string): string;
  /** Writes a new file; throws when it exists or cannot be written. */
  writeNew?(path: string, text: string): void;
  out(text: string): void;
  err(text: string): void;
}

export const SETTINGS_USAGE = `Usage: server.js settings read <file>                        Writes the current settings.json to a new file, a draft, and prints its version
       server.js settings check <file>                       Lists what Settings would report for a draft
       server.js settings save <file> --version <version>    Saves a draft over the version it was made from
`;

export const SOURCE_USAGE = 'Usage: server.js source check <name> <file>    Lists the tickets a source of a settings.json draft reads now, changing nothing\n';

export const PLUGIN_USAGE = 'Usage: server.js plugin reload <id>    Loads the plugins\' files as they are now, and says whether plugin <id> runs\n';

/** What `--version` names for a settings.json that does not exist yet. */
const NO_FILE = 'none';

/** The draft in `path`, or why it cannot be read. */
function draftIn(path: string, readText: (path: string) => string): { settings: unknown } | { error: string } {
  let text: string;

  try {
    text = readText(path);
  } catch (error) {
    return { error: `${path} could not be read: ${(error as Error).message}` };
  }

  try {
    return { settings: JSON.parse(text) as unknown };
  } catch (error) {
    return { error: jsonProblem(path, (error as Error).message) };
  }
}

/** Posts `body` and reads the answer, or says why there is none and gives the exit code. */
async function post<I, O>(route: ControlRoute<I, O, 'POST'>, body: Record<string, unknown>, deps: SettingsCommandDeps): Promise<{ value: O } | { code: number }> {
  const reply = await deps.post(route.path, body);

  if (reply === null) {
    deps.err(`${deps.noServer()}, so the command was not run.\n`);
    return { code: 2 };
  }

  if (reply.status !== 200) {
    deps.err(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return { code: reply.status === 400 ? 1 : 3 };
  }

  const parsed = route.response.parse(reply.body);

  if ('error' in parsed) {
    deps.err(`The server's answer was not understood: ${parsed.error}\n`);
    return { code: 3 };
  }

  return { value: parsed.value };
}

/** {@link post} with the draft in `file`. */
async function send<I, O>(route: ControlRoute<I, O, 'POST'>, file: string, body: Record<string, unknown>, deps: SettingsCommandDeps): Promise<{ value: O } | { code: number }> {
  const draft = draftIn(file, deps.readText ?? ((path) => readFileSync(path, 'utf8')));

  if ('error' in draft) {
    deps.err(`${draft.error}\n`);
    return { code: 1 };
  }

  return post(route, { ...body, settings: draft.settings }, deps);
}

/** `server.js settings read|check|save`. Exit codes: 0 done, 1 usage or an unreadable draft, 2 no server, 3 refused or a draft with errors. */
export async function runSettings(argv: readonly string[], deps: SettingsCommandDeps): Promise<number> {
  const [verb, file, flag, version, ...extra] = argv;

  if (verb === 'read' && file !== undefined && flag === undefined) {
    const answer = await post(DRAFT_READ, {}, deps);

    if ('code' in answer) return answer.code;

    try {
      (deps.writeNew ?? ((path, text) => writeFileSync(path, text, { flag: 'wx', mode: 0o600 })))(file, `${JSON.stringify(answer.value.settings, null, 2)}\n`);
    } catch (error) {
      deps.err(`${file} could not be written: ${(error as Error).message}\n`);
      return 1;
    }

    deps.out(`version: ${answer.value.version ?? NO_FILE}\n`);
    return 0;
  }

  if (verb === 'check' && file !== undefined && flag === undefined) {
    const answer = await send(DRAFT_CHECK, file, {}, deps);

    if ('code' in answer) return answer.code;

    const { issues } = answer.value;

    for (const issue of issues) deps.out(`${issue.scope === 'warning' ? 'warning' : 'error'}: ${issue.message}\n`);
    if (issues.length === 0) deps.out('No issues.\n');
    return issues.some((issue) => issue.scope !== 'warning') ? 3 : 0;
  }

  if (verb === 'save' && file !== undefined && flag === '--version' && version !== undefined && version !== '' && extra.length === 0) {
    const answer = await send(DRAFT_SAVE, file, { version: version === NO_FILE ? null : version }, deps);

    if ('code' in answer) return answer.code;
    if (answer.value.problem !== undefined) {
      deps.err(`${answer.value.problem}\n`);
      return 3;
    }

    deps.out(`saved\nversion: ${answer.value.version}\n`);
    return 0;
  }

  deps.err(SETTINGS_USAGE);
  return 1;
}

/** `server.js source check`. Exit codes as {@link runSettings}. */
export async function runSource(argv: readonly string[], deps: SettingsCommandDeps): Promise<number> {
  const [verb, name, file, ...extra] = argv;

  if (verb !== 'check' || name === undefined || file === undefined || extra.length > 0) {
    deps.err(SOURCE_USAGE);
    return 1;
  }

  const answer = await send(SOURCE_CHECK, file, { name }, deps);

  if ('code' in answer) return answer.code;

  const { tickets } = answer.value;

  deps.out(tickets.length === 0 ? 'No tickets.\n' : tickets.map((ticket) => `${ticket.state}\t${ticket.ref}\t${ticket.title}\t${ticket.url}\n`).join(''));
  return 0;
}

/** `server.js plugin reload`. Exit codes as {@link runSettings}, 3 also for a plugin that does not run. */
export async function runPlugin(argv: readonly string[], deps: SettingsCommandDeps): Promise<number> {
  const [verb, id, ...extra] = argv;

  if (verb !== 'reload' || id === undefined || extra.length > 0) {
    deps.err(PLUGIN_USAGE);
    return 1;
  }

  const answer = await post(PLUGIN_LOAD, { id }, deps);

  if ('code' in answer) return answer.code;

  if (answer.value.problem !== null) {
    deps.err(`${id} does not run: ${answer.value.problem}\n`);
    return 3;
  }

  deps.out(`${id} runs.\n`);
  return 0;
}
