import { expect, it } from 'vitest';
import type { PluginHost } from '../../../web/src/plugins/pluginPages.js';
import { streamedDictation } from '../provider.js';

it('has Send wait for its last words, and is offered only where the browser can capture the microphone', () => {
  const dictation = streamedDictation({} as PluginHost, 'page.mjs', 'Google');

  // jsdom has no AudioContext.
  expect([dictation.trails, dictation.available()]).toEqual([true, false]);
});
