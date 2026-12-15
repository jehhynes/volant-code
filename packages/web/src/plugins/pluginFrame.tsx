// A plugin's frame: its page from its environment's plugin route, in a sandbox with an opaque origin, joined to the page by a MessagePort the
// page sends with `init` once per frame element. The page binds the environment, plugin and slot to the port and reads none of them from a
// message; it relays the frame's calls to the plugin's routes, opens links and work items and copies text for it, and drops any message whose
// shape does not parse. A frame that navigates itself loses its port.
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { FRAME_PROTOCOL, PLUGIN_CALL } from '@volant/shared/routes/pluginRoutes';
import type { FrameContext, FrameTheme } from '@volant/shared/routes/pluginRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { environmentUrl } from '../connection/environment.js';
import type { PageKey } from '../connection/environment.js';
import { lightScheme } from '../shell/scheme.js';
import { onThemeChange } from '../shell/appearance.js';

/** The longest text a frame may have the page copy. */
const COPY_MAX = 1_000_000;

/** The page's theme now: its scheme and every `--vc-*` variable html computes, so the frame's `base.css` and its own styles take them. */
export function frameTheme(): FrameTheme {
  const style = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};

  for (const name of Array.from(style)) {
    if (name.startsWith('--vc-')) vars[name] = style.getPropertyValue(name).trim();
  }

  return { scheme: lightScheme().matches ? 'light' : 'dark', vars };
}

/** What the page does for a frame: open a work item of its environment or the plugin's Settings page, and copy text. */
export interface FrameActions {
  openWorkItem(workItemId: number): void;
  openSettings(): void;
  copy(text: string): void;
}

export interface PluginFrameProps {
  /** The page key of the environment that serves the frame and runs its routes, and its commands. */
  pageKey: PageKey;
  post: Post;
  plugin: string;
  /** The frame's file, relative to the plugin's `ui` folder. */
  entry: string;
  slot: 'app';
  title: string;
  context: FrameContext;
  actions: FrameActions;
}

/** The frame's address: its environment's plugin route, the page key, the plugin and the file. */
export const frameUrl = (key: PageKey, plugin: string, entry: string): string =>
  `${environmentUrl(key.environment, '/page/plugin/')}${encodeURIComponent(key.value)}/${encodeURIComponent(plugin)}/${entry.split('/').map(encodeURIComponent).join('/')}`;

/** A message from a frame, parsed, or null for any other shape. */
type FromFrame = { type: 'ready' } | { type: 'call'; id: number; route: string; input: unknown } | { type: 'open'; target: { workItem: number } | { url: string } | { settings: true } } | { type: 'copy'; text: string };

export function fromFrame(data: unknown): FromFrame | null {
  const message = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const target = typeof message['target'] === 'object' && message['target'] !== null ? (message['target'] as Record<string, unknown>) : {};

  switch (message['type']) {
    case 'ready':
      return { type: 'ready' };
    case 'call':
      return Number.isSafeInteger(message['id']) && typeof message['route'] === 'string' && message['route'].length <= 100 ? { type: 'call', id: message['id'] as number, route: message['route'], input: message['input'] } : null;
    case 'open':
      if (Number.isSafeInteger(target['workItem']) && (target['workItem'] as number) > 0) return { type: 'open', target: { workItem: target['workItem'] as number } };
      if (typeof target['url'] === 'string' && /^https?:\/\//i.test(target['url'])) return { type: 'open', target: { url: target['url'] } };
      return target['settings'] === true ? { type: 'open', target: { settings: true } } : null;
    case 'copy':
      return typeof message['text'] === 'string' && message['text'].length <= COPY_MAX ? { type: 'copy', text: message['text'] } : null;
    default:
      return null;
  }
}

/** Whether the operator just pressed something, in the frame or the page, which an `open` needs; true where the browser cannot say. */
const activated = (): boolean => (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;

export function PluginFrame({ pageKey, post, plugin, entry, slot, title, context, actions }: PluginFrameProps): VNode {
  /** Each Reload builds a new element, which gets its own `init`. */
  const [element, setElement] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  // What a message handler reads, as of the last draw.
  const now = useRef({ post, actions, context });

  now.current = { post, actions, context };

  useLayoutEffect(() => {
    const node = frame.current!;
    let loads = 0;
    const ended = new AbortController();
    const send = (message: unknown): void => port.current?.postMessage(message);
    const handle = async (message: FromFrame): Promise<void> => {
      if (message.type === 'call') {
        const answer = await call(now.current.post, PLUGIN_CALL, { plugin, route: message.route, input: message.input });

        send('value' in answer ? { type: 'result', id: message.id, value: answer.value.value } : { type: 'result', id: message.id, error: String(answer.failed.body['error'] ?? 'The call failed.') });
      } else if (message.type === 'open' && activated()) {
        const { target } = message;

        if ('workItem' in target) now.current.actions.openWorkItem(target.workItem);
        else if ('url' in target) window.open(target.url, '_blank', 'noopener,noreferrer');
        else now.current.actions.openSettings();
      } else if (message.type === 'copy') {
        now.current.actions.copy(message.text);
      }
    };
    let theme = '';
    const sendTheme = (): void => {
      const next = frameTheme();

      if (JSON.stringify(next) !== theme) {
        theme = JSON.stringify(next);
        send({ type: 'theme', theme: next });
      }
    };

    node.addEventListener(
      'load',
      () => {
        loads += 1;
        port.current?.close();
        port.current = null;

        // Only the element's first page gets a port; a page it navigated to gets none.
        if (loads > 1) {
          setNavigated(true);
          return;
        }

        const channel = new MessageChannel();
        const first = frameTheme();

        theme = JSON.stringify(first);
        port.current = channel.port1;
        channel.port1.onmessage = (event) => {
          const message = fromFrame(event.data);

          if (message !== null) void handle(message);
        };
        node.contentWindow?.postMessage({ type: 'init', protocol: FRAME_PROTOCOL, slot, theme: first, context: now.current.context }, '*', [channel.port2]);
      },
      { signal: ended.signal },
    );
    lightScheme().addEventListener('change', sendTheme, { signal: ended.signal });
    onThemeChange(sendTheme, ended.signal);
    // Appearance's accent, font and density change html's style.
    const restyled = new MutationObserver(sendTheme);

    restyled.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-scheme'] });

    return () => {
      ended.abort();
      restyled.disconnect();
      port.current?.close();
      port.current = null;
    };
  }, [element, pageKey.value, plugin, entry]);

  const contextText = JSON.stringify(context);

  useEffect(() => port.current?.postMessage({ type: 'context', context }), [contextText]);

  if (navigated) {
    return (
      <div class="empty-pane plugin-navigated">
        <p class="empty">The plugin page navigated away.</p>
        <button type="button" class="dialog-button primary" data-action="plugin-reload" onClick={() => (setNavigated(false), setElement(element + 1))}>
          Reload
        </button>
      </div>
    );
  }

  return <iframe key={element} ref={frame} class="plugin-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" allow="" src={frameUrl(pageKey, plugin, entry)} title={title}></iframe>;
}
