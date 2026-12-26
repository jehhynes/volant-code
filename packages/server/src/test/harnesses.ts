import { parseSettings } from '@volant/domain/settings/settings';
import { claude } from '@volant/claude';
import { codex } from '@volant/codex';
import type { Contributions } from '../contributions.js';

/** The built-in harnesses, as apps/server registers them. */
export const BUILT_IN_HARNESSES: Contributions['harnesses'] = [
  ['claude', claude()],
  ['codex', codex()],
];

const defaults = parseSettings('{}', BUILT_IN_HARNESSES);
if ('errors' in defaults) throw new Error(JSON.stringify(defaults.errors));
/**
 * The settings `{}` gives, with the model each harness's settings name, as the server fills them in from its list, so every start launches one. Claude's mode is
 * terminal, which most session tests drive.
 */
export const DEFAULT_SETTINGS = { ...defaults.settings, harnesses: { ...defaults.settings.harnesses, claude: { ...defaults.settings.harnesses['claude'], model: 'claude-opus-5-5', mode: 'terminal' }, codex: { ...defaults.settings.harnesses['codex'], model: 'gpt-5.5' } } };
