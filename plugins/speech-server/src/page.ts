// The page module: the microphone's audio to the speech server through this plugin's server module, as the page's mics take it. It is its own
// audio worklet script (capture.ts), so it does nothing else as it loads.
import type { PluginHost, PluginPage } from '../../../packages/web/src/plugins/pluginPages.js';
import { canCapture, capture, registerCapture } from './capture.js';
import type { Answer } from './protocol.js';
import { SpeechRun } from './speechRun.js';

registerCapture();

export default function start(host: PluginHost): PluginPage {
  return {
    dictation: {
      available: canCapture,
      trails: true,
      start(_options, events) {
        const run = new SpeechRun(
          {
            step: (step) => host.call('step', step) as Promise<Answer>,
            cancel: (id) => void host.call('cancel', { run: id }).catch(() => undefined),
            capture: (taken) => capture(import.meta.url, taken),
            now: () => performance.now(),
            run: crypto.randomUUID(),
          },
          events,
        );

        run.start();
        return run;
      },
    },
  };
}
