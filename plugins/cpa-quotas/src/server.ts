// CPA quotas server module: collector mode when a local CPA management key exists; viewer-only no-op otherwise.
import type { PluginModule, SourceOptionsParse } from '@volant/core';
import { CpaClient, QuotaPoller, readManagementKey } from './cpa.js';
import type { CpaSettings } from './cpa.js';
import type { PipsMode } from './types.js';

const DEFAULT_URL = 'http://127.0.0.1:8317';
const DEFAULT_KEY_FILE = '~/.volant/cpa-management-key';

function parseSettings(options: Record<string, unknown>): SourceOptionsParse<CpaSettings> {
  const issues: { path: string; text: string }[] = [];
  const cpaUrl = typeof options['cpaUrl'] === 'string' && options['cpaUrl'].trim().length > 0 ? options['cpaUrl'].trim() : DEFAULT_URL;

  try {
    const parsed = new URL(cpaUrl);

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') issues.push({ path: 'cpaUrl', text: 'must be an http or https URL.' });
  } catch {
    issues.push({ path: 'cpaUrl', text: 'must be a valid URL.' });
  }

  const keyFile = typeof options['keyFile'] === 'string' && options['keyFile'].trim().length > 0 ? options['keyFile'].trim() : DEFAULT_KEY_FILE;
  const pollSeconds = typeof options['pollSeconds'] === 'number' ? options['pollSeconds'] : 300;
  const pips: PipsMode = options['pips'] === 'issues' || options['pips'] === 'off' ? options['pips'] : 'always';
  const weights: Record<string, number> = {};

  if (typeof options['weights'] === 'object' && options['weights'] !== null && !Array.isArray(options['weights'])) {
    for (const [k, raw] of Object.entries(options['weights'] as Record<string, unknown>)) {
      const n = Number(raw);

      if (!Number.isFinite(n) || n <= 0) issues.push({ path: `weights.${k}`, text: 'must be a positive number.' });
      else weights[k] = n;
    }
  }

  if (issues.length > 0) return { value: null, issues };
  return { value: { cpaUrl, keyFile, pollSeconds, pips, weights }, issues: [] };
}

const cpaQuotas: PluginModule<CpaSettings> = {
  parse: parseSettings,
  create: (settings, ports) => {
    const key = readManagementKey(settings.keyFile);

    if (key === null) {
      ports.log.info(`No local CLI Proxy API management key found at ${settings.keyFile}; running in viewer-only mode.`);
      // Clear any snapshot an earlier collector instance sent to open pages on this environment.
      for (const pageKey of ports.pages.pages()) ports.pages.send(pageKey, { viewerOnly: true });
      ports.pages.opened((_pageKey, send) => send({ viewerOnly: true }));
      return {};
    }

    const client = new CpaClient(settings.cpaUrl, key);
    const poller = new QuotaPoller(client, settings, ports.pages);

    return {
      routes: {
        refresh: () => poller.refreshNow(),
      },
      stop: () => poller.stop(),
    };
  },
};

export default cpaQuotas;
