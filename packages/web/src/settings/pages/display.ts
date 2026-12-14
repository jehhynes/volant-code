import { WEB_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The Display page: how conversations show. */
function displayFields(): Section[] {
  return [{ heading: 'Conversations', fields: [declaredAt(WEB_FIELDS, 'web', 'messageTimes'), declaredAt(WEB_FIELDS, 'web', 'foldReplyDetails'), declaredAt(WEB_FIELDS, 'web', 'holdToTalk'), declaredAt(WEB_FIELDS, 'web', 'holdToTalkKey')] }];
}

// It owns the retired `alerts` section, whose warning shows here.
export const DISPLAY = fixedPage('App', 'display', 'Display', 'How the pages show conversations.', displayFields, ['alerts']);
