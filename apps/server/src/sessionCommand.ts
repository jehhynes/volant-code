/** What `server.js session` runs against: the server's control port and the caller's shell. */
export interface SessionCommandDeps {
  /** Posts to the running server: its status, refusal and body; null when no server answered. */
  post(path: string, body: unknown): Promise<{ status: number; error: string | null; body: unknown } | null>;
  /** Why no server took the command, as `report` says it. */
  noServer(): string;
  /** The session credential the caller's shell holds. */
  credential: string | null;
  /** The variables the harnesses name that the caller's shell sets. */
  environment: Readonly<Record<string, string>>;
  out(text: string): void;
  err(text: string): void;
}

export const SESSION_USAGE = `Usage: server.js session <command> <sessionId> <arguments>, where <command> <arguments> is one of:
  list                               List the other live sessions on this environment, and your child sessions
`;

/** A command's verb, its fields as the server takes them, and how its answer prints; or why the arguments are wrong. */
type Parsed = { verb: string; fields: Record<string, unknown>; print(body: unknown): string } | { usage: string };

/** `list <sessionId>`. */
function parse(argv: readonly string[]): Parsed {
  const [verb, sessionId] = argv;

  if (verb !== 'list') {
    return { usage: verb === undefined ? '' : `Volant Code has no session ${verb} command.\n` };
  }

  if (sessionId === undefined || sessionId.startsWith('--')) {
    return { usage: `${verb} needs the session ID in your instructions.\n` };
  }

  return { verb, fields: { sessionId }, print: (body) => `${(body as { lines: string[] }).lines.join('\n')}\n` };
}

/** `server.js session <verb> <sessionId> …`. Exit codes as `report`'s: 0 done, 1 usage, 2 no server, 3 refused. */
export async function runSession(argv: readonly string[], deps: SessionCommandDeps): Promise<number> {
  const parsed = parse(argv);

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

  deps.out(parsed.print(reply.body));
  return 0;
}
