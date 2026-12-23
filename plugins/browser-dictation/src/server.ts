// The server module: writes the page module's lines (dictationLog.ts) to the server log.
import type { PluginModule } from '@volant/core';
import { LINE_CHARS } from './dictationLog.js';
import type { Line } from './dictationLog.js';

const plugin: PluginModule = {
  create: (_settings, { log }) => ({
    routes: {
      log: async (input) => {
        const { text, warn } = (input ?? {}) as Partial<Line>;

        if (typeof text !== 'string' || text.length > LINE_CHARS || !/^[ -~…]+$/.test(text)) throw new Error('Expected {text, warn}.');
        log[warn === true ? 'warn' : 'info'](text);
        return null;
      },
    },
  }),
};

export default plugin;
