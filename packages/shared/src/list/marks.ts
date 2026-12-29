// The list's group and mark descriptors: the key of what each group and mark is called, and how the page and the extension draw it.
import type { StateKey } from '../language/stateTexts.js';

export type DoneReason = 'session' | 'operator' | 'unassigned';

/** The key of how work ended, in words. */
export const DONE_KEYS = { session: 'state.done.session.status', operator: 'state.done.operator.status', unassigned: 'state.done.unassigned.status' } as const satisfies Record<DoneReason, StateKey>;

/** The list's groups: Blocked on you, Ready for review, In progress, Unstarted and Done; Snoozed is the list's own. */
export type Group = 'blocked' | 'review' | 'progress' | 'unstarted' | 'done';

/** The key of each group's name. */
export const GROUP_KEYS = {
  blocked: 'state.group.blocked.label',
  review: 'state.group.review.label',
  progress: 'state.group.progress.label',
  unstarted: 'state.group.unstarted.label',
  done: 'state.group.done.label',
  snoozed: 'state.group.snoozed.label',
} as const satisfies Record<Group | 'snoozed', StateKey>;

/** What differs between rows of one group: what the operator must do, the working phase, or how the work ended. */
export type Mark = 'question' | 'permission' | 'send' | 'review' | 'finished' | 'blocked' | 'failed' | 'queued' | 'setup' | 'running' | 'limited' | 'idle' | 'triaging' | 'done-session' | 'done-operator' | 'done-unassigned';

/** The key of each mark in words, for its tooltip. */
export const MARK_KEYS = {
  question: 'state.mark.question.status',
  permission: 'state.mark.permission.status',
  send: 'state.mark.send.status',
  review: 'state.mark.review.status',
  finished: 'state.mark.finished.status',
  blocked: 'state.mark.blocked.status',
  failed: 'state.mark.failed.status',
  queued: 'state.mark.queued.status',
  setup: 'state.mark.setup.status',
  running: 'state.mark.running.status',
  limited: 'state.mark.limited.status',
  idle: 'state.mark.idle.status',
  triaging: 'state.mark.triaging.status',
  'done-session': DONE_KEYS.session,
  'done-operator': DONE_KEYS.operator,
  'done-unassigned': DONE_KEYS.unassigned,
} as const satisfies Record<Mark, StateKey>;

/**
 * Each mark's glyph in codicon.ttf, or in volant-icons.ttf for an extra icon (`icons.ts`), for the Chrome extension's pills; Queued's `clock`
 * is an alias of `history`.
 */
export const MARK_GLYPHS: Record<Mark, string> = {
  question: '\u{eb32}',
  permission: '\u{eb53}', // shield
  send: '\u{ec0f}',
  review: '\u{ea70}', // eye
  finished: '\u{ea70}', // eye
  blocked: '\u{ead1}', // debug-pause
  failed: '\u{ea87}', // error
  queued: '\u{ea82}', // clock
  setup: '\u{eb6d}', // tools
  running: '\u{eb19}', // loading
  limited: '\u{f700}', // vc-hourglass
  idle: '\u{ebb5}', // circle-large-outline
  triaging: '\u{eb19}', // loading
  'done-session': '\u{eab2}', // check
  'done-operator': '\u{eb99}', // account
  'done-unassigned': '\u{ea6e}', // sign-out
};

/**
 * Each mark's codicon name, the icon `MARK_GLYPHS` draws, for a page that draws codicons by class: one mapping for every
 * place the web page draws a mark.
 */
export const MARK_ICONS: Record<Mark, string> = {
  question: 'question',
  permission: 'shield',
  send: 'send',
  review: 'eye',
  finished: 'eye',
  blocked: 'debug-pause',
  failed: 'error',
  queued: 'clock',
  setup: 'tools',
  running: 'loading',
  limited: 'vc-hourglass',
  idle: 'circle-large-outline',
  triaging: 'loading',
  'done-session': 'check',
  'done-operator': 'account',
  'done-unassigned': 'sign-out',
};

/**
 * How strongly a mark or a session icon is drawn: `muted`, in the secondary text color, for every state that needs nothing of the operator;
 * `attention`, in the warning color, for one that waits on the operator or on a usage limit; `error` for a failure. One rule for every place
 * the web page draws one, so color means the same everywhere.
 */
export type IconTone = 'muted' | 'attention' | 'error';

export const MARK_TONES: Record<Mark, IconTone> = {
  question: 'attention',
  permission: 'attention',
  send: 'attention',
  review: 'muted',
  finished: 'muted',
  blocked: 'attention',
  failed: 'error',
  queued: 'muted',
  setup: 'muted',
  running: 'muted',
  limited: 'attention',
  idle: 'muted',
  triaging: 'muted',
  'done-session': 'muted',
  'done-operator': 'muted',
  'done-unassigned': 'muted',
};

/** The marks drawn spinning: a session at work. */
export const SPINNING_MARKS: ReadonlySet<Mark> = new Set<Mark>(['running', 'triaging']);

/** A session's state as an icon: its mark's when one means the same, else `starting`, `ended` or `none` for no session. */
export type SessionIcon = 'question' | 'permission' | 'running' | 'limited' | 'idle' | 'failed' | 'starting' | 'ended' | 'none';

/**
 * The codicon of each session state, `~spin` for one that spins: the same icon as the mark of that meaning, so a session waiting on a question
 * shows the list's question mark and an idle one its Idle mark. `check` is left to Done.
 */
export const SESSION_ICONS: Record<SessionIcon, string> = {
  question: MARK_ICONS.question,
  permission: MARK_ICONS.permission,
  running: `${MARK_ICONS.running}~spin`,
  limited: MARK_ICONS.limited,
  idle: MARK_ICONS.idle,
  failed: MARK_ICONS.failed,
  starting: `${MARK_ICONS.running}~spin`,
  // A small stop in a circle, of one weight with the other circle icons, rather than a heavy filled square.
  ended: 'stop-circle',
  none: 'circle-slash',
};

/** Each session icon's tone (`IconTone`). */
export const SESSION_TONES: Record<SessionIcon, IconTone> = {
  question: MARK_TONES.question,
  permission: MARK_TONES.permission,
  running: 'muted',
  limited: MARK_TONES.limited,
  idle: 'muted',
  failed: MARK_TONES.failed,
  starting: 'muted',
  ended: 'muted',
  none: 'muted',
};
