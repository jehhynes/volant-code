import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** What `server.js session` runs against: the server's control port, the caller's shell and its files. */
export interface SessionCommandDeps {
  /** Posts to the running server: its status, refusal and body; null when no server answered. */
  post(path: string, body: unknown): Promise<{ status: number; error: string | null; body: unknown } | null>;
  /** Why no server took the command, as `report` says it. */
  noServer(): string;
  /** Whether the recorded server's process runs, so a command it did not answer in time may still have been handled. */
  serverRuns?(): boolean;
  /** When `post` stops waiting for the answer (epoch milliseconds), which `list`, `send` and `new` pass on, so the server's work with a paired environment ends in time. */
  answerBy?: number;
  /** The session credential the caller's shell holds. */
  credential: string | null;
  /** The variables the harnesses name that the caller's shell sets. */
  environment: Readonly<Record<string, string>>;
  /** A file's text, for `--text @<file>`; throws when it cannot be read. */
  readText?(path: string): string;
  out(text: string): void;
  err(text: string): void;
}

/** A session command: whether it names a target session after the caller's, the flags it takes besides `--text`, whether it takes `--text`, its usage line and how its answer prints. */
interface Verb {
  target?: true;
  flags: readonly string[];
  /** Flags that take no value. */
  switches?: readonly string[];
  text: boolean;
  usage: string;
  print(body: unknown): string;
}

const VERBS: Readonly<Record<string, Verb>> = {
  start: {
    flags: ['name', 'harness', 'model', 'effort', 'speed', 'folder'],
    switches: ['worktree'],
    text: true,
    usage: 'start [--name <text>] [--harness <id>] [--model <id>] [--effort <e>] [--speed <s>] [--folder <path> | --worktree] --text <text or @file>    Start a child session with that message, under that name on the page, in a new worktree from your folder with --worktree; prints its ID',
    print: (body) => `${(body as { id: string }).id}\n`,
  },
  new: {
    flags: ['title', 'harness', 'model', 'effort', 'speed', 'folder', 'environment', 'mode'],
    text: true,
    usage:
      "new [--title <text>] [--harness <id>] [--model <id>] [--effort <e>] [--speed <s>] [--folder <path>] [--environment <machine> | --mode <terminal|structured>] --text <text or @file>    Start a session in a new work item with that message and title, when the operator asks for one, on that paired environment with --environment, its folder a path there; prints its ID, as machine:id on a paired environment, or waiting for the operator's Allow",
    print: (body) => ('id' in (body as object) ? `${(body as { id: string }).id}\n` : "waiting for the operator's Allow\n"),
  },
  send: {
    target: true,
    flags: [],
    text: true,
    usage: "send <id or machine:id> --text <text or @file>    Send a message to your child session, or to any session list shows, on a paired environment as machine:id; prints sent, queued while it is in a turn, or waiting for the operator's Allow",
    print: (body) => {
      const outcome = (body as { outcome: string }).outcome;

      return `${outcome === 'waiting' ? "waiting for the operator's Allow" : outcome}\n`;
    },
  },
  stop: { target: true, flags: [], text: false, usage: "stop <id>    Stop your child session, ending its process, which a later send resumes; prints stopped, or already ended", print: (body) => `${(body as { outcome: string }).outcome}\n` },
  list: {
    flags: ['environment'],
    text: false,
    usage: 'list [--environment <machine>]    List the other live sessions on this environment, and your child sessions; with --environment, the sessions on that paired environment your project may message',
    print: (body) => `${(body as { lines: string[] }).lines.join('\n')}\n`,
  },
};

export const SESSION_USAGE = `Usage: server.js session <command> <sessionId> <arguments>, where <command> <arguments> is one of:
${Object.values(VERBS)
  .map((verb) => `  ${verb.usage}\n`)
  .join('')}A --text of @<file> sends the file's text.
`;

/**
 * The flags of `rest`, each given once as `--name value` or `--name=value`, by name; or why not: a flag the command does not take, one without a
 * value or given twice, or a word that is no flag.
 */
function flagsOf(command: string, rest: readonly string[], names: readonly string[], switches: readonly string[] = []): { flags: Record<string, string> } | { usage: string } {
  const given: Record<string, string> = {};

  for (let index = 0; index < rest.length; index++) {
    const match = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(rest[index]!);

    if (match !== null && switches.includes(match[1]!) && match[2] === undefined) {
      if (match[1]! in given) return { usage: `--${match[1]} is given twice.\n` };

      given[match[1]!] = 'true';
      continue;
    }

    if (match === null || !names.includes(match[1]!)) {
      return { usage: `${command} takes no ${match === null ? rest[index] : `--${match[1]}`}.\n` };
    }

    const name = match[1]!;
    let value = match[2];

    if (value === undefined && rest[index + 1] !== undefined && !rest[index + 1]!.startsWith('--')) {
      value = rest[++index];
    }

    if (value === undefined || value === '') {
      return { usage: `--${name} needs a value.\n` };
    }

    if (name in given) {
      return { usage: `--${name} is given twice.\n` };
    }

    given[name] = value;
  }

  return { flags: given };
}

/** The text of a `--text` value: the file's text for `@<file>`, resolved from the caller's folder, without its last line break; else the value. */
function textOf(value: string, readText: (path: string) => string): string | { usage: string } {
  if (!value.startsWith('@')) {
    return value.trim() === '' ? { usage: '--text is empty.\n' } : value;
  }

  const path = resolve(value.slice(1));
  let text: string;

  try {
    text = readText(path);
  } catch (error) {
    return { usage: `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}\n` };
  }

  return text.trim() === '' ? { usage: `${path} is empty.\n` } : text.replace(/\r?\n$/, '');
}

/** A command's verb and its fields as the server takes them; or why the arguments are wrong. */
function parse(argv: readonly string[], readText: (path: string) => string): { verb: string; fields: Record<string, unknown> } | { usage: string } {
  const [name, sessionId] = argv;
  const verb = name === undefined ? undefined : VERBS[name];

  if (name === undefined || verb === undefined) {
    return { usage: name === undefined ? '' : `Volant Code has no session ${name} command.\n` };
  }

  if (sessionId === undefined || sessionId.startsWith('--')) {
    return { usage: `${name} needs the session ID in your instructions.\n` };
  }

  const fields: Record<string, unknown> = { sessionId };

  if (verb.target === true) {
    const target = argv[2];

    if (target === undefined || target.startsWith('--')) {
      return { usage: `${name} needs the ID of the session it goes to.\n` };
    }

    fields['target'] = target;
  }

  const parsed = flagsOf(name, argv.slice(verb.target === true ? 3 : 2), verb.text ? [...verb.flags, 'text'] : verb.flags, verb.switches);

  if ('usage' in parsed) {
    return parsed;
  }

  const { flags } = parsed;

  for (const flag of verb.flags) {
    const value = flags[flag];

    if (value !== undefined) {
      // `environment` in the body is the caller's shell variables, which the caller check reads, so the paired environment goes as `targetEnvironment`.
      // A folder on a paired environment is a path there, which this computer cannot resolve.
      fields[flag === 'environment' ? 'targetEnvironment' : flag] = flag === 'folder' && flags['environment'] === undefined ? resolve(value) : value;
    }
  }

  for (const flag of verb.switches ?? []) {
    if (flags[flag] !== undefined) fields[flag] = true;
  }

  if (fields['worktree'] === true && fields['folder'] !== undefined) {
    return { usage: '--folder and --worktree cannot both be given.\n' };
  }

  if (verb.text) {
    const value = flags['text'];
    const text = value === undefined ? { usage: `${name} needs --text <text or @file>.\n` } : textOf(value, readText);

    if (typeof text !== 'string') {
      return text;
    }

    fields['text'] = text;
  }

  return { verb: name, fields };
}

/** `server.js session <verb> <sessionId> …`. Exit codes as `report`'s: 0 done, 1 usage, 2 no server, 3 refused. */
export async function runSession(argv: readonly string[], deps: SessionCommandDeps): Promise<number> {
  const parsed = parse(argv, deps.readText ?? ((path) => readFileSync(path, 'utf8')));

  if ('usage' in parsed) {
    deps.err(`${parsed.usage}${SESSION_USAGE}`);
    return 1;
  }

  const timed = (parsed.verb === 'list' || parsed.verb === 'send' || parsed.verb === 'new') && deps.answerBy !== undefined ? { answerBy: deps.answerBy } : {};
  const target = parsed.fields['target'];
  const remote = parsed.verb === 'send' && typeof target === 'string' ? /^([^:]+):/.exec(target) : null;
  // What a server that ran when the command was posted may have done, though it did not answer: sent a message to the paired environment, or
  // started a session, which running the command again would start twice.
  const elsewhere = parsed.verb === 'new' ? parsed.fields['targetEnvironment'] : undefined;
  const effect =
    remote !== null
      ? `sent the message to ${remote[1]}`
      : parsed.verb === 'start'
        ? 'started the session; run list before you run it again'
        : typeof elsewhere === 'string'
          ? `made the work item on ${elsewhere}; check its work items on the page before you run it again`
          : parsed.verb === 'new'
            ? 'made the work item; check the work items before you run it again'
            : null;
  const ranBefore = effect !== null && deps.serverRuns?.() === true;
  // A work item on another environment goes to its own route, which a server of an earlier build does not have, so it makes nothing here.
  const path = typeof elsewhere === 'string' ? '/session/new-elsewhere' : `/session/${parsed.verb}`;
  const reply = await deps.post(path, { ...parsed.fields, ...timed, environment: deps.environment, ...(deps.credential === null ? {} : { credential: deps.credential }) });

  if (reply === null) {
    deps.err(
      !ranBefore
        ? `${deps.noServer()}, so the command was not run.\n`
        : deps.serverRuns?.() === true
          ? `${deps.noServer()} in time; it may still have ${effect}.\n`
          : `The Volant Code server stopped before it answered; it may have ${effect}.\n`,
    );
    return 2;
  }

  if (reply.status === 404 && typeof elsewhere === 'string') {
    deps.err('The running Volant Code server is of an earlier build, which makes no work items on other environments, so nothing was made. Restart it (server.js restart) and run the command again.\n');
    return 3;
  }

  if (reply.status !== 200) {
    deps.err(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return reply.status === 400 ? 1 : 3;
  }

  deps.out(VERBS[parsed.verb]!.print(reply.body));
  return 0;
}
