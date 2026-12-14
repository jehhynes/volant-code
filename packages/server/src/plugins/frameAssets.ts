// The files every plugin frame may load beside its own, under `_volant/`: `ui.js`, the frame's side of the message protocol, and
// `base.css`, the page's look from the theme variables the page sends. Served from memory, under the plugin CSP as the plugin's own files.

/**
 * `window.volant`: `ready(handler)` with the context once the page's `init` came, `call(route, input)`, `open(target)`, `copy(text)` and
 * `on('context' | 'theme', handler)`. It takes the first `init` from the parent window with a port, and talks over that port only.
 */
export const UI_JS = `"use strict";
(() => {
  let port = null;
  let context = null;
  let next = 1;
  const pending = new Map();
  const listeners = { ready: [], context: [], theme: [] };
  const theme = (value) => {
    const root = document.documentElement;
    root.style.colorScheme = value.scheme;
    root.dataset.scheme = value.scheme;
    for (const [name, text] of Object.entries(value.vars)) if (name.startsWith('--vc-')) root.style.setProperty(name, text);
  };
  const fire = (name, value) => listeners[name].forEach((handler) => handler(value));
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (port !== null || event.source !== window.parent || data === null || typeof data !== 'object' || data.type !== 'init' || !(event.ports[0] instanceof MessagePort)) return;
    port = event.ports[0];
    context = data.context;
    theme(data.theme);
    port.onmessage = ({ data: message }) => {
      if (message === null || typeof message !== 'object') return;
      if (message.type === 'result' && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (typeof message.error === 'string') reject(new Error(message.error));
        else resolve(message.value);
      } else if (message.type === 'theme') {
        theme(message.theme);
        fire('theme', message.theme);
      } else if (message.type === 'context') {
        context = message.context;
        fire('context', context);
      }
    };
    port.postMessage({ type: 'ready' });
    fire('ready', context);
  });
  const send = (message) => {
    if (port === null) throw new Error('The page has not connected this frame yet; call volant.ready first.');
    port.postMessage(message);
  };
  window.volant = Object.freeze({
    ready(handler) {
      if (context !== null) handler(context);
      else listeners.ready.push(handler);
    },
    call(route, input) {
      return new Promise((resolve, reject) => {
        const id = next++;
        pending.set(id, { resolve, reject });
        try {
          send({ type: 'call', id, route, input });
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    },
    open(target) { send({ type: 'open', target }); },
    copy(text) { send({ type: 'copy', text: String(text) }); },
    on(name, handler) { if (name === 'context' || name === 'theme') listeners[name].push(handler); },
  });
})();
`;

/** The page's body text, headings, quiet buttons, a primary one, fields and links, from the theme's variables. */
export const BASE_CSS = `:root { color-scheme: light dark; }
html, body { margin: 0; background: var(--vc-content); color: var(--vc-foreground); font-family: var(--vc-font); font-size: var(--vc-text-body); line-height: 1.45; }
body { padding: calc(var(--vc-space) * 4); }
h1, h2, h3 { font-size: var(--vc-text-heading); font-weight: 600; margin: calc(var(--vc-space) * 4) 0 calc(var(--vc-space) * 2); }
h1:first-child, h2:first-child, h3:first-child { margin-top: 0; }
p { margin: 0 0 calc(var(--vc-space) * 2); }
a { color: var(--vc-link); }
.secondary { color: var(--vc-muted); }
code, pre { font-family: var(--vc-code-font); }
button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--vc-button-border); border-radius: var(--vc-radius-control); min-height: var(--vc-control-height); padding: 0 calc(var(--vc-space) * 3); cursor: pointer; }
button:hover:not(:disabled) { background: var(--vc-hover); }
button.primary:hover:not(:disabled) { background: var(--vc-button-hover); }
button:disabled { opacity: 0.5; cursor: default; }
button.primary { background: var(--vc-accent); color: var(--vc-on-accent); border-color: transparent; }
input, select, textarea { font: inherit; color: inherit; background: var(--vc-input); border: 1px solid var(--vc-input-border); border-radius: var(--vc-radius-control); min-height: var(--vc-control-height); padding: 0 var(--vc-field-padding-x); box-sizing: border-box; }
:focus-visible { outline: 1px solid var(--vc-focus); outline-offset: 1px; }
.error { color: var(--vc-error); }
`;
