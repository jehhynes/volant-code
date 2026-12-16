import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** What `server.js session` runs against: the server's control port, the caller's shell and its files. */
export interface SessionCommandDeps {
  /** Posts to the running server: its status, refusal and body; null when no server answered. */
  post(path: string, body: unknown): Promise<{ status: number; error: string | null; body: unknown } | null>;
  /** Why no server took the command, as `report` says it. */
  noServer(): string;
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
  text: boolean;
  usage: string;
  print(body: unknown): string;
}

const VERBS: Readonly<Record<string, Verb>> = {
  start: {
    flags: ['harness', 'model', 'effort', 'speed', 'folder'],
    text: true,
    usage: 'start [--harness <id>] [--model <id>] [--effort <e>] [--speed <s>] [--folder <path>] --text <text or @file>    Start a child session with that message; prints its ID',
    print: (body) => `${(body as { id: string }).id}\n`,
  },
  send: { target: true, flags: [], text: true, usage: 'send <id> --text <text or @file>    Send a message to your child session; prints sent, or queued while it is in a turn', print: (body) => `${(body as { outcome: string }).outcome}\n` },
  list: { flags: [], text: false, usage: 'list    List the other live sessions on this environment, and your child sessions', print: (body) => `${(body as { lines: string[] }).lines.join('\n')}\n` },
};

export const SESSION_USAGE = `Usage: server.js session <command> <sessionId> <arguments>, where <command> <arguments> is one of:
${Object.values(VERBS)
  .map((verb) => `  ${verb.usage}\n`)
  .join('')}A --text of @<file> sends the file's text.
`;

/** A flag's value, given as `--name value` or `--name=value`; null when it is given without one, undefined when it is not given. */
function flagValue(argv: readonly string[], name: string): string | null | undefined {
  const at = argv.indexOf(`--${name}`);

  if (at !== -1) {
    const value = argv[at + 1];

    return value === undefined || value.startsWith('--') ? null : value;
  }

  const inline = argv.find((argument) => argument.startsWith(`--${name}=`));

  return inline === undefined ? undefined : inline.slice(name.length + 3) || null;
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

  for (const flag of verb.flags) {
    const value = flagValue(argv, flag);

    if (value === null) {
      return { usage: `--${flag} needs a value.\n` };
    }

    if (value !== undefined) {
      fields[flag] = flag === 'folder' ? resolve(value) : value;
    }
  }

  if (verb.text) {
    const value = flagValue(argv, 'text');
    const text = value == null ? { usage: `${name} needs --text <text or @file>.\n` } : textOf(value, readText);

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

  const reply = await deps.post(`/session/${parsed.verb}`, { ...parsed.fields, environment: deps.environment, ...(deps.credential === null ? {} : { credential: deps.credential }) });

  if (reply === null) {
    deps.err(`${deps.noServer()}, so the command was not run.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    deps.err(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return reply.status === 400 ? 1 : 3;
  }

  deps.out(VERBS[parsed.verb]!.print(reply.body));
  return 0;
}
