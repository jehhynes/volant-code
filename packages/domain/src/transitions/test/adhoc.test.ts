import { describe, expect, it } from 'vitest';
import { NEW_SESSION_TITLE, conversationTitle, newSession, nextAdhocKey } from '../adhoc.js';
import { contractTerms } from '../approval.js';
import { HOLDER_STOPPED, namingSession } from '../observation.js';
import type { Session } from '../../model.js';

// The transitions run on records built here: no store, no settings, no rig.

const NOW = 1_000_000_000;
const OPEN = { key: '4', project: 'p', harnessRefusal: null };

describe('the next ad-hoc key', () => {
  it('follows the highest key in use, a moved ticket\'s included, and starts at 1', () => {
    expect(nextAdhocKey(['2', '9', '3'])).toBe('10');
    expect(nextAdhocKey([])).toBe('1');
  });
});

describe('a standalone session', () => {
  it('makes a running session work item titled by its first message, which the title origin marks as generated', () => {
    const outcome = newSession(OPEN, { type: 'new-session', repoRoot: 'D:/scratch', model: { follow: 'opus' }, prompt: '  Please explain the inbox badge. It counts twice.' }, NOW);

    expect(outcome).toMatchObject({
      changes: { insert: { ticket: { sourceKey: '4', title: 'explain the inbox badge', repoRoot: 'D:/scratch' }, item: { status: 'running', playbook: null, taskPrompt: 'Please explain the inbox badge. It counts twice.' } }, set: { model: { follow: 'opus' }, titleOrigin: 'generated' } },
    });
    expect(outcome).not.toHaveProperty('fact');
  });

  it("sets the model's trimmed effort and speed after the insert", () => {
    expect(newSession(OPEN, { type: 'new-session', repoRoot: 'D:/scratch', model: { follow: ' gpt-sol ' }, effort: ' xhigh ', speed: 'fast' }, NOW)).toMatchObject({ changes: { insert: { item: { model: null, effort: null, speed: null } }, set: { model: { follow: 'gpt-sol' }, effort: 'xhigh', speed: 'fast' } } });
  });

  it('titles an empty session New session until the harness names it, with no prompt', () => {
    expect(newSession(OPEN, { type: 'new-session', repoRoot: 'D:/scratch', prompt: ' ' }, NOW)).toMatchObject({ changes: { insert: { ticket: { title: 'New session' }, item: { taskPrompt: null } }, set: {} } });
  });

  it('refuses the harness first, then a missing folder, then the model', () => {
    const event = { type: 'new-session', repoRoot: '', model: { id: '' } } as const;

    expect(newSession({ key: '4', project: 'p', harnessRefusal: 'Hooks are off.' }, event, NOW)).toEqual({ refused: 'Hooks are off.' });
    expect(newSession(OPEN, event, NOW)).toEqual({ refused: 'Choose a folder for the session.' });
    expect(newSession(OPEN, { ...event, repoRoot: 'D:/scratch' }, NOW)).toEqual({ refused: 'Choose a model name under 200 characters.' });
  });
});

describe('the session that names a session work item, and its contract terms', () => {
  const session = (id: string, kind: Session['kind'], added: number, outcome: Session['outcome'] = null, outcomeDetail: string | null = null) => ({ id, kind, startedAt: 1, currents: kind === 'child' ? [] : [added, added + 100], outcome, outcomeDetail });
  const none = () => false;

  it('is the first task session added that did not fail at its start, whatever became current later', () => {
    expect(namingSession([session('b', 'task', 20), session('c', 'child', 5), session('a', 'task', 10), session('s', 'setup', 1)], none)?.id).toBe('a');
    expect(namingSession([session('a', 'task', 10, 'failed', 'Daemon unavailable'), session('b', 'task', 20)], none)?.id).toBe('b');
    // A session that failed after it replied, as a process that exits mid-turn, ran; so did one the terminal holder's stop ended.
    expect(namingSession([session('a', 'task', 10, 'failed', 'Claude exited with code 1'), session('b', 'task', 20)], (id) => id === 'a')?.id).toBe('a');
    expect(namingSession([session('a', 'task', 10, 'failed', HOLDER_STOPPED), session('b', 'task', 20)], none)?.id).toBe('a');
    expect(namingSession([session('c', 'child', 5)], none)).toBeUndefined();
  });

  it('asks only a session work item task session to name itself', () => {
    const adhoc = { source: 'adhoc' };

    expect(contractTerms('task', { playbook: null }, adhoc, new Map(), null).titles).toBe(true);
    expect(contractTerms('child', { playbook: null }, adhoc, new Map(), null).titles).toBe(false);
    expect(contractTerms('setup', { playbook: null }, adhoc, new Map(), null).titles).toBe(false);
    expect(contractTerms('task', { playbook: 'dev:fix' }, adhoc, new Map(), null).titles).toBe(false);
    expect(contractTerms('task', { playbook: null }, { source: 'github' }, new Map(), null).titles).toBe(false);
  });
});

describe("a session work item's title", () => {
  const item = { id: 1, playbook: null, lastHarnessName: null, titleOrigin: null } as const;
  const ticket = { id: 7, source: 'adhoc', title: NEW_SESSION_TITLE };
  const event = (text: string, origin?: 'harness-manual' | 'harness-auto' | 'reply') => ({ type: 'conversation-title' as const, workItemId: 1, text, ...(origin === undefined ? {} : { origin, sessionId: 's1' }) });

  it('takes the first message only while it has the new session title and no name', () => {
    expect(conversationTitle({ item, ticket, sessionName: '', naming: null }, event('Please fix the plug icon. It shows twice.'))?.ticket.title).toBe('fix the plug icon');
    expect(conversationTitle({ item: { ...item, titleOrigin: 'reply' }, ticket, sessionName: '', naming: null }, event('Fix it.'))).toBeNull();
  });

  it("takes its naming session's title line over the first message and an automatic title, never over a name given in the harness, and records no harness name", () => {
    expect(conversationTitle({ item: { ...item, titleOrigin: 'generated' }, ticket: { ...ticket, title: 'fix it' }, sessionName: '', naming: true }, event('Plug icon shows twice', 'reply'))).toEqual({ ticket: { id: 7, title: 'Plug icon shows twice' }, workItem: { id: 1, patch: { titleOrigin: 'reply' } } });
    expect(conversationTitle({ item: { ...item, titleOrigin: 'harness-auto' }, ticket, sessionName: '', naming: true }, event('Plug icon', 'reply'))?.ticket.title).toBe('Plug icon');
    expect(conversationTitle({ item: { ...item, titleOrigin: 'harness-manual' }, ticket, sessionName: '', naming: true }, event('Plug icon', 'reply'))).toBeNull();
    // A title the session whose `session new` made the work item gave it outlasts a title line too.
    expect(conversationTitle({ item: { ...item, titleOrigin: 'session' }, ticket, sessionName: '', naming: true }, event('Plug icon', 'reply'))).toBeNull();
    expect(conversationTitle({ item: { ...item, titleOrigin: 'reply' }, ticket, sessionName: '', naming: true }, event('Plug icon', 'harness-auto'))).toBeNull();
    expect(conversationTitle({ item, ticket, sessionName: '', naming: false }, event('Plug icon', 'reply'))).toBeNull();
    expect(conversationTitle({ item: { ...item, titleOrigin: 'reply' }, ticket, sessionName: '', naming: true }, event('Rename', 'harness-manual'))?.workItem.patch).toEqual({ titleOrigin: 'harness-manual', lastHarnessName: 'Rename' });
  });

  it("leaves a playbook's or a source ticket's work item alone", () => {
    expect(conversationTitle({ item: { ...item, playbook: 'dev:fix' }, ticket, sessionName: '', naming: true }, event('Plug icon', 'reply'))).toBeNull();
    expect(conversationTitle({ item, ticket: { ...ticket, source: 'github' }, sessionName: '', naming: true }, event('Plug icon', 'reply'))).toBeNull();
  });
});
