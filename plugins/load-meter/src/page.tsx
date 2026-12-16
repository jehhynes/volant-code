// The load meter's page module: its gauge, fed by each environment's `hello` and readings.
import type { PluginHost, PluginPage } from '../../../packages/web/src/plugins/pluginPages.js';
import css from './load.css';
import { loadMeter } from './loadMeter.js';
import type { Kept } from './loadMeter.js';
import { sampleOf } from './sample.js';

export default function start(host: PluginHost): PluginPage {
  host.style(css);

  const meter = loadMeter(host.slice<ReadonlyMap<string, Kept>>('environments', new Map()), { choices: host.choices, state: host.state, connected: host.connected, openServer: host.openServer });

  host.hello((environment, hello) => meter.hello(environment.address, hello));
  host.on((environment, data) => {
    const sample = sampleOf(data);

    if (sample !== null) meter.reading(environment.address, sample);
  });

  return { gauge: { Strip: meter.Meter, Line: meter.Line, note: meter.note } };
}
