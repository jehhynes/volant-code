import { describe, expect, it } from 'vitest';
import type { PermissionCard } from '../../conversation/permission.js';
import { decodePageEvent } from '../pageEvents.js';
import type { SessionView } from '../sessionRoutes.js';

/** A session's view as a server of an older build sends it: no `permissions`. */
const older = {
  id: 's1',
  title: 'Fix the build',
  state: 'waiting',
  waitingFor: 'permission',
  launch: 'L1',
  current: true,
  conversation: 'full',
  reason: null,
  harness: 'claude',
  interactions: [{ shape: 'terminal-prompt', title: 'Claude asks for permission' }],
  limit: null,
  context: null,
  background: null,
  modes: { active: ['terminal'], switchTo: 'structured', switchRefusal: null },
} satisfies Omit<SessionView, 'permissions'>;

const card: PermissionCard = {
  id: 'r1',
  tool: 'Bash',
  summary: 'npm test',
  detail: null,
  asker: { kind: 'agent', label: 'reviewer' },
  why: null,
  since: 1_000,
  expires: null,
  decisions: [
    { id: 'd1', kind: 'allow-once', label: 'Allow once' },
    { id: 'd2', kind: 'deny', label: 'Deny', reason: { placeholder: 'Why not?' } },
  ],
  more: false,
  notNow: null,
};

const decoded = (session: unknown) => decodePageEvent('session', JSON.stringify({ session }));

describe('the session event', () => {
  it("takes an older server's session without permission cards, and keeps fields a newer server adds", () => {
    expect(decoded(older)).toEqual({ value: { type: 'session', session: older } });
    expect(decoded({ ...older, permissions: [{ ...card, origin: 'hook' }], extra: 1 })).toEqual({ value: { type: 'session', session: { ...older, permissions: [{ ...card, origin: 'hook' }], extra: 1 } } });
  });

  it("takes a session from a server older than session modes as one with none, in a hello's list too", () => {
    const { modes: _modes, ...beforeModes } = older;
    const none = { active: [], switchTo: null, switchRefusal: null };

    expect(decoded(beforeModes)).toEqual({ value: { type: 'session', session: { ...beforeModes, modes: none } } });

    const hello = decodePageEvent('hello', JSON.stringify({ sessions: [beforeModes] }));

    expect(hello !== null && 'value' in hello ? (hello.value as { sessions?: unknown[] }).sessions : hello).toEqual([{ ...beforeModes, modes: none }]);
  });

  it("takes a session's model for the chip, a switch that waits included, and refuses a malformed one", () => {
    const model = { model: 'gpt-6.2-sol', effort: 'high', speed: null, requested: { follow: 'gpt-sol' }, switches: { model: true, effort: true, speed: true }, readOnly: null, pending: { effort: null, speed: 'priority' } };

    expect(decoded({ ...older, model })).toEqual({ value: { type: 'session', session: { ...older, model } } });
    expect(decoded({ ...older, model: { ...model, requested: 'opus' } })).toMatchObject({ error: expect.stringMatching(/^session: session: model: requested/) as string });
    expect(decoded({ ...older, model: { ...model, switches: { model: true } } })).toMatchObject({ error: expect.stringMatching(/^session: session: model: switches/) as string });
  });

  it('refuses a session whose permission card, modes or other field the page reads is malformed', () => {
    const malformed: Array<[string, unknown]> = [
      ['permissions: [0] decisions: [0] kind', { ...older, permissions: [{ ...card, decisions: [{ id: 'd1', kind: 'allow-session', label: 'Allow' }] }] }],
      ['permissions: [0] asker', { ...older, permissions: [{ ...card, asker: { kind: 'agent' } }] }],
      ['permissions: [0] decisions', { ...older, permissions: [{ ...card, decisions: null }] }],
      ['permissions', { ...older, permissions: card }],
      ['modes', { ...older, modes: null }],
      ['modes: active: [0]', { ...older, modes: { ...older.modes, active: ['pipe'] } }],
      ['limit: until', { ...older, limit: { retry: false } }],
      ['conversation', { ...older, conversation: 'partial' }],
      ['context: window', { ...older, context: { used: 1_000, model: null } }],
      ['harness', { ...older, harness: 7 }],
      ['interactions: [0] questions: [0] secret', { ...older, interactions: [{ shape: 'request', id: 'q', title: 'Asks', kind: 'question', questions: [{ id: 'a', question: 'Token?', options: [], secret: 'true' }], decisions: [] }] }],
      ['interactions: [0] uncertain', { ...older, interactions: [{ shape: 'request', id: 'q', title: 'Asks', kind: 'permission', questions: [], decisions: [], uncertain: true }] }],
    ];

    for (const [field, session] of malformed) {
      const result = decoded(session);

      expect(result !== null && 'error' in result ? result.error : null, field).toMatch(new RegExp(`^session: session: ${field.replace(/[[\]]/g, '\\$&')}`));
    }
  });
});
