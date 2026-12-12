// A composition root that registers one harness Volant Code does not ship, Acme, and no built-in harness, link kind or source, for the test that
// drives every consumer of a harness through it. A test gives the server these contributions, its runtime built by the test, and names this file as
// the snapshot worker script, which, run as the worker, gives the worker the same declaration.
import { linkKindRegistry } from '@volant/domain/links/linkKinds';
import { BUILT_IN_ACTIONS, isSnapshotWorker, runSnapshotWorker, workActionRegistry } from '@volant/server';

/** The state detail of a session waiting on one of Acme's approvals. */
export const ACME_APPROVAL = 'acme-approval';

/** Acme as the server knows it before running it: its settings, its models and how it shows a session. */
export const ACME = {
  label: 'Acme',
  icon: 'M4 4h16v16H4z',
  color: { light: '#aa3300', dark: '#ff8844' },
  // Acme runs no program of its own: detection finds Node.js in its place, and its check answers a version and a sign-in.
  program: { name: 'Acme', command: 'acme', candidates: () => [process.execPath], install: { url: 'https://example.com/acme' }, detect: async () => ({ version: '1.0.0', signedIn: true }) },
  settings: {
    fields: [
      { key: 'path', label: 'Acme path', type: 'path', default: 'acme', advanced: true },
      { key: 'model', label: 'Model', type: 'text', default: '', hint: "Acme's default" },
      { key: 'permissionMode', label: 'Permission mode', type: 'select', default: 'careful', options: ['careful', 'free'] },
    ],
    permissionModes: ['careful', 'free'],
    launch: { permissionMode: 'permissionMode', model: 'model' },
  },
  ownsModel: (model) => model.startsWith('acme-'),
  view: (session) => ({
    displayId: session.shortId,
    messageResumes: false,
    waitsOn: session.state !== 'waiting' ? null : session.stateDetail === ACME_APPROVAL ? 'permission' : 'question',
    pending: [],
    held: true,
    noMessages: null,
    noConsole: 'Acme sessions have no console.',
    modes: { run: 'only', mode: 'structured' },
    limitContinues: null,
  }),
  // Acme asks its approvals through its own protocol and has no terminal.
  modes: { run: 'only', mode: 'structured' },
};

/** The contributions; the test replaces the harness's `create` with a runtime of its own. */
export const CONTRIBUTIONS = {
  harnesses: [['acme', { ...ACME, create: () => { throw new Error('The test builds the Acme runtime.'); } }]],
  linkKinds: linkKindRegistry([]),
  workActions: workActionRegistry(BUILT_IN_ACTIONS),
};

if (isSnapshotWorker()) {
  runSnapshotWorker(CONTRIBUTIONS);
}
