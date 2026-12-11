import { ALERTS_FIELDS, WEB_FIELDS } from '@volant/domain/settings/sections';
import { type Field, type Section, declaredAt, getAt } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** Said under Embedded browser tabs while it is on and this page is outside the extension's host, where its links open as with it off. */
export const OUTSIDE_HOST_HELP = 'It applies only when Volant Code is opened through the extension.';

/** Embedded browser tabs, saying where it applies while it is on and this page is outside the extension's host (`window.parent === window`). */
function embeddedTabs(state: EditorState): Field {
  const field = declaredAt(WEB_FIELDS, 'web', 'iframeBrowser');

  return getAt(state.value, 'web.iframeBrowser') === true && window.parent === window ? { ...field, help: `${field.help} ${OUTSIDE_HOST_HELP}` } : field;
}

/** The Alerts and display page: notifications, conversations, and embedded browser tabs. */
function displayFields(state: EditorState): Section[] {
  return [
    { heading: 'Notifications', fields: [declaredAt(ALERTS_FIELDS, 'alerts', 'surface'), declaredAt(ALERTS_FIELDS, 'alerts', 'needsYouSound')] },
    { heading: 'Conversations', fields: [declaredAt(WEB_FIELDS, 'web', 'messageTimes'), declaredAt(WEB_FIELDS, 'web', 'foldReplyDetails'), declaredAt(WEB_FIELDS, 'web', 'holdToTalk')] },
    { heading: 'Embedded browser', block: 'browser', fields: [embeddedTabs(state)] },
  ];
}

export const DISPLAY = fixedPage('App', 'display', 'Alerts and display', 'How the pages tell you that work needs you, how they show conversations, and their embedded browser tabs.', displayFields, ['alerts']);
