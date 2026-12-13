// The Console feature: its tab, and its pane, which mounts the console of the shown session and disposes it
// once no pane shows it; a change of layout moves the pane, and the console with it. The page reaches it only through what it returns.
import { h } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CONSOLE_INPUT, SWITCH_MODE } from '@volant/shared/routes/sessionInputRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import type { SessionMode } from '@volant/shared/sessionMode';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import { useAfterDraw } from '../shell/frame.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import type { Store } from '../shell/store.js';
import { consoleNote, hasConsole, offersTerminal, STRUCTURED_NOTE } from './consoleState.js';
import type { TabKind } from '../tabs/tabs.js';
import type { ConsoleOptions, MountedConsole } from './console.js';
import { consoleKind } from './consoleTab.js';
import type { PageKey } from '../connection/environment.js';
import { environmentUrl, keyText, streamInit } from '../connection/environment.js';

/** What the console's script, `console.js`, offers once loaded. */
export interface ConsoleModule {
  mount(host: HTMLElement, options: ConsoleOptions): MountedConsole;
}

/** The environment's and the shell's ports the Console feature takes. */
export interface ConsolePorts {
  /** Posts a page command (call.ts). */
  post: Post<Answer>;
  /** A new `opId` for a command. */
  newOp(): string;
  EventSource: new (url: string, init?: EventSourceInit) => EventSource;
  /** Loads the console's script and styles (`loadConsole`); null when they cannot load. */
  load(): Promise<ConsoleModule | null>;
  /** Ends a console kept with the page. */
  signal: AbortSignal;
}

/** The Console feature as the page composes it: its tab kind, and its end of a console a pool ticket covered. */
export interface ConsoleFeature {
  readonly kind: TabKind;
  /** Whether the session has a console, closed tab or not: Open console shows while it does. */
  available(): boolean;
  /** Opens the Console tab, selected, again if it was closed: what Open console does. */
  open(): void;
  /** Whether the work item's Console tab is closed, kept for it on this device (`TabSets`). */
  readonly tabs: TabSetPart;
  /** In the page's tree: a console kept while a pool ticket covered it ends once none covers it and its pane, drawn in the same draw, has not taken it back. */
  Covered(): null;
}

/** A line of text in the console's place. */
function emptyLine(text: string): HTMLElement {
  const line = document.createElement('p');

  line.className = 'empty';
  line.textContent = text;
  return line;
}

/** One console: its element, which a pane shows and the console's script draws in once loaded, and what is mounted there. */
interface Screen {
  readonly id: string;
  readonly host: HTMLElement;
  mounted: MountedConsole | null;
  ended: boolean;
}

/**
 * Builds the Console feature from its ports, the store, the page key (connection slice), the scope and session shown (session slice), the tab choice, the
 * pool ticket shown (`pool`), and the kind the conversation's pane shows in place of a Console gone while that kind has something to show.
 */
export function consoleFeature(
  ports: ConsolePorts,
  store: Store,
  connection: Pick<ConnectionSlice, 'key'>,
  session: Pick<SessionSlice, 'scope' | 'session'>,
  tabs: Pick<TabCommands, 'choose' | 'closeTab' | 'pick'>,
  pool: { shown(): string | null },
  fallback: TabKind,
): ConsoleFeature {
  let loading: Promise<ConsoleModule | null> | null = null;
  /** The console a pool ticket covers, kept for when its work item shows again, as the server keeps its stream. */
  let kept: Screen | null = null;
  /** Loads the console's script once, and again after a load that failed. */
  const load = (): Promise<ConsoleModule | null> => {
    const once = (loading ??= ports.load());

    void once.then((module) => {
      if (module === null && loading === once) loading = null;
    });
    return once;
  };
  const end = (screen: Screen): void => {
    screen.ended = true;
    screen.mounted?.dispose();

    if (kept === screen) kept = null;
  };

  ports.signal.addEventListener('abort', () => kept !== null && end(kept));

  /**
   * Opens a console for the session shown, by the page key, scope generation, session and launch (`id`), which the server ends a console for,
   * mounted once its script has loaded while it is in the page; one that left the page meanwhile ends, and shows again as another.
   */
  const open = (id: string, pageKey: PageKey, sessionId: string, launch: string | null): Screen => {
    const host = document.createElement('div');
    const screen: Screen = { id, host, mounted: null, ended: false };

    host.className = 'console';
    host.dataset['console'] = id;
    host.append(emptyLine('Loading the console…'));
    void load().then((module) => {
      if (screen.ended) {
        return;
      }

      if (!host.isConnected) {
        end(screen);
        return;
      }

      if (module === null) {
        host.replaceChildren(emptyLine('The console could not be loaded. Reload the page to try again.'));
        return;
      }

      host.replaceChildren();
      screen.mounted = module.mount(host, {
        url: environmentUrl(pageKey.environment, `/v1/conversation/console?pageKey=${encodeURIComponent(pageKey.value)}&sessionId=${encodeURIComponent(sessionId)}`),
        EventSource: ports.EventSource,
        ...(streamInit(pageKey.environment) === undefined ? {} : { init: streamInit(pageKey.environment)! }),
        type: async (data, size) => {
          const answer = await call(ports.post, CONSOLE_INPUT, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), sessionId, launch, data, ...size });

          return 'value' in answer ? null : String(answer.failed.body['error'] ?? `The keys were not sent to the session (status ${answer.failed.status}).`);
        },
        copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
      });
    });
    return screen;
  };

  /**
   * One console's screen in its pane, by its id: the console a pool ticket covered when it is the same, else a new one; it ends with the screen
   * unless a pool ticket covers it then. A change of layout moves it as it is.
   */
  const Shown = ({ id, pageKey, sessionId, launch }: { id: string; pageKey: PageKey; sessionId: string; launch: string | null }) => {
    const box = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
      const screen = kept?.id === id ? kept : open(id, pageKey, sessionId, launch);

      if (kept !== null && kept !== screen) end(kept);
      kept = null;
      box.current!.append(screen.host);

      return () => {
        if (pool.shown() !== null && !screen.ended) {
          kept = screen;
        } else {
          end(screen);
        }
      };
    }, []);

    return h('div', { class: 'console-box', ref: box });
  };

  /**
   * The switch of the session shown to `to`, Open in terminal or Run structured, with why it cannot switch now; a refusal for background work
   * the operator has not agreed to end offers to end it and switch.
   */
  const Switch = ({ sessionId, to, refusal }: { sessionId: string; to: SessionMode; refusal: string | null }) => {
    const [state, setState] = useState<{ busy: boolean; error: string | null; background: boolean }>({ busy: false, error: null, background: false });
    const label = to === 'terminal' ? 'Open in terminal' : 'Run structured';
    const go = async (endsBackgroundWork: boolean): Promise<void> => {
      setState({ busy: true, error: null, background: false });

      const answer = await call(ports.post, SWITCH_MODE, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), sessionId, to, ...(endsBackgroundWork ? { endsBackgroundWork: true } : {}) });

      setState('value' in answer ? { busy: false, error: null, background: false } : { busy: false, error: String(answer.failed.body['error'] ?? 'The session was not switched.'), background: answer.failed.body['code'] === REFUSAL.backgroundWork });
    };

    return h('div', { class: 'console-switch' }, [
      h('button', { type: 'button', class: 'dialog-button emphasis', 'data-action': `switch-${to}`, disabled: state.busy || refusal !== null, title: refusal ?? undefined, onClick: () => void go(false) }, state.busy ? 'Switching…' : label),
      refusal === null && state.error === null ? null : h('span', { class: 'dialog-note', role: 'status' }, state.error ?? refusal),
      state.background ? h('button', { type: 'button', class: 'dialog-button emphasis danger', 'data-action': `switch-${to}-ending-work`, disabled: state.busy, onClick: () => void go(true) }, `End background work and ${label.toLowerCase()}`) : null,
    ]);
  };

  /**
   * The Console tab's pane: the held session the page shows, current or earlier, or why it has none; for a session that switches modes, its
   * switch: Open in terminal in place of a structured session's console, and Run structured above a terminal session's.
   */
  const Pane = () => {
    const current = session.session();
    const key = connection.key();

    if (current !== null && offersTerminal(current)) {
      return h('div', { class: 'console-structured' }, [h('p', { class: 'empty' }, STRUCTURED_NOTE), h(Switch, { key: `${current.id} ${current.launch ?? ''}`, sessionId: current.id, to: 'terminal', refusal: current.modes.switchRefusal })]);
    }

    const why = consoleNote(current);

    if (why !== null || current === null || key === null) {
      return h('p', { class: 'empty' }, why ?? 'Connecting to the server…');
    }

    const id = `${keyText(key)} ${session.scope()?.scopeGen ?? ''} ${current.id} ${current.launch ?? ''}`;
    const shown = h(Shown, { key: id, id, pageKey: key, sessionId: current.id, launch: current.launch });

    return current.modes.switchTo === 'structured' ? h('div', { class: 'console-with-switch' }, [h(Switch, { key: `${current.id} ${current.launch ?? ''}`, sessionId: current.id, to: 'structured', refusal: current.modes.switchRefusal }), shown]) : shown;
  };

  const available = (): boolean => hasConsole(session.session()) || offersTerminal(session.session());
  // The session each work item closed its Console tab for: another session shows the tab again.
  const closedFor = store.own<'consoleClosed', Readonly<Record<number, string>>>('consoleClosed', {});
  const sessionId = (): string => session.session()?.id ?? '';
  const closed = (): boolean => {
    const workItemId = session.scope()?.workItemId;

    return workItemId != null && closedFor.get()[workItemId] === sessionId();
  };
  const setClosed = (workItemId: number, key: string | null): void => {
    const { [workItemId]: _, ...rest } = closedFor.get();

    closedFor.set(key === null ? rest : { ...rest, [workItemId]: key });
  };
  const unclose = (): void => {
    const workItemId = session.scope()?.workItemId;

    if (workItemId != null) setClosed(workItemId, null);
  };
  const choose = (): void => {
    unclose();
    tabs.choose(kind);
  };
  const kind: TabKind = consoleKind({
    available,
    closed,
    Pane,
    choose,
    reopen: () => {
      unclose();
      tabs.pick(kind, true);
    },
    hide: () => {
      const workItemId = session.scope()?.workItemId;

      if (workItemId != null) setClosed(workItemId, sessionId());
    },
    closeTab: (focused) => tabs.closeTab(kind.id, focused),
    fallback: () => fallback,
  });

  return {
    kind,
    available,
    open: choose,
    tabs: {
      valid: (set) => set['closed'] === undefined || typeof set['closed'] === 'string',
      keep: () => (closed() ? { closed: sessionId() } : {}),
      restore: (set, workItemId) => setClosed(workItemId, typeof set['closed'] === 'string' ? set['closed'] : null),
    },
    Covered: () => {
      const covered = pool.shown() !== null;

      // Once the pane drew, as a pool ticket stops covering it.
      useAfterDraw(() => {
        if (!covered && kept !== null && pool.shown() === null) end(kept);
      }, [covered]);
      return null;
    },
  };
}

/** The console script's and xterm.js styles' hashed names in the build this page was built with (`packages/web/assets.mjs`). */
declare const __CONSOLE_JS__: string;
declare const __XTERM_CSS__: string;

/**
 * Loads the console's script and xterm.js's styles, of the build this page was built with, from the server, the first time a console shows;
 * null when either cannot load, as after a server update.
 */
export function loadConsole(): Promise<ConsoleModule | null> {
  return new Promise((resolve) => {
    const styles = document.createElement('link');
    const script = document.createElement('script');
    let waiting = 2;
    let failed = false;
    const settle = (loaded: boolean) => {
      failed ||= !loaded;
      if (--waiting === 0) resolve(failed ? null : (globalThis as { volantConsole?: ConsoleModule }).volantConsole ?? null);
    };

    styles.rel = 'stylesheet';
    styles.href = `/page/${__XTERM_CSS__}`;
    styles.onload = () => settle(true);
    styles.onerror = () => settle(false);
    script.src = `/page/${__CONSOLE_JS__}`;
    script.onload = () => settle(true);
    script.onerror = () => settle(false);
    document.head.append(styles, script);
  });
}
