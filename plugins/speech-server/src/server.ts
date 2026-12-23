// The server module: the page module's dictations on the speech server (speechServer.ts).
import type { PluginModule } from '@volant/core';
import { dictationServer } from '@volant/dictation/runs';
import { speechServer } from './speechServer.js';

const plugin: PluginModule<{ url?: string }> = {
  parse: (options) => {
    const url = typeof options['url'] === 'string' ? options['url'].trim() : '';

    return url === '' || (/^wss?:\/\//.test(url) && URL.canParse(url)) ? { value: { url }, issues: [] } : { value: null, issues: [{ path: 'url', text: 'must be a WebSocket address, such as ws://gpu-pc:6006.' }] };
  },
  create: ({ url = '' }, { log }) => dictationServer(speechServer({ url, connect: (address) => new WebSocket(address) }), log),
};

export default plugin;
