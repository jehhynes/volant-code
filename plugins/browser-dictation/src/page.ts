// The page module: the browser's own speech recognition, for the page's mics.
import type { PluginPage } from '../../../packages/web/src/plugins/pluginPages.js';
import { browserDictation } from './browserDictation.js';

export default function start(): PluginPage {
  const closing = new AbortController();

  return {
    dictation: browserDictation(window, closing.signal),
    stop: () => closing.abort(),
  };
}
