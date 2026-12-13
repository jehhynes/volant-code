import { SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

export const SESSIONS_PAGE = 'sessions';

/**
 * The Sessions page: this environment's name and icon, its ID and tailnet address, how many sessions run at once, whether work starts by itself
 * in a project that sets none, and where artifacts go.
 */
function sessionsFields(): Section[] {
  return [
    { heading: '', block: 'environment', fields: [] },
    {
      heading: '',
      fields: [declaredAt(SESSIONS_FIELDS, 'sessions', 'concurrency'), declaredAt(SESSIONS_FIELDS, 'sessions', 'autoStart'), declaredAt(SESSIONS_FIELDS, 'sessions', 'artifactsFolder')],
    },
  ];
}

export const SESSIONS = fixedPage('All projects', SESSIONS_PAGE, 'Sessions', 'How playbook and ad-hoc sessions run.', sessionsFields, ['sessions']);
