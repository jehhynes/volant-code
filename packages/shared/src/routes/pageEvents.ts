// The events of the page's conversation stream (`/v1/conversation/events`), each declared once with its payload: the server emits through the
// declaration and the web page decodes each frame by it. A field the page defaults when it is left out is optional.
// Each payload's view is declared with its feature's routes.
import { PLUGIN_EVENT, pluginSlotsSchema } from './pluginRoutes.js';
import type { PluginSlots } from './pluginRoutes.js';
import { decodeEvent } from './event.js';
import type { Decoded, StreamEvent } from './event.js';
import type { StreamRoute } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
import type { Result } from './schema.js';
import { itemSchema, messageSchema, replySchema, stateSchema, turnSchema } from './conversationRoutes.js';
import type { ItemView, MessageView, ReplyView, StateView, TurnView } from './conversationRoutes.js';
import { artifactSchema } from './fileRoutes.js';
import type { ArtifactView } from './fileRoutes.js';
import { pageAppearanceSchema } from './themeRoutes.js';
import type { PageAppearance } from './themeRoutes.js';
import { SCHEME_CHOICES } from '../settings/backgroundScheme.js';
import type { BackgroundScheme, SchemeChoice } from '../settings/backgroundScheme.js';
import { pageGroupSchema, pageHeaderSchema, projectEntrySchema } from './listHeaderRoutes.js';
import type { IconTone } from '../list/marks.js';
import type { InfoNotice, PageGroup, PageHeader, ProjectEntry } from './listHeaderRoutes.js';
import { questionsSchema } from './questionRoutes.js';
import type { QuestionsView } from './questionRoutes.js';
import { scopeSchema, workItemEntrySchema } from './selectionRoutes.js';
import type { ScopeView, WorkItemEntry } from './selectionRoutes.js';
import { sessionSchema } from './sessionRoutes.js';
import type { SessionView } from './sessionRoutes.js';
import { pageTabsSchema } from './tabRoutes.js';
import type { PageTabs } from './tabRoutes.js';

/**
 * One color scheme's background image behind the page: Dim as a percentage and Blur in pixels (`web.background.<scheme>`), and the image's
 * version, which its address carries (backgroundRoutes.ts), or null with no image.
 */
export interface PageBackground {
  dim: number;
  blur: number;
  image: string | null;
}

/** Each color scheme's background image, which the page shows while it shows that scheme. */
export type PageBackgrounds = Record<BackgroundScheme, PageBackground>;

const pageBackground = objectOf<PageBackground>({ dim: numberSchema, blur: numberSchema, image: nullOr(stringSchema) });

/** The settings the page reads from its stream. */
export interface PageSettings {
  focusMode?: boolean;
  messageTimes?: boolean;
  iframeBrowser?: boolean;
  /** The dictation plugin's ID, or `off` (`web.dictation`). */
  dictation?: string;
  holdToTalk?: boolean;
  /** The key held to talk (`web.holdToTalkKey`), such as `Ctrl+Space`. */
  holdToTalkKey?: string;
  /** The language the page shows, or `system` (`web.language`). */
  language?: string;
  /** The color scheme the page shows (`web.appearance.scheme`). */
  scheme?: SchemeChoice;
  background?: PageBackgrounds;
  /** The stylesheet and token files of the themes chosen (`web.appearance.theme`), and why one did not load. */
  appearance?: PageAppearance;
}

const settings = objectOf<PageSettings>({
  focusMode: absentOr(booleanSchema),
  messageTimes: absentOr(booleanSchema),
  iframeBrowser: absentOr(booleanSchema),
  dictation: absentOr(stringSchema),
  holdToTalk: absentOr(booleanSchema),
  holdToTalkKey: absentOr(stringSchema),
  language: absentOr(stringSchema),
  scheme: absentOr(oneOf<SchemeChoice>(...SCHEME_CHOICES)),
  background: absentOr(objectOf<PageBackgrounds>({ light: pageBackground, dark: pageBackground })),
  appearance: absentOr(pageAppearanceSchema),
});

/** An environment another one holds a pairing with: its ID and its page address. */
export interface PairedEnvironment {
  id: string;
  address: string;
}

/** The server's whole state for the stream's window: on each new stream, and again when its scope changes. */
export interface Hello {
  protocol?: number;
  /** The page key, which every command names; only a page's stream has one, with its list. */
  key?: string;
  /** The environment's ID (docs/multi-environment.md § Environment identity), which names its work items in what the page keeps. */
  environment?: string;
  /** The environment's icon (`ENVIRONMENT_ICONS`), which its page and every other show beside its name. */
  icon?: string;
  /** The machine's short host name, such as `laptop`, which names this computer in the load meter; absent from an older server. */
  host?: string;
  /** The build the server runs, in words: a release's version, or where a build from source comes from; absent from an older server. */
  build?: string;
  /** When that version was packed or that commit made, in milliseconds; absent when the server does not know. */
  buildAt?: number;
  groups?: PageGroup[];
  header?: PageHeader;
  /** The projects the environment runs, which the selector's menu lists; absent from an older server. */
  projects?: ProjectEntry[];
  /** The environments this one holds a pairing with, which its own page also reaches (multi-environment.md § Auto pairing); absent from an older server. */
  paired?: PairedEnvironment[];
  /** This environment's page origin at its tailnet name, which its `127.0.0.1` page links for the environments it does not reach; absent while Tailscale names none. */
  address?: string;
  scope?: ScopeView | null;
  sessions?: SessionView[];
  items?: ItemView[];
  more?: boolean;
  /** The chapters of each turn with an item in `items`; absent from an older server. */
  chapters?: TurnView[];
  state?: StateView | null;
  unread?: number;
  /** The artifact folder an environment from before artifacts were announced lists its artifacts in, by `<owner>/<file>`; none from this build. */
  artifactsDir?: string | null;
  artifacts?: ArtifactView[];
  questions?: QuestionsView | null;
  settings?: PageSettings;
  tabs?: PageTabs | null;
  /** The plugins this environment loaded, as the page draws their slots; absent from an older server. */
  plugins?: PluginSlots[];
  /** Whether this computer's page opens Connect your process by itself; absent from an older server. */
  setup?: boolean;
}

export const HELLO: StreamEvent<'hello', Hello> = {
  name: 'hello',
  payload: objectOf<Hello>({
    protocol: absentOr(numberSchema),
    key: absentOr(stringSchema),
    environment: absentOr(stringSchema),
    icon: absentOr(stringSchema),
    host: absentOr(stringSchema),
    build: absentOr(stringSchema),
    buildAt: absentOr(numberSchema),
    groups: absentOr(arrayOf(pageGroupSchema)),
    header: absentOr(pageHeaderSchema),
    projects: absentOr(arrayOf(projectEntrySchema)),
    paired: absentOr(arrayOf(objectOf<PairedEnvironment>({ id: stringSchema, address: stringSchema }))),
    address: absentOr(stringSchema),
    scope: absentOr(nullOr(scopeSchema)),
    sessions: absentOr(arrayOf(sessionSchema)),
    items: absentOr(arrayOf(itemSchema)),
    more: absentOr(booleanSchema),
    chapters: absentOr(arrayOf(turnSchema)),
    state: absentOr(nullOr(stateSchema)),
    unread: absentOr(numberSchema),
    artifactsDir: absentOr(nullOr(stringSchema)),
    artifacts: absentOr(arrayOf(artifactSchema)),
    questions: absentOr(nullOr(questionsSchema)),
    settings: absentOr(settings),
    tabs: absentOr(nullOr(pageTabsSchema)),
    plugins: absentOr(arrayOf(pluginSlotsSchema)),
    setup: absentOr(booleanSchema),
  }),
};

/** The page's list, with its header when the server has one. */
export const LIST: StreamEvent<'list', { groups?: PageGroup[]; header?: PageHeader; projects?: ProjectEntry[] }> = {
  name: 'list',
  payload: objectOf<{ groups?: PageGroup[]; header?: PageHeader; projects?: ProjectEntry[] }>({ groups: absentOr(arrayOf(pageGroupSchema)), header: absentOr(pageHeaderSchema), projects: absentOr(arrayOf(projectEntrySchema)) }),
};

export const SCOPE: StreamEvent<'scope', { scope?: ScopeView | null }> = { name: 'scope', payload: objectOf<{ scope?: ScopeView | null }>({ scope: absentOr(nullOr(scopeSchema)) }) };

/** The selected work item's entry, when it changed. */
export const WORK_ITEM: StreamEvent<'work-item', { workItem: WorkItemEntry | null }> = { name: 'work-item', payload: objectOf<{ workItem: WorkItemEntry | null }>({ workItem: nullOr(workItemEntrySchema) }) };

export const SESSION: StreamEvent<'session', { session: SessionView }> = { name: 'session', payload: objectOf({ session: sessionSchema }) };

/** A message added or changed; `giveBack` for one the page gives back to its draft though another page sent it. */
export const MESSAGE: StreamEvent<'message', { message: MessageView; giveBack?: boolean }> = { name: 'message', payload: objectOf<{ message: MessageView; giveBack?: boolean }>({ message: messageSchema, giveBack: absentOr(booleanSchema) }) };

export const REPLY: StreamEvent<'reply', { reply: ReplyView }> = { name: 'reply', payload: objectOf({ reply: replySchema }) };

/** The turns of the page's session whose chapters changed, sent at most once per session every 250 ms. */
export const TURN_CHAPTERS: StreamEvent<'turn-chapters', { sessionId: string; turns: TurnView[] }> = {
  name: 'turn-chapters',
  payload: objectOf<{ sessionId: string; turns: TurnView[] }>({ sessionId: stringSchema, turns: arrayOf(turnSchema) }),
};

/** The state History shows at its top, or null for none. */
export const STATE: StreamEvent<'state', { state: StateView | null }> = { name: 'state', payload: objectOf({ state: nullOr(stateSchema) }) };

/** An artifact added or changed, or one removed, which names only its path. */
export type ArtifactChange = { artifact: ArtifactView; removed?: false } | { artifact: { path: string }; removed: true };

const removedArtifact = objectOf<{ artifact: { path: string }; removed: true }>({ artifact: objectOf({ path: stringSchema }), removed: { parse: () => ({ value: true }) } });

const changedArtifact = objectOf<{ artifact: ArtifactView; removed?: false }>({ artifact: artifactSchema, removed: absentOr({ parse: (value) => (value === false ? { value } : { error: 'Expected false.' }) }) });

export const ARTIFACT: StreamEvent<'artifact', ArtifactChange> = {
  name: 'artifact',
  payload: { parse: (value): Result<ArtifactChange> => ((value as { removed?: unknown } | null)?.removed === true ? removedArtifact.parse(value) : changedArtifact.parse(value)) },
};

/** A work item's unread count, while it is its current session's. */
export const UNREAD: StreamEvent<'unread', { workItemId: number; count: number }> = { name: 'unread', payload: objectOf({ workItemId: numberSchema, count: numberSchema }) };

export const QUESTIONS: StreamEvent<'questions', { questions: QuestionsView }> = { name: 'questions', payload: objectOf({ questions: questionsSchema }) };

/** The view's settings changed in settings.json. */
export const SETTINGS: StreamEvent<'settings', { settings?: PageSettings }> = { name: 'settings', payload: objectOf<{ settings?: PageSettings }>({ settings: absentOr(settings) }) };

/** A needs-you message, which each page shows as its device's switches say. */
export interface NeedsItem {
  workItemId: number;
  message: string;
  /** The codicon of its list row's mark, and its tone; absent from an older server. */
  icon?: string;
  tone?: IconTone;
}

/** The work items of the page's projects that started needing the operator, sent to every page. */
export const NEEDS: StreamEvent<'needs', { items: NeedsItem[] }> = {
  name: 'needs',
  payload: objectOf<{ items: NeedsItem[] }>({ items: arrayOf(objectOf<NeedsItem>({ workItemId: numberSchema, message: stringSchema, icon: absentOr(stringSchema), tone: absentOr(oneOf<IconTone>('muted', 'attention', 'error')) })) }),
};

/** A one-time notice, which the page shows as a toast. */
export const NOTICE: StreamEvent<'notice', { notice: InfoNotice }> = { name: 'notice', payload: objectOf({ notice: objectOf<InfoNotice>({ id: stringSchema, text: stringSchema, at: numberSchema, icon: absentOr(stringSchema) }) }) };

/** A device paired through a pairing link or code, by its ID in the device list; sent to this environment's own pages; Devices lists it on this computer's. */
export const DEVICE_PAIRED: StreamEvent<'device-paired', { id: string }> = { name: 'device-paired', payload: objectOf({ id: stringSchema }) };

/** Another environment paired with this one by a link code this one showed, by its ID; sent to this environment's own pages, as `device-paired` is. */
export const ENVIRONMENT_PAIRED: StreamEvent<'environment-paired', { id: string }> = { name: 'environment-paired', payload: objectOf({ id: stringSchema }) };

/** settings.json changed on disk. */
export const SETTINGS_RELOADED: StreamEvent<'settings-reloaded', Record<string, never>> = { name: 'settings-reloaded', payload: objectOf({}) };

/** Whether setup is still offered, as `hello` says it. */
export const SETUP: StreamEvent<'setup', { offered: boolean }> = { name: 'setup', payload: objectOf<{ offered: boolean }>({ offered: booleanSchema }) };

/** The environment's plugins after a reload of settings.json, as `hello` lists them. */
export const PLUGINS: StreamEvent<'plugins', { plugins: PluginSlots[] }> = { name: 'plugins', payload: objectOf<{ plugins: PluginSlots[] }>({ plugins: arrayOf(pluginSlotsSchema) }) };

/**
 * Another device ticked a changed file viewed at its content hash, or cleared its tick, in one of the work item's worktrees (its path, `''` for
 * the session's folder) and a Changes range (`''` for uncommitted).
 */
export interface Viewed {
  workItemId: number;
  worktree: string;
  path: string;
  hash: string;
  viewed: boolean;
  range?: string;
}

export const VIEWED: StreamEvent<'viewed', Viewed> = {
  name: 'viewed',
  payload: objectOf<Viewed>({ workItemId: numberSchema, worktree: stringSchema, path: stringSchema, hash: stringSchema, viewed: booleanSchema, range: absentOr(stringSchema) }),
};

/** A grouping by intent of one of a work item's worktrees started, ended or failed: its pages read the grouping and their lists again. */
export const INTENTS: StreamEvent<'intents', { workItemId: number; worktree: string }> = { name: 'intents', payload: objectOf<{ workItemId: number; worktree: string }>({ workItemId: numberSchema, worktree: stringSchema }) };

/** Another page picked one of a work item's worktrees, or cleared its pick (null), or showed one, which clears its new-changes dot. */
export interface WorktreeChosen {
  workItemId: number;
  /** The pick now; left out when only what was seen changed. */
  pick?: string | null;
  /** The worktree whose dot cleared, with the stamp now seen. */
  seen?: { path: string; stamp: string };
  /** The worktree whose view's base changed, with the base now, null for the repository's. */
  base?: { path: string; base: string | null };
}

export const WORKTREE_PICK: StreamEvent<'worktree-pick', WorktreeChosen> = {
  name: 'worktree-pick',
  payload: objectOf<WorktreeChosen>({ workItemId: numberSchema, pick: absentOr(nullOr(stringSchema)), seen: absentOr(objectOf<{ path: string; stamp: string }>({ path: stringSchema, stamp: stringSchema })), base: absentOr(objectOf<{ path: string; base: string | null }>({ path: stringSchema, base: nullOr(stringSchema) })) }),
};

/** A work item's tabs changed; `opId` goes to the page whose request changed them. */
export const TABS: StreamEvent<'tabs', { workItemId: number; tabs: PageTabs; opId?: string }> = { name: 'tabs', payload: objectOf<{ workItemId: number; tabs: PageTabs; opId?: string }>({ workItemId: numberSchema, tabs: pageTabsSchema, opId: absentOr(stringSchema) }) };

/** The server's keep-alive, which the page's watchdog sees. */
export const TICK: StreamEvent<'tick', Record<string, never>> = { name: 'tick', payload: objectOf({}) };

/** Every event of the page's stream. */
export const PAGE_EVENTS = [HELLO, LIST, SCOPE, WORK_ITEM, SESSION, MESSAGE, REPLY, TURN_CHAPTERS, STATE, ARTIFACT, UNREAD, QUESTIONS, SETTINGS, NEEDS, NOTICE, SETTINGS_RELOADED, SETUP, PLUGINS, PLUGIN_EVENT, DEVICE_PAIRED, ENVIRONMENT_PAIRED, VIEWED, INTENTS, WORKTREE_PICK, TABS, TICK] as const;

/**
 * The page's own stream, which opens a page key for this sign-in and sends it in `hello`, then the events of `PAGE_EVENTS`. It names no page key:
 * the page's sign-in is its access.
 */
export const PAGE_STREAM: StreamRoute<Record<string, never>> = {
  method: 'GET',
  path: '/v1/conversation/events',
  input: objectOf<Record<string, never>>({}),
  response: 'stream',
  access: { localOnly: false, scope: 'none' },
};

/** An event of the page's stream, as the page reads it. */
export type PageEvent = Decoded<(typeof PAGE_EVENTS)[number]>;

/** Decodes a frame of the page's stream: the event, why it does not parse, or null for an event the page does not know. */
export function decodePageEvent(name: string, data: string): Result<PageEvent> | null {
  return decodeEvent(PAGE_EVENTS, name, data);
}
