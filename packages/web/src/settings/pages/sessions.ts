import { MODELS_DEFAULT_FIELDS, SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt, defaultHarness, harnessFields, harnessName } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** The page Settings opens on, and shows after a page's own entry is removed. */
export const SESSIONS_PAGE = 'sessions';

/** The Sessions page: how playbook and ad-hoc sessions run, by default and in each harness. */
function sessionsFields(state: EditorState): Section[] {
  const harnesses = state.config.harnesses.map((harness) => ({ value: harness, label: harnessName(state, harness) }));
  const fallback = defaultHarness(state);

  return [
    {
      heading: 'All harnesses',
      fields: [
        { ...declaredAt(MODELS_DEFAULT_FIELDS, 'models.default', 'harness'), ...(fallback === undefined ? {} : { placeholder: fallback }), options: harnesses },
        declaredAt(SESSIONS_FIELDS, 'sessions', 'concurrency'),
        declaredAt(SESSIONS_FIELDS, 'sessions', 'autoStart'),
        declaredAt(SESSIONS_FIELDS, 'sessions', 'artifactsFolder'),
      ],
    },
    ...state.config.harnesses.map((harness) => ({ heading: harnessName(state, harness), fields: harnessFields(state, 'card', harness) })),
  ];
}

export const SESSIONS = fixedPage('Work', SESSIONS_PAGE, 'Sessions', 'How playbook and ad-hoc sessions run. A playbook can set its own harness, model and permission mode.', sessionsFields, ['sessions', 'models', 'harnesses']);
