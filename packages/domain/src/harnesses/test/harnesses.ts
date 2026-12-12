import type { HarnessDeclarations, HarnessKind, HarnessProgram, HarnessSessionView } from '../../contract/harness.js';
import type { Session } from '../../model.js';
// Domain cannot depend on the harness packages, which depend on it, so domain's tests take the built-in harnesses' real declarations, launches
// and instructions from their source files, imported here only; the server's flow and store tests use the same set.
import { CLAUDE, claudeLaunch, claudeStopTarget, NEEDS_HOOKS } from '../../../../claude/src/harness.js';
import { CODEX, codexLaunch, codexStopTarget } from '../../../../codex/src/harness.js';
import { CLAUDE_INSTRUCTIONS } from '../../../../claude/src/sessions/instructions.js';
import { CODEX_INSTRUCTIONS } from '../../../../codex/src/sessions/instructions.js';

/** Claude and Codex as the server registers them, without their icons. */
export const HARNESSES: HarnessDeclarations = [
  ['claude', { ...CLAUDE, icon: '' }],
  ['codex', { ...CODEX, icon: '' }],
];

/**
 * What Claude and Codex choose for a new session, tell it, stop it by and refuse, as the server registers them; Claude reads Install hooks through
 * `installHooks`, as its harness reads its runner's port.
 */
export function builtInSessions(installHooks: () => boolean): Record<string, Pick<HarnessKind, 'prepare' | 'instructions' | 'stopTarget' | 'interactiveRefusal' | 'modes'>> {
  return {
    claude: { modes: CLAUDE.modes, prepare: claudeLaunch, instructions: CLAUDE_INSTRUCTIONS, stopTarget: claudeStopTarget, interactiveRefusal: () => (installHooks() ? null : NEEDS_HOOKS) },
    codex: { modes: CODEX.modes, prepare: (_settings, newUuid) => codexLaunch(newUuid), instructions: CODEX_INSTRUCTIONS, stopTarget: codexStopTarget, interactiveRefusal: () => null },
  };
}

/** A harness's settings by ID. */
export const harnessSettings = (id: string) => HARNESSES.find(([one]) => one === id)?.[1].settings;

/** A stub harness's program: one no lookup finds, whose detection answers a version and a sign-in. */
export function stubProgram(name: string, candidates: HarnessProgram['candidates'] = () => []): HarnessProgram {
  return { name, command: name.toLowerCase(), candidates, install: { url: 'https://example.com' }, detect: async () => ({ version: '1.0.0', signedIn: true }) };
}

/** A session of a stub harness: one the server holds and opens in its own terminal, which takes messages. */
const stubView = (session: Session): HarnessSessionView => ({
  displayId: session.shortId,
  messageResumes: false,
  waitsOn: session.state === 'waiting' ? 'question' : null,
  pending: [],
  held: true,
  noMessages: null,
  noConsole: null,
  modes: { run: 'only', mode: 'terminal' },
  limitContinues: null,
});

/**
 * Two harnesses no built-in code knows: Acme, with a program path, a mode, a flag and a model, and Beta, with one mode of Acme's under the same
 * key. Each names its keys in `sessions` from before harnesses had their own objects: Acme's a top-level key and a nested section, Beta's one key.
 */
export const STUB_HARNESSES: HarnessDeclarations = [
  [
    'acme',
    {
      label: 'Acme',
      icon: '',
      program: stubProgram('Acme'),
      ownsModel: (model) => model.startsWith('acme-'),
      view: stubView,
      modes: { run: 'only', mode: 'terminal' },
      settings: {
        fields: [
          { key: 'path', label: 'Acme path', type: 'path', default: 'acme', advanced: true },
          { key: 'mode', label: 'Mode', type: 'select', default: 'careful', options: ['careful', 'bold'] },
          { key: 'fast', label: 'Fast', type: 'boolean', default: false, advanced: true },
          { key: 'model', label: 'Model', type: 'text', default: '' },
        ],
        older: { path: 'acmePath', mode: 'acme.mode', fast: 'acme.fast', model: 'acme.model' },
        permissionModes: ['careful', 'bold'],
        launch: { permissionMode: 'mode', model: 'model' },
      },
    },
  ],
  [
    'beta',
    {
      label: 'Beta',
      icon: '',
      program: stubProgram('Beta'),
      ownsModel: (model) => model.startsWith('beta-'),
      view: stubView,
      modes: { run: 'only', mode: 'terminal' },
      settings: { fields: [{ key: 'mode', label: 'Mode', type: 'select', default: 'careful', options: ['careful'] }], older: { mode: 'betaMode' }, permissionModes: ['careful'], launch: { permissionMode: 'mode', model: 'model' } },
    },
  ],
];

export { heldRecord } from '../../../../claude/src/sessions/record.js';
export { threadRecord } from '../../../../codex/src/sessions/record.js';
