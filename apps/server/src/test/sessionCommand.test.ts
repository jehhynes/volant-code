import { describe, expect, it } from 'vitest';
import { runSession, SESSION_USAGE } from '../sessionCommand.js';
import type { SessionCommandDeps } from '../sessionCommand.js';

/** Runs `server.js session …` against a server stub that answers `reply`, recording what it posted and printed. */
async function run(argv: string[], reply: Awaited<ReturnType<SessionCommandDeps['post']>>, credential: string | null = 'vsc_own') {
  const posted: Array<{ path: string; body: unknown }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSession(argv, {
    post: async (path, body) => (posted.push({ path, body }), reply),
    noServer: () => 'The Volant Code server is not running',
    credential,
    environment: { CLAUDE_CODE_SESSION_ID: 'conversation-1' },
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
});
