import { TRIAGE_FIELDS } from '@volant/domain/settings/sections';
import { t } from '../../language/pageTexts.js';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The Triage page: the classifier that chooses each new ticket's playbook. */
function triageFields(): Section[] {
  return [
    // The harness and effort are the model's companions, which its selector edits with it.
    { heading: '', fields: [declaredAt(TRIAGE_FIELDS, 'triage', 'model'), declaredAt(TRIAGE_FIELDS, 'triage', 'harness'), declaredAt(TRIAGE_FIELDS, 'triage', 'effort'), declaredAt(TRIAGE_FIELDS, 'triage', 'concurrency')] },
    { heading: t('settings.advanced.page.label'), advanced: true, fields: [declaredAt(TRIAGE_FIELDS, 'triage', 'timeoutSeconds')] },
  ];
}

export const TRIAGE = fixedPage('allProjects', 'triage', 'settings.triage.page.label', 'settings.triage.page.help', triageFields, ['triage']);
