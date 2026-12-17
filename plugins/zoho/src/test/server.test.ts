import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseZohoConfig } from '../config.js';
import type { ZohoConfig } from '../config.js';
import zoho, { zohoPlugin } from '../server.js';
import { ZohoSource } from '../source.js';

describe('the Zoho Desk plugin', () => {
  it('is the included plugin zoho, off by default, whose server module adds the zoho source kind', () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'volant-plugin.json'), 'utf8')) as Record<string, unknown>;

    expect(manifest).toMatchObject({ id: 'zoho', server: 'server.mjs', defaultOn: false });
    expect(zoho.sources).toEqual([zohoPlugin]);
    expect(zohoPlugin.kind).toBe('zoho');

    const { value } = parseZohoConfig({ orgId: '700000001', agentId: '8000000000000000001', tokenCommand: 'print-token', scopeField: 'cf_queue', scopeValue: 'Support' }) as { value: ZohoConfig };

    expect(zohoPlugin.create('zoho', value, { bash: 'bash', findLinks: () => [] })).toBeInstanceOf(ZohoSource);
  });
});
