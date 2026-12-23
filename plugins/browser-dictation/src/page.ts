// The page module: the browser's own speech recognition, for the page's mics, and its dictations' lines for the server log.
import type { PluginHost, PluginPage } from '../../../packages/web/src/plugins/pluginPages.js';
import { browserDictation } from './browserDictation.js';
import { endLine, lineQueue } from './dictationLog.js';

export default function start(host: PluginHost): PluginPage {
  const closing = new AbortController();
  const add = lineQueue((line) => host.call('log', line));
  const page = (): string => `browser=${JSON.stringify(navigator.userAgent.slice(0, 200))} online=${navigator.onLine} visible=${document.visibilityState !== 'hidden'} focused=${document.hasFocus()}`;

  return {
    dictation: browserDictation(window, closing.signal, {
      now: Date.now,
      ended: (end) => add({ text: endLine(end, page()), warn: end.notable }),
      noticed: (trace) => add({ text: `Dictation hears no words yet: ${page()} trace="${trace}"`, warn: true }),
    }),
    stop: () => closing.abort(),
  };
}
