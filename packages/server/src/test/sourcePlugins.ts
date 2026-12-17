import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { githubCodeHost, githubPlugin } from '@volant/github';
import type { CodeHost } from '@volant/domain/contract/codeHost';
import type { SourceSettings } from '@volant/domain/settings/settings';
import { zohoPlugin } from '@volant/plugin-zoho';
import type { SourcePlugin } from '@volant/domain/contract/source';
import { pluginSet } from '../sources/plugins.js';
import type { LoadedPlugin } from '../sources/plugins.js';
import { keyLabelsOf } from '../read-model/rows.js';

// Zoho Desk's kind comes from its included plugin, which the server loads from its folder; here it stands in as a second kind.
export const BUILT_IN_PLUGINS = [githubPlugin, zohoPlugin];
export const TEST_PLUGINS = pluginSet([], BUILT_IN_PLUGINS);
export const BUILT_IN_CODE_HOSTS = (sources: () => Record<string, SourceSettings>): readonly CodeHost[] => [githubCodeHost(sources)];
/** The built-in kinds' key labels, as the composition root gives them. */
export const BUILT_IN_KEY_LABELS = keyLabelsOf(BUILT_IN_PLUGINS);

/** A plugin as its folder loaded: with the source kinds its module adds, or why it failed. */
export const loadedPlugin = (id: string, made: SourcePlugin[] | string): LoadedPlugin => ({
  id,
  folder: `/plugins/${id}`,
  manifest: null,
  module: typeof made === 'string' ? null : { sources: made },
  settings: null,
  error: typeof made === 'string' ? made : null,
});

/** Writes a plugin folder at `folder`, named by its last part, whose server module adds the source kind the module `text` exports by default. */
export function writeSourcePlugin(folder: string, text: string): void {
  const id = basename(folder);

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'volant-plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', server: 'server.mjs' }));
  writeFileSync(join(folder, 'source.mjs'), text);
  writeFileSync(join(folder, 'server.mjs'), "import source from './source.mjs';\nexport default { sources: Object.keys(source).length === 0 ? [] : [source] };\n");
}
