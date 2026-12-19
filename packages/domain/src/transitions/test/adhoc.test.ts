import { describe, expect, it } from 'vitest';
import { newSession, nextAdhocKey } from '../adhoc.js';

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
