// The page module's side: the page's mics on the plugin's server module.
import type { DictationProvider } from '../../web/src/plugins/dictationProvider.js';
import type { PluginHost } from '../../web/src/plugins/pluginPages.js';
import { canCapture, capture } from './capture.js';
import { placeOf } from './places.js';
import { SpeechRun } from './speechRun.js';

/**
 * The plugin's dictation. `worklet` is the page module's own address, `import.meta.url`: the page's Content-Security-Policy allows no other
 * script, so the module is its own audio worklet and calls `registerCapture()` as it loads. `name` is the server module's `Recognizer.name`.
 */
export function streamedDictation(host: PluginHost, worklet: string, name: string): DictationProvider {
  return {
    available: canCapture,
    trails: true,
    start({ language }, events) {
      const run = new SpeechRun(
        {
          ...placeOf(host),
          name,
          language,
          capture: (taken) => capture(worklet, taken),
          now: () => performance.now(),
          newId: () => crypto.randomUUID(),
        },
        events,
      );

      run.start();
      return run;
    },
  };
}
