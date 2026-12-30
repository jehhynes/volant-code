import { readFileSync } from 'node:fs';
import type { Shown } from '../../test/pageFixtures.js';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import { cardNote, Prompt, TimelineActionsContext } from '../timeline.js';
import { NOTHING, timelineHandlers } from '../../test/pageFixtures.js';
import { renderSessionNote } from '../composer.js';
import { html } from '../../test/html.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { PAGE_ASSETS } from '@volant/web';

const css = stylesheet(PAGE_ASSETS['page.css']!.body);
const cardCss = stylesheet(readFileSync(join(import.meta.dirname, '../questionCard.css'), 'utf8'));
/** The declarations of the stylesheet's first rule whose selector list is exactly `selector`. */
const rule = (sheet: string, selector: string): string => {
  const start = sheet.indexOf(`\n${selector} {`);

  return start === -1 ? '' : sheet.slice(sheet.indexOf('{', start) + 1, sheet.indexOf('}', start));
};
describe('a session that takes no answers', () => {
  it("says why an earlier session's card takes no answer", () => {
    expect(cardNote({ ...showing('e1'), session: session({ state: 'ended', conversation: 'read-only', earlier: 'read-only', reason: "Session ended; it can't be resumed." }) })).toBe("Session ended; it can't be resumed.");
  });

  it('adds no card note for an ended Codex thread that takes answers', () => {
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'full' }) })).toBeNull();
    expect(cardNote({ ...showing(null), session: session() })).toBeNull();
  });

  it('says why the page cannot talk to a card\'s session without mentioning the terminal', () => {
    const reason = 'This session runs in your own Claude window; talk to it there.';

    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none', reason }) })).toBe(reason);
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none' }) })).toBe('Session ended.');
  });
});

describe('the marks and buttons that compete', () => {
  it('draws group, worktree and commit group counts in one neutral chip instead of the unread color', () => {
    const rule = /^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/m.exec(css)![0];

    expect(rule.slice(0, rule.indexOf('{'))).toMatch(/\.worktree-count.*\.push-count|\.push-count.*\.worktree-count/);

    expect(rule).toContain('background: color-mix(in srgb, var(--vc-foreground) 20%, transparent); color: var(--vc-foreground);');
    expect(rule).not.toContain('badge');
    expect(rule).not.toContain('--vc-focus');
  });

  it('draws the Blocked on you count as the soft attention badge', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('--vc-attention-badge'))).toEqual(['.group[data-group="blocked"] .group-count:not(.zero) { background: var(--vc-attention-badge); color: var(--vc-attention-badge-foreground); }']);
  });

  it('draws a nonzero Ready for review count in the accent badge', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('--vc-badge'))).toEqual(['.group[data-group="review"] .group-count:not(.zero) { background: var(--vc-badge); color: var(--vc-badge-foreground); }']);
  });

  it('draws a reply with no dot, read or unread', () => {
    expect(css).not.toMatch(/\.reply[^{]* \.dot/);
  });

  it('draws the session note button as a default button so the header control is the only primary button', () => {
    const rule = /^\.session-resume \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: var(--vc-button-secondary); color: var(--vc-button-secondary-foreground);');
    expect(css).toMatch(/^\.header > button\.row-main \{[^}]*background: var\(--vc-button\)/m);
  });
});

describe('the conversation status row and question card', () => {
  it('shows no note for an ended session, which a message resumes, and one calm note with its severity icon for a work item issue', () => {
    const actions = { showCurrent: () => {}, stop: () => {} };
    const note = document.createElement('div');

    expect(renderSessionNote(session({ state: 'ended', conversation: 'full' }), actions)).toBeNull();
    expect(renderSessionNote(session({ state: 'ended', conversation: 'none', reason: 'The session never started.' }), actions)).toBeNull();

    // Attention issue on an ended session: one .session-note with warning icon and full message, and no Resume.
    note.innerHTML = html(renderSessionNote(session({ state: 'ended', conversation: 'full' }), actions, null, { tone: 'attention', text: 'The session reported done, but the ticket is still assigned to you.' }));
    expect(note.querySelectorAll('.session-note')).toHaveLength(1);
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-warning state-icon tone-attention');
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session reported done, but the ticket is still assigned to you.');
    expect(note.querySelector('button')).toBeNull();

    // Routine stop on a live idle session: muted pause icon and full message.
    note.innerHTML = html(renderSessionNote(session({ state: 'idle', conversation: 'full' }), actions, null, { tone: 'muted', text: 'Stopped by you.' }));
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-debug-pause state-icon tone-muted');
    expect(note.querySelector('.session-note-text')!.textContent).toBe('Stopped by you.');

    // A turn that ended without a done or review report leaves no issue, so its live idle session shows no note.
    expect(renderSessionNote(session({ state: 'idle', conversation: 'full' }), actions, null, null)).toBeNull();

    // Real failure with no session: error icon and full message.
    note.innerHTML = html(renderSessionNote(null, actions, null, { tone: 'error', text: 'Setup ended without a worktree.' }));
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-error state-icon tone-error');
    expect(note.querySelector('.session-note-text')!.textContent).toBe('Setup ended without a worktree.');

    // An earlier read-only session still shows its own note rather than the work item's issue.
    note.innerHTML = html(renderSessionNote(session({ state: 'ended', conversation: 'read-only' }), actions, 7, { tone: 'error', text: 'Setup ended without a worktree.' }));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('Earlier session.');
    expect(note.querySelector('[data-action="select"]')).not.toBeNull();
  });

  it("shows a running turn's warning before a work item's issue, and adds it to an earlier session's note", () => {
    const actions = { showCurrent: () => {}, stop: () => {} };
    const note = document.createElement('div');
    const turnWarning = 'Codex is trying again.';

    note.innerHTML = html(renderSessionNote(session({ state: 'running', turnWarning }), actions, null, { tone: 'muted', text: 'Stopped by you.' }));
    expect(note.querySelector('[role="status"]')!.textContent).toBe(turnWarning);
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-warning state-icon tone-attention');

    note.innerHTML = html(renderSessionNote(session({ state: 'running', earlier: 'running', turnWarning }), actions, 7));
    expect(note.querySelector('.session-note-text')!.textContent).toMatch(/\S Codex is trying again\.$/);
    expect(note.querySelector('[data-action="stop-earlier"]')).not.toBeNull();
  });

  it('adds no note to a prompt card with options', () => {
    const card = document.createElement('div');

    card.innerHTML = html(h(TimelineActionsContext.Provider, { value: timelineHandlers() }, h(Prompt, { prompt: { id: 'p1', lines: [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], next: false }, title: 'Claude asks for permission', waitingFor: 'permission', sending: false })));
    expect(card.querySelectorAll('.qc-option')).toHaveLength(2);
    expect(card.querySelector('.prompt-note, [data-action="open-console"]')).toBeNull();
  });

  it('offers Open console on a prompt card without options, or says to answer in the terminal while the session has no Console tab', () => {
    const card = document.createElement('div');
    const prompt = h(Prompt, { prompt: { id: 'p2', lines: [' Type your answer:'], options: [], next: false }, title: 'Claude asks you', waitingFor: 'question', sending: false });

    card.innerHTML = html(h(TimelineActionsContext.Provider, { value: timelineHandlers() }, prompt));
    expect(card.querySelectorAll('.qc-option')).toHaveLength(0);
    expect(card.querySelector('.prompt-note')!.textContent).toBe('Answer the prompt in the terminal.');

    card.innerHTML = html(h(TimelineActionsContext.Provider, { value: { ...timelineHandlers(), openConsole: () => {} } }, prompt));
    expect(card.querySelector('[data-action="open-console"]')!.textContent).toBe('Open console');
    expect(card.querySelector('.prompt-note')).toBeNull();
  });

  it('centers the questions chip 8 px over the composer in the glass', () => {
    const chip = rule(css, '.question-waiting');

    expect(chip).toMatch(/position: absolute; z-index: var\(--vc-z-popover\); bottom: 100%; margin-bottom: 8px; left: 50%; transform: translateX\(-50%\)/);
    expect(rule(css, '#composer')).toMatch(/position: relative/);
    expect(rule(css, '.glass, .question-waiting, .folder-menu')).toMatch(/backdrop-filter: blur\(8px\)/);
  });

  it('draws a question card\'s tabs without a link and removes disabled buttons\' accent border', () => {
    expect(rule(cardCss, '.qc-tab')).toMatch(/color: var\(--vc-muted\)/);
    expect(rule(cardCss, '.qc-tab')).not.toMatch(/--vc-link/);
    expect(rule(cardCss, '.qc-primary:disabled, .qc-secondary:disabled')).toMatch(/border-color: transparent/);
  });
});

import { session, showing } from './timelineFixtures.js';
import { stylesheet } from '../../test/css.js';
