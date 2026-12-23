// What the page's three mics share: the composer's, a question card's (cardDictation.ts) and the hold-to-talk button (holdToTalk.tsx). They
// dictate with the provider of the plugin the operator chose (`web.dictation`), one at a time (`MicGroup`).
import type { DictationProvider } from '../plugins/dictationProvider.js';
import { MicGroup } from './dictation.js';

/** The provider of the plugin chosen now, null for none, and a way to hear it change. */
export interface ChosenProvider {
  provider(): DictationProvider | null;
  subscribe(listener: () => void): () => void;
}

/** The mics' provider, which `subscribe` hears change, and their group. */
export interface PageVoice extends ChosenProvider {
  readonly mics: MicGroup;
}

/** A voice with no provider, for a composer built alone. */
export const quietVoice = (): PageVoice => ({ provider: () => null, subscribe: () => () => {}, mics: new MicGroup() });

export function pageVoice(chosen: ChosenProvider, signal: AbortSignal): PageVoice {
  const mics = new MicGroup();
  const listeners = new Set<() => void>();
  let provider = chosen.provider();

  // Another provider, or none: the mic listening finishes, its words kept, and the last provider lets go of what it holds.
  const follow = (): void => {
    const last = provider;
    const next = chosen.provider();

    if (next === last) return;
    mics.claim(null);
    provider = next;
    last?.release?.();
    for (const listener of [...listeners]) listener();
  };

  signal.addEventListener('abort', chosen.subscribe(follow));

  return {
    provider: () => provider,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    mics,
  };
}
