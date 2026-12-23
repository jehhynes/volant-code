// The server module: the page module's dictations on Google's live transcription (gemini.ts).
import type { PluginModule } from '@volant/core';
import { dictationServer } from '@volant/dictation/runs';
import { gemini, TERMS_MAX } from './gemini.js';

const plugin: PluginModule<{ terms?: string[] }> = {
  parse: (options) => {
    const given = Array.isArray(options['terms']) ? options['terms'] : [];
    const terms = [...new Set(given.map((one) => String(one).trim()).filter(Boolean))];

    return terms.length <= TERMS_MAX ? { value: { terms }, issues: [] } : { value: null, issues: [{ path: 'terms', text: `must hold at most ${TERMS_MAX.toLocaleString('en-US')} names and terms.` }] };
  },
  create: ({ terms = [] }, { log, secret }) => dictationServer(gemini({ key: () => secret('key'), terms, connect: (address) => new WebSocket(address) }), log),
};

export default plugin;
