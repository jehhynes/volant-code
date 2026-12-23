// The page module: the page's mics on this plugin's server module. It is its own audio worklet script, so it does nothing else as it loads.
import { registerCapture } from '@volant/dictation/capture';
import { streamedDictation } from '@volant/dictation/provider';
import type { PluginHost, PluginPage } from '../../../packages/web/src/plugins/pluginPages.js';
import { NAME } from './name.js';

registerCapture();

export default function start(host: PluginHost): PluginPage {
  return { dictation: streamedDictation(host, import.meta.url, NAME) };
}
