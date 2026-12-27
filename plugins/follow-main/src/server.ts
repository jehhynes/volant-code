import type { PluginModule } from '@volant/core';
import { Follow } from './follow.js';

const followMain: PluginModule = {
  create: (_settings, ports) => {
    const follow = new Follow(ports);

    follow.start();
    return { stop: () => follow.stop() };
  },
};

export default followMain;
