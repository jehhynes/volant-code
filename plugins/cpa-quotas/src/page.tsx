// CPA quotas page module: the strip widget, from whichever reached environment collects CPA quotas, and Server's Subscriptions page, from the
// same environment.
import type { PluginHost, PluginPage } from '../../../packages/web/src/plugins/pluginPages.js';
import css from './quotas.css';
import { quotaMeter } from './quotaMeter.js';
import type { Kept } from './quotaMeter.js';
import { snapshotOf } from './types.js';

export default function start(host: PluginHost): PluginPage {
  host.style(css);

  const meter = quotaMeter(host.slice<ReadonlyMap<string, Kept>>('environments', new Map()), {
    choices: host.choices,
    connected: host.connected,
    state: host.state,
    refresh: (address) => host.call('refresh', {}, address),
  });

  host.hello((environment, hello) => meter.hello(environment.address, hello));
  host.on((environment, data) => {
    if (typeof data === 'object' && data !== null && (data as { viewerOnly?: unknown }).viewerOnly === true) {
      meter.clear(environment.address);
      return;
    }

    const snapshot = snapshotOf(data);

    if (snapshot !== null) meter.reading(environment.address, snapshot);
  });

  return { gauge: { Strip: meter.Strip }, server: { label: 'Subscriptions', Page: meter.Page } };
}
