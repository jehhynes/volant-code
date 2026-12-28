// The page's list and its header: the rows and groups, the header's sources, notices and choices,
// and the header's routes: the source toggles, the auto-start switch, Check sources now, the bell's dismissals, the search further back and the list read whole.
import type { IconTone, Mark } from '../list/marks.js';
import type { IconShapes, TileColor } from '../list/workLook.js';
import type { ModelPreference } from '../models.js';
import type { HarnessDescriptor } from './newSessionRoutes.js';
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { Route } from './route.js';
import { actionIdSchema } from './workItemActionRoutes.js';
import type { PageAction } from './workItemActionRoutes.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, textUpTo, viewOf } from './schema.js';
import type { Schema } from './schema.js';

/** The work item's active error or warning, shown in the open work item above the composer; absent when none. */
export interface PageRowIssue {
  tone: IconTone;
  text: string;
}

/** A row of the page's list: the server's list row's three lines, mark and stripe (`PageRow` in the server's `readModel.ts`). */
export interface PageRow {
  /** The work item's ID, or null on a pool ticket's row, which has no conversation and carries its ticket's ID instead. */
  workItemId: number | null;
  ticketId: number | null;
  /** The key of the ticket's project; absent from an older server. */
  project?: string;
  /** The work item's name, else its ticket's title. */
  title: string;
  /** The ticket's title while the work item has a name, which the row's tooltip and the header's show under it; left out otherwise. */
  sourceTitle?: string;
  /** The work item's tile, while it has an icon, a letter or a color chosen: its icon's shapes or its letter, null for none, and its color. */
  tile?: { icon: IconShapes | null; letter: string | null; color: TileColor };
  /** When the work item was pinned to the side bar, which orders the pinned ones; left out while not pinned. */
  pinnedAt?: number;
  /** Line 1: the priority in words, which its dot stands for, or null, and the time at its end. */
  priority: string | null;
  /**
   * The time at line 1's end: its text, what it counts (`label`, such as `Waiting since`) from when (`at`), and to when on a done row
   * that counts its time in queue (`until`); `label` and `at` are absent from an older server.
   */
  time: { text: string; label?: string; at?: number; until?: number } | null;
  ticket: string;
  sourceKind: string;
  /** The name of the ticket's source, which the list's source filter tells apart from others of its kind; absent from an older server. */
  source?: string;
  /** The ticket's URL; empty for an ad-hoc ticket. */
  url: string;
  /** Line 2's repository: its shown name, and its whole name or folder; absent when not known. */
  repo?: { text: string; title: string };
  /** Line 2's reference to the ticket in its source, such as `#18941`, which opens the ticket; absent where it has none. */
  ref?: string;
  /** The playbook, or what stands in for one, such as `ad-hoc` or `dev:triage`, which search and History show. */
  playbook: string;
  /** `playbook` stands in for a playbook, so line 2 leaves it out; absent for a real playbook. */
  standIn?: true;
  /**
   * Line 2: the ticket's links, each with its codicon glyph or SVG icon, its color in each theme or none, and its state on its host when read;
   * then at the line's end the playbook, the comment icon and the Returned count.
   */
  links: Array<{ label: string; url: string; kind: 'pr' | 'issue' | 'url'; badge: string; glyph: string; icon?: SourceIcon; color: { dark: string; light: string } | null; state?: LinkState; mentioned: boolean }>;
  returned: number;
  /** The operator's comments, each under its time, oldest first, which line 2's comment icon marks and the row's card shows; null with none. */
  comment: { glyph: string; title: string } | null;
  /** Line 3: the mark, then the details, each colored by its tone. */
  mark: { kind: Mark; glyph: string; title: string; icon?: string; tone?: IconTone } | null;
  details: Array<{ text: string; title: string | null; tone: 'warning' | 'error' | 'dim' | null }>;
  /** The work item's active error or warning, shown in the open work item above the composer; absent when none. */
  issue?: PageRowIssue;
  stripe: 'error' | 'warning' | 'turn' | null;
  dim: boolean;
  /** The row's controls the page offers, in the row menu's order. */
  actions: PageAction[];
  /** The control shown as the row's button, when the page offers it. */
  main: string | null;
  /** What the list's search matches: the work item's name, the ticket's title, key, linked pull requests and issues, playbook, group and branch. */
  search: string;
  /**
   * What the row opens, each with its codicon's name: Open in VS Code, which the server runs with `row-command`, and Open report, whose draft
   * the page opens in its artifact's tab (`artifact`), or in a file tab (`file`): for a draft stored as a file path whose file was gone, or for
   * an artifact the work item no longer lists, as after its file was deleted, so the tab says the file is gone.
   */
  opens: Array<{ label: string; icon: string; artifact?: string; file?: string }>;
  /** A Done row's date band, such as `Today`, or an older Done row's month, such as `October 2026`; null in the other groups. */
  band: string | null;
  /** Line 1's waiting questions after the title: how many of the work item's questions wait on the operator; missing or 0 for none. */
  questions?: number;
  /** A session other than the current one whose prompt the questions wait in, which they open; absent for the current session. */
  questionSession?: string;
  /** The prompt of `questionSession`, a child, shows in the work item's current conversation too, which the questions open; a page of an earlier build opens the child. */
  questionsInCurrent?: true;
  /** The ticket whose History the row's menu opens: its ID and key; null when the row offers none. */
  history: { ticketId: number; key: string } | null;
  /** The harness of the work item's latest session, whose mark ends line 3, muted once the session has ended or failed; absent with no session. */
  harness?: { id: string; live: boolean };
  /**
   * The numbers its group orders it by, compared in turn, lowest first, so a page merges one group's rows from several environments in the
   * server's order (docs/multi-environment.md § The page and its environments); absent from an older server.
   */
  order?: number[];
  /**
   * What another environment needs to start the work item's ticket there: the source by name and kind, the ticket, and the playbook the row
   * shows; only on the managing environment's row that may start elsewhere (docs/multi-environment.md § Starting a ticket in another environment).
   */
  startElsewhere?: { source: string; kind: string; sourceKey: string; url: string; shown: string | null };
  /**
   * Why the managing environment's unstarted work item's ticket can start only there, such as "It is snoozed"; only while the environment is
   * named as a project's manager, so another environment may run it.
   */
  onlyHere?: string;
  /** The environment the ticket was last worked in, by ID, when that is another one, where Start runs it by default. */
  workedIn?: string;
  /** An unstarted ad-hoc work item's saved prompt, which its start draft's box starts with; absent otherwise. */
  adhocPrompt?: string;
  /** A pool ticket's playbooks its start draft may choose, triage's among them; absent on a work item's row or with no other to choose. */
  playbooks?: string[];
  /** What each of `playbooks` runs with, by name, which fills the start draft's Model and harness chip. */
  runAs?: Record<string, ModelPreference>;
  /** The branch of the work item's newest worktree; absent with none. */
  branch?: string;
  /** The latest session's model ID, as launched or else as asked for, and its effort; each absent where it named none. */
  model?: string;
  effort?: string;
  /** When the work item last started working (`runStartedAt`) and when it was made; absent on a pool ticket's row, and before it started. */
  startedAt?: number;
  createdAt?: number;
}

/**
 * A linked pull request's or issue's state on its host: a pull request is `open`, `draft`, `queued` (in the merge queue), `merged` or `closed`;
 * an issue is `open`, `completed` or `not-planned`.
 */
export type LinkState = 'open' | 'draft' | 'queued' | 'merged' | 'closed' | 'completed' | 'not-planned';

/** One group of the page's list, in its order. */
export interface PageGroup {
  readonly key: string;
  readonly title: string;
  /** The group's codicon glyph. */
  readonly glyph: string;
  readonly empty: string | null;
  readonly rows: readonly Readonly<PageRow>[];
}

/** One header icon: the configured sources of one kind (`SourceGroup` in the server's `readModel.ts`). */
export interface SourceGroup {
  kind: string;
  label?: string;
  icon?: SourceIcon;
  /** Whether any source of the kind is polled. */
  enabled: boolean;
  /** The icon's tooltip: each source and whether it is polled, then what a click does. */
  title: string;
  /** `lookup`: the environment looks up one ticket of the source, so another page may start the source's tickets there. */
  sources: Array<{ name: string; enabled: boolean; lookup?: boolean; project?: string }>;
}

/** What a notice's button does; `settings`, which opens `page` or Settings' first, `holder-restart` and `update`, which asks before it installs `version`, work on this computer's page only; `sources` shows the list header's sources. */
export type NoticeAction =
  | { kind: 'settings'; label: string; page?: string }
  | { kind: 'held' | 'poll' | 'sources'; label: string }
  | { kind: 'holder-restart'; label: string; confirm: { question: string; detail: string; action: string } }
  | { kind: 'update'; label: string; version: string };

/**
 * A notice the list header's bell lists: `action` asks the operator to act and is counted on the
 * bell; `transient` is a state that ends by itself, listed but not counted. `at` is when the server first showed it; `dismissible` notices
 * take ×, which the server keeps for every device.
 */
export interface PageNotice {
  id: string;
  class: 'action' | 'transient';
  text: string;
  /** The text's tooltip, with the IDs and addresses the text leaves out. */
  title?: string;
  at: number;
  dismissible: boolean;
  action?: NoticeAction;
}

/** A one-time notice, the `notice` event's `notice`, which the page shows as a toast and never keeps. */
export interface InfoNotice {
  id: string;
  text: string;
  at: number;
  /** The toast's codicon; `info` without one. */
  icon?: string;
}

/** What the list's header shows besides the list (`PageHeader` in the server's `readModel.ts`). */
export interface PageHeader {
  /** The bell's notices, oldest first; empty with none. */
  readonly notices: readonly PageNotice[];
  readonly sources: readonly SourceGroup[];
  /** The repositories in settings, in the order New session offers them, each with its project's key (absent from an older server). */
  readonly repos: ReadonlyArray<{ readonly name: string; readonly folder: string; readonly project?: string }>;
  /** The schedules the New session form can run now, each with its project's key (absent from an older server). */
  readonly schedules: Array<{ name: string; playbook: string; project?: string }>;
  /** Whether the project's work from triage or a schedule starts by itself (`autoStartOf`), which the header's switch shows and sets. */
  readonly autoStart: boolean;
  /** The environment's `sessions.autoStart`, without which nothing there starts by itself; absent from an older server, which allows it. */
  readonly autoStartAllowed?: boolean;
  /** The registered harnesses in display order. */
  readonly harnesses: readonly HarnessDescriptor[];
  /**
   * The project the page shows in this environment (docs/multi-environment.md § Projects): null when this environment runs none of the projects
   * the page chose, or its settings name none; absent from an older server.
   */
  readonly project?: PageProject | null;
}

/**
 * A project an environment runs, as the selector's menu lists it, with whether a row of it is the operator's turn and whether its work starts
 * by itself there (`autoStartOf`; absent from an older server).
 */
export interface ProjectEntry extends PageProject {
  readonly waiting: boolean;
  readonly autoStart?: boolean;
}

export const projectEntrySchema = viewOf<ProjectEntry>({ key: stringSchema, name: stringSchema, managedBy: nullOr(stringSchema), color: absentOr(stringSchema), abbreviation: absentOr(stringSchema), waiting: booleanSchema, autoStart: absentOr(booleanSchema) });

/**
 * An environment's project as its list header names it: its key, its name and the ID of the environment that manages it, null when left out;
 * and its tile's color and abbreviation where settings set them, a color as `TILE_COLORS` names it.
 */
export interface PageProject {
  readonly key: string;
  readonly name: string;
  readonly managedBy: string | null;
  readonly color?: string;
  readonly abbreviation?: string;
}

/** A list row, as the page reads it in the list and in a search further back. */
export const pageRowSchema = viewOf<PageRow>({
  workItemId: nullOr(numberSchema),
  ticketId: nullOr(numberSchema),
  title: stringSchema,
  sourceKind: stringSchema,
  source: absentOr(stringSchema),
  url: stringSchema,
  links: arrayOf(viewOf<PageRow['links'][number]>({ label: stringSchema, url: stringSchema })),
  actions: arrayOf(viewOf<PageAction>({ id: actionIdSchema, label: stringSchema })),
  opens: arrayOf(viewOf<PageRow['opens'][number]>({ label: stringSchema })),
  details: arrayOf(viewOf<PageRow['details'][number]>({ text: stringSchema })),
  issue: absentOr(objectOf<PageRowIssue>({ tone: oneOf<IconTone>('muted', 'attention', 'error'), text: stringSchema })),
  search: stringSchema,
  order: absentOr(arrayOf(numberSchema)),
  startElsewhere: absentOr(viewOf<NonNullable<PageRow['startElsewhere']>>({ source: stringSchema, kind: stringSchema, sourceKey: stringSchema, url: stringSchema, shown: nullOr(stringSchema) })),
  onlyHere: absentOr(stringSchema),
  workedIn: absentOr(stringSchema),
  adhocPrompt: absentOr(stringSchema),
});

/** A group of the page's list, with its rows. */
export const pageGroupSchema = viewOf<PageGroup>({ key: stringSchema, title: stringSchema, rows: arrayOf(pageRowSchema) });

export const pageHeaderSchema = viewOf<PageHeader>({
  notices: arrayOf(viewOf<PageNotice>({ id: stringSchema, text: stringSchema })),
  sources: arrayOf(viewOf<SourceGroup>({ kind: stringSchema, enabled: booleanSchema })),
  repos: arrayOf(viewOf<PageHeader['repos'][number]>({ name: stringSchema, folder: stringSchema })),
  schedules: arrayOf(viewOf<PageHeader['schedules'][number]>({ name: stringSchema, playbook: stringSchema })),
  autoStart: booleanSchema,
  autoStartAllowed: absentOr(booleanSchema),
  project: absentOr(nullOr(viewOf<PageProject>({ key: stringSchema, name: stringSchema, managedBy: nullOr(stringSchema), color: absentOr(stringSchema), abbreviation: absentOr(stringSchema) }))),
});

/** A command's answer once the server did it. */
const done: Schema<{ done: true }> = { parse: (value) => (isObject(value) && value['done'] === true ? { value: { done: true } } : { error: 'Expected {done}.' }) };

/** Turns one source on or off; 409 with the server's refusal, such as an unknown source. */
export const SOURCE_SET: Route<{ name: string; enabled: boolean }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-source`,
  input: {
    parse: (value) =>
      isObject(value) && typeof value['name'] === 'string' && value['name'] !== '' && typeof value['enabled'] === 'boolean'
        ? { value: { name: value['name'], enabled: value['enabled'] } }
        : { error: 'Expected {pageKey, name, enabled}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page', project: { source: 'name' } },
  timeoutMs: COMMAND_MS,
};

/**
 * Turns `project`'s auto-start on or off in the database, the page's first project's when left out, or `sessions.autoStart` in settings.json while
 * settings name no project; 409 with the server's refusal.
 */
export const AUTO_START_SET: Route<{ enabled: boolean; project?: string }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-auto-start`,
  input: {
    parse: (value) =>
      isObject(value) && typeof value['enabled'] === 'boolean' && (value['project'] === undefined || typeof value['project'] === 'string')
        ? { value: { enabled: value['enabled'], ...(typeof value['project'] === 'string' ? { project: value['project'] } : {}) } }
        : { error: 'Expected {pageKey, enabled, project?}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page', project: { inProject: 'project' } },
  timeoutMs: COMMAND_MS,
};
/** Polls each source that is on now, of the page's projects and managed here; 409 with the server's refusal, such as no source on. */
/** Polls each source that is on now; 409 with the server's refusal, such as no source on. */
export const SOURCES_POLL: Route<Record<string, never>, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-poll`,
  input: { parse: () => ({ value: {} }) },
  response: done,
  access: { localOnly: false, scope: 'page', project: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Dismisses the bell's notice `id`, or with `all` every dismissible one, for every device; 409 for a notice that is gone or nothing to dismiss. */
export const NOTICE_DISMISS: Route<{ id: string } | { all: true }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-notice-dismiss`,
  input: {
    parse: (value) =>
      !isObject(value)
        ? { error: 'Expected {pageKey, id} or {pageKey, all}.' }
        : value['all'] === true
          ? { value: { all: true } }
          : typeof value['id'] === 'string' && value['id'] !== ''
            ? { value: { id: value['id'] } }
            : { error: 'Expected {pageKey, id} or {pageKey, all}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The Done rows from `since` up to the Done list. */
export interface DoneFound {
  rows: PageRow[];
  /** Whether more rows matched than the answer holds. */
  more: boolean;
}

/** The list's search further back: the Done rows from `since`, in epoch milliseconds, whose search text holds every word of `text`. */
export const DONE_SEARCH: Route<{ text: string; since: number }, DoneFound> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-search`,
  input: expecting('Expected {pageKey, text, since}, the search text and the epoch milliseconds to search from.', objectOf({ text: textUpTo(MAX_MESSAGE_CHARS), since: numberSchema })),
  response: objectOf<DoneFound>({ rows: arrayOf(pageRowSchema), more: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The page's list as its stream's `list` events carry it, read by the page's sign-in alone, with no page key. */
export const PAGE_LIST: Route<Record<string, never>, { groups: PageGroup[] }> = {
  method: 'GET',
  path: '/v1/page/list',
  input: { parse: () => ({ value: {} }) },
  response: objectOf<{ groups: PageGroup[] }>({ groups: arrayOf(pageGroupSchema) }),
  access: { localOnly: false, scope: 'none' },
  timeoutMs: READ_MS,
};

/** A color for each of the page's themes. */
export interface ThemeColor {
  dark: string;
  light: string;
}

/** An SVG path for a source kind, which the page draws in the list header, on its ticket keys, in History and on link tabs. */
export interface SourceIcon {
  viewBox: string;
  path: string;
  /** One color for both themes, or one for each. */
  color?: string | ThemeColor;
  /** Width in pixels; height stays 16 pixels. */
  width?: number;
  fillRule?: 'nonzero' | 'evenodd';
  /** The path is drawn as a thin outline rather than filled. */
  outline?: true;
  /** The color of the kind's ticket key pills, their border and a tint of their fill; without it they are plain. */
  keyColor?: ThemeColor;
}
