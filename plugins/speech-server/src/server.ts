// The server module: the page module's routes to the speech server (speechServer.ts).
import type { PluginModule } from '@volant/core';
import type { Step } from './protocol.js';
import { speechRuns } from './speechServer.js';

const isStep = (input: unknown): input is Step => {
  const step = input as Partial<Step> | null;

  return typeof step === 'object' && step !== null && typeof step.run === 'string' && step.run.length <= 100 && Number.isSafeInteger(step.seq) && typeof step.audio === 'string' && typeof step.end === 'boolean';
};

const plugin: PluginModule<{ url?: string }> = {
  parse: (options) => {
    const url = typeof options['url'] === 'string' ? options['url'].trim() : '';

    return url === '' || (/^wss?:\/\//.test(url) && URL.canParse(url)) ? { value: { url }, issues: [] } : { value: null, issues: [{ path: 'url', text: 'must be a WebSocket address, such as ws://gpu-pc:6006.' }] };
  },
  create: ({ url = '' }, { log }) => {
    const runs = speechRuns({ url, connect: (address) => new WebSocket(address) });

    return {
      routes: {
        step: async (input) => {
          if (!isStep(input)) throw new Error('Expected {run, seq, audio, end}.');
          return runs.step(input);
        },
        cancel: async (input) => {
          const { run, why } = (input ?? {}) as { run?: unknown; why?: unknown };

          if (typeof run === 'string') runs.cancel(run);
          if (typeof why === 'string') log.warn(why.replace(/[^ -~›]/g, '-').slice(0, 500));
          return null;
        },
      },
      stop: runs.stop,
    };
  },
};

export default plugin;
