import { SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The page Settings opens on, and shows after a page's own entry is removed. */
export const SESSIONS_PAGE = 'sessions';

/** The Sessions page: this environment's name and icon, how many sessions run at once, whether queued work starts by itself, and where artifacts go. */
function sessionsFields(): Section[] {
  return [
    { heading: '', block: 'environment', fields: [] },
    {
      heading: '',
      fields: [declaredAt(SESSIONS_FIELDS, 'sessions', 'concurrency'), declaredAt(SESSIONS_FIELDS, 'sessions', 'autoStart'), declaredAt(SESSIONS_FIELDS, 'sessions', 'artifactsFolder')],
    },
  ];
}

export const SESSIONS = fixedPage('Work', SESSIONS_PAGE, 'Sessions', 'How playbook and ad-hoc sessions run. Each harness’s own settings are in Harnesses and models.', sessionsFields, ['sessions']);
