import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEW_ITEM_START, SESSION_LIST, SESSION_SEND } from '@volant/shared/routes/controlRoutes';
import { runSession, SESSION_USAGE } from '../sessionCommand.js';
import type { SessionCommandDeps } from '../sessionCommand.js';

/** Runs `server.js session …` against a server stub that answers `reply`, recording what it posted and printed. */
async function run(argv: string[], reply: Awaited<ReturnType<SessionCommandDeps['post']>>, credential: string | null = 'vsc_own', files: Record<string, string> = {}) {
  const posted: Array<{ path: string; body: unknown }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSession(argv, {
    post: async (path, body) => (posted.push({ path, body }), reply),
    noServer: () => 'The Volant Code server is not running',
    credential,
    environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' },
    readText: (path) => {
      const text = files[path];

      if (text === undefined) throw new Error('ENOENT: no such file');
      return text;
    },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });

  return { code, posted, out: out.join(''), err: err.join('') };
}

const listed = { status: 200, error: null, body: { lines: ['a1b2c3d4 · Claude · running · Fix the login bug (you)', 'c9d0e1f2 · Codex · idle · your child session'] } };

describe('runSession', () => {
  it('lists the sessions the server names, one per line, sent with the credential and the harness variables', async () => {
    const result = await run(['list', 'a1b2c3d4'], listed);

    expect(result).toEqual({
      code: 0,
      posted: [{ path: '/session/list', body: { sessionId: 'a1b2c3d4', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' } }],
      out: 'a1b2c3d4 · Claude · running · Fix the login bug (you)\nc9d0e1f2 · Codex · idle · your child session\n',
      err: '',
    });
    expect((await run(['list', 'a1b2c3d4'], listed, null)).posted[0]!.body).toEqual({ sessionId: 'a1b2c3d4', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' } });
  });

  it("asks for a paired environment's sessions as targetEnvironment, which the control route reads apart from the caller's variables", async () => {
    const result = await run(['list', 'a1b2c3d4', '--environment', 'laptop'], { status: 200, error: null, body: { lines: ['laptop:s-50 · Codex · idle · Port the importer'] } });
    const body = { sessionId: 'a1b2c3d4', targetEnvironment: 'laptop', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' };

    expect(result).toEqual({ code: 0, posted: [{ path: '/session/list', body }], out: 'laptop:s-50 · Codex · idle · Port the importer\n', err: '' });
    expect(SESSION_LIST.input.parse(body)).toEqual({ value: { sessionId: 'a1b2c3d4', targetEnvironment: 'laptop', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' } });
    expect(SESSION_LIST.input.parse({ ...body, targetEnvironment: '' })).toEqual({ error: expect.any(String) });
  });

  it('posts new with its first message, harness, model and resolved folder, prints the session ID, and takes no child-only flag', async () => {
    const result = await run(['new', 'a1b2c3d4', '--title', 'Port the importer', '--harness', 'codex', '--model', 'gpt-6', '--folder', 'repo', '--text', 'Port the importer.'], { status: 200, error: null, body: { id: 's-9' } });
    const body = { sessionId: 'a1b2c3d4', title: 'Port the importer', harness: 'codex', model: 'gpt-6', folder: resolve('repo'), text: 'Port the importer.', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' };

    expect(result).toEqual({ code: 0, posted: [{ path: '/session/new', body }], out: 's-9\n', err: '' });
    expect(NEW_ITEM_START.input.parse(body)).toEqual({ value: body });
    expect(NEW_ITEM_START.input.parse({ ...body, text: ' ' })).toEqual({ error: expect.any(String) });

    for (const flag of ['--worktree', '--name=Finder']) {
      expect(await run(['new', 'a1b2c3d4', flag, '--text', 'Hi.'], null)).toMatchObject({ code: 1, posted: [], err: expect.stringContaining(`new takes no ${flag.replace(/=.*/, '')}.`) });
    }
  });

  it("posts new --environment as targetEnvironment with its folder as typed, a path there, and prints machine:id or that it waits for the operator's Allow", async () => {
    const made = await run(['new', 'a1b2c3d4', '--environment', 'laptop', '--folder', 'D:\\git\\app', '--text', 'Run the Linux build.'], { status: 200, error: null, body: { id: 'laptop:s-60' } });

    expect(made).toMatchObject({ code: 0, out: 'laptop:s-60\n' });
    expect(made.posted[0]).toMatchObject({ path: '/session/new-elsewhere', body: { targetEnvironment: 'laptop', folder: 'D:\\git\\app' } });
    expect(NEW_ITEM_START.input.parse(made.posted[0]!.body)).toMatchObject({ value: { targetEnvironment: 'laptop', folder: 'D:\\git\\app' } });

    const held = await run(['new', 'a1b2c3d4', '--environment', 'laptop', '--text', 'Run the Linux build.'], { status: 200, error: null, body: { outcome: 'waiting' } });

    expect(held).toMatchObject({ code: 0, out: "waiting for the operator's Allow\n" });
    expect(NEW_ITEM_START.response.parse({ outcome: 'waiting' })).toEqual({ value: { outcome: 'waiting' } });
    expect(NEW_ITEM_START.response.parse({ id: 'laptop:s-60' })).toEqual({ value: { id: 'laptop:s-60' } });
  });

  it('says a server of an earlier build made nothing, as it has no route for a work item on another environment', async () => {
    expect(await run(['new', 'a1b2c3d4', '--environment', 'laptop', '--text', 'Go.'], { status: 404, error: 'not found', body: null })).toMatchObject({
      code: 3,
      err: 'The running Volant Code server is of an earlier build, which makes no work items on other environments, so nothing was made. Restart it (server.js restart) and run the command again.\n',
    });
  });

  it("sends to <machine>:<id> as the target, and prints a message waiting for the operator's Allow", async () => {
    const result = await run(['send', 'a1b2c3d4', 'laptop:s-50', '--text', 'Hi.'], { status: 200, error: null, body: { outcome: 'waiting' } });

    expect(result).toMatchObject({ code: 0, out: "waiting for the operator's Allow\n" });
    expect(SESSION_SEND.input.parse(result.posted[0]!.body)).toMatchObject({ value: { target: 'laptop:s-50', text: 'Hi.' } });
    expect(SESSION_SEND.response.parse({ outcome: 'waiting' })).toEqual({ value: { outcome: 'waiting' } });
  });
  it('tells the server when it stops waiting for list and send, and says a message to a paired environment may have gone when the running server did not answer in time', async () => {
    const posted: unknown[] = [];
    const err: string[] = [];
    const go = (argv: string[], runs: boolean, stops = false) => {
      let running = runs;

      return runSession(argv, {
        post: async (_path, body) => (posted.push(body), stops && (running = false), null),
        noServer: () => (running ? 'The Volant Code server (pid 42) did not answer' : 'The Volant Code server is not running'),
        serverRuns: () => running,
        answerBy: 1_700_000_010_000,
        credential: 'vsc_own',
        environment: {},
        out: () => {},
        err: (text) => err.push(text),
      });
    };

    expect(await go(['send', 'a1b2c3d4', 'laptop:s-50', '--text', 'Hi.'], true)).toBe(2);
    expect(await go(['send', 'a1b2c3d4', 'laptop:s-50', '--text', 'Hi.'], false)).toBe(2);
    expect(await go(['send', 'a1b2c3d4', 's2', '--text', 'Hi.'], true)).toBe(2);
    expect(await go(['list', 'a1b2c3d4', '--environment', 'laptop'], true)).toBe(2);
    expect(await go(['stop', 'a1b2c3d4', 'c1'], true)).toBe(2);
    // A server that ran when the message was posted and then stopped may still have sent it.
    expect(await go(['send', 'a1b2c3d4', 'laptop:s-50', '--text', 'Hi.'], true, true)).toBe(2);
    // One that did not answer a start may still have started the session.
    expect(await go(['start', 'a1b2c3d4', '--text', 'Hi.'], true)).toBe(2);
    expect(await go(['new', 'a1b2c3d4', '--text', 'Hi.'], true, true)).toBe(2);
    expect(await go(['new', 'a1b2c3d4', '--text', 'Hi.'], false)).toBe(2);
    expect(await go(['new', 'a1b2c3d4', '--environment', 'laptop', '--text', 'Hi.'], true)).toBe(2);
    expect(err).toEqual([
      'The Volant Code server (pid 42) did not answer in time; it may still have sent the message to laptop.\n',
      'The Volant Code server is not running, so the command was not run.\n',
      'The Volant Code server (pid 42) did not answer, so the command was not run.\n',
      'The Volant Code server (pid 42) did not answer, so the command was not run.\n',
      'The Volant Code server (pid 42) did not answer, so the command was not run.\n',
      'The Volant Code server stopped before it answered; it may have sent the message to laptop.\n',
      'The Volant Code server (pid 42) did not answer in time; it may still have started the session; run list before you run it again.\n',
      'The Volant Code server stopped before it answered; it may have made the work item; check the work items before you run it again.\n',
      'The Volant Code server is not running, so the command was not run.\n',
      "The Volant Code server (pid 42) did not answer in time; it may still have made the work item on laptop; check its work items on the page before you run it again.\n",
    ]);
    // Only list, send and new carry the moment the CLI stops waiting, which the control routes read.
    expect(posted.map((body) => (body as { answerBy?: number }).answerBy)).toEqual([1_700_000_010_000, 1_700_000_010_000, 1_700_000_010_000, 1_700_000_010_000, undefined, 1_700_000_010_000, undefined, 1_700_000_010_000, 1_700_000_010_000, 1_700_000_010_000]);
    expect(NEW_ITEM_START.input.parse(posted[9])).toMatchObject({ value: { targetEnvironment: 'laptop', answerBy: 1_700_000_010_000 } });
    expect(SESSION_SEND.input.parse(posted[0])).toMatchObject({ value: { answerBy: 1_700_000_010_000 } });
    expect(SESSION_LIST.input.parse(posted[3])).toMatchObject({ value: { targetEnvironment: 'laptop', answerBy: 1_700_000_010_000 } });
  });

  it('exits 1 with the usage, posting nothing, for a missing or unknown command or a missing session ID', async () => {
    for (const [argv, why] of [
      [[], ''],
      [['wait', 'a1b2c3d4'], 'Volant Code has no session wait command.\n'],
      [['list'], 'list needs the session ID in your instructions.\n'],
      [['list', '--all'], 'list needs the session ID in your instructions.\n'],
    ] as const) {
      expect(await run([...argv], listed)).toEqual({ code: 1, posted: [], out: '', err: `${why}${SESSION_USAGE}` });
    }
  });

  it('exits 2 when no server answers, 3 with the refusal when the server refuses, and 1 when it reads no command', async () => {
    expect(await run(['list', 'a1b2c3d4'], null)).toMatchObject({ code: 2, out: '', err: 'The Volant Code server is not running, so the command was not run.\n' });
    expect(await run(['list', 'a1b2c3d4'], { status: 409, error: 'A child session runs no session commands.', body: null })).toMatchObject({ code: 3, out: '', err: 'Refused: A child session runs no session commands.\n' });
    expect(await run(['list', 'a1b2c3d4'], { status: 503, error: null, body: null })).toMatchObject({ code: 3, err: 'Refused: status 503\n' });
    expect(await run(['list', 'a1b2c3d4'], { status: 400, error: 'Expected {sessionId}.', body: null })).toMatchObject({ code: 1, err: 'Refused: Expected {sessionId}.\n' });
  });

  it('starts a session with the flags named, either way, the folder and an @file resolved from the shell folder, and prints its ID', async () => {
    const started = { status: 200, error: null, body: { id: 'c9d0e1f2' } };
    const message = resolve('msg.md');
    const result = await run(['start', 'a1b2c3d4', '--name', 'Finder (security)', '--harness', 'codex', '--model=gpt-5.5', '--effort', 'high', '--speed=fast', '--folder', 'wt', '--text', '@msg.md'], started, 'vsc_own', { [message]: 'Review the diff — then reply.\n' });

    expect(result).toEqual({
      code: 0,
      posted: [{ path: '/session/start', body: { sessionId: 'a1b2c3d4', name: 'Finder (security)', harness: 'codex', model: 'gpt-5.5', effort: 'high', speed: 'fast', folder: resolve('wt'), text: 'Review the diff — then reply.', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' } }],
      out: 'c9d0e1f2\n',
      err: '',
    });
    expect((await run(['start', 'a1b2c3d4', '--text', 'Review it.'], started)).posted[0]!.body).toMatchObject({ sessionId: 'a1b2c3d4', text: 'Review it.' });
    expect((await run(['start', 'a1b2c3d4', '--worktree', '--text', 'Review it.'], started)).posted[0]!.body).toMatchObject({ worktree: true, text: 'Review it.' });
  });

  it('exits 1 for a start without --text, with an empty text or file, a file it cannot read, or a flag without its value', async () => {
    const missing = resolve('gone.md');
    const empty = resolve('empty.md');

    for (const [argv, why] of [
      [['start', 'a1b2c3d4'], 'start needs --text <text or @file>.\n'],
      [['start', 'a1b2c3d4', '--text'], '--text needs a value.\n'],
      [['start', 'a1b2c3d4', '--text', ' '], '--text is empty.\n'],
      [['start', 'a1b2c3d4', '--text', '@empty.md'], `${empty} is empty.\n`],
      [['start', 'a1b2c3d4', '--text', '@gone.md'], `Cannot read ${missing}: ENOENT: no such file\n`],
      [['start', 'a1b2c3d4', '--harness', '--text', 'Go.'], '--harness needs a value.\n'],
      [['start', 'a1b2c3d4', '--model=', '--text', 'Go.'], '--model needs a value.\n'],
      [['start', 'a1b2c3d4', '--worktree=yes', '--text', 'Go.'], 'start takes no --worktree.\n'],
      [['start', 'a1b2c3d4', '--worktree', '--folder', 'wt', '--text', 'Go.'], '--folder and --worktree cannot both be given.\n'],
      [['start', 'a1b2c3d4', '--worktree', '--worktree', '--text', 'Go.'], '--worktree is given twice.\n'],
      [['start', 'a1b2c3d4', '--harnes', 'codex', '--text', 'Go.'], 'start takes no --harnes.\n'],
      [['start', 'a1b2c3d4', '--text', 'Go.', 'now'], 'start takes no now.\n'],
      [['start', 'a1b2c3d4', '--text', 'Go.', '--text=Again.'], '--text is given twice.\n'],
      [['list', 'a1b2c3d4', '--all'], 'list takes no --all.\n'],
    ] as const) {
      expect(await run([...argv], listed, 'vsc_own', { [empty]: '\n' })).toEqual({ code: 1, posted: [], out: '', err: `${why}${SESSION_USAGE}` });
    }
  });

  it('sends a message to the session it names and prints whether it went or waits; exits 1 without that session', async () => {
    const queued = { status: 200, error: null, body: { outcome: 'queued' } };

    expect(await run(['send', 'a1b2c3d4', 'c9d0e1f2', '--text', 'Check the tests.'], queued)).toEqual({
      code: 0,
      posted: [{ path: '/session/send', body: { sessionId: 'a1b2c3d4', target: 'c9d0e1f2', text: 'Check the tests.', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' } }],
      out: 'queued\n',
      err: '',
    });
    expect(await run(['send', 'a1b2c3d4', '--text', 'Check the tests.'], queued)).toEqual({ code: 1, posted: [], out: '', err: `send needs the ID of the session it goes to.\n${SESSION_USAGE}` });
  });

  it('stops the child session it names and prints whether it stopped it; takes no text', async () => {
    const ended = { status: 200, error: null, body: { outcome: 'already ended' } };

    expect(await run(['stop', 'a1b2c3d4', 'c9d0e1f2'], ended)).toEqual({
      code: 0,
      posted: [{ path: '/session/stop', body: { sessionId: 'a1b2c3d4', target: 'c9d0e1f2', environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' }, credential: 'vsc_own' } }],
      out: 'already ended\n',
      err: '',
    });
    expect(await run(['stop', 'a1b2c3d4', 'c9d0e1f2', '--text', 'Now.'], ended)).toMatchObject({ code: 1, posted: [], err: `stop takes no --text.\n${SESSION_USAGE}` });
  });

  it("sends new's session mode, which the server takes as terminal or structured and only for this computer", async () => {
    const { posted } = await run(['new', 'a1b2c3d4', '--mode', 'structured', '--text', 'Go.'], { status: 200, error: null, body: { id: 'c9' } });

    expect(NEW_ITEM_START.input.parse(posted[0]!.body)).toMatchObject({ value: { text: 'Go.', mode: 'structured' } });
    expect(NEW_ITEM_START.input.parse({ sessionId: 'a1b2c3d4', text: 'Go.', mode: 'both' })).toHaveProperty('error');
    expect(NEW_ITEM_START.input.parse({ sessionId: 'a1b2c3d4', text: 'Go.', mode: 'structured', targetEnvironment: 'laptop' })).toHaveProperty('error');
  });
});
