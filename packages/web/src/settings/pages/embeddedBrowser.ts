import { WEB_FIELDS } from '@volant/domain/settings/sections';
import { type Field, type Section, declaredAt, getAt } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** Said with Embedded browser tabs' help while it is on and this page is outside the extension's host, where its links open as with it off. */
export const OUTSIDE_HOST_HELP = 'It applies only when Volant Code is opened through the extension.';

/** Embedded browser tabs, saying where it applies while it is on and this page is outside the extension's host (`window.parent === window`). */
function embeddedTabs(state: EditorState): Field {
  const field = declaredAt(WEB_FIELDS, 'web', 'iframeBrowser');

  return getAt(state.value, 'web.iframeBrowser') === true && window.parent === window ? { ...field, help: `${field.help} ${OUTSIDE_HOST_HELP}` } : field;
}

/** The Embedded browser page: Embedded browser tabs, then while it is on the extension's download and the app shortcut, which its block draws. */
function browserFields(state: EditorState): Section[] {
  return [{ heading: '', block: 'browser', fields: [embeddedTabs(state)] }];
}

export const EMBEDDED_BROWSER = fixedPage('App', 'browser', 'Embedded browser', 'Links opened in tabs beside conversations, through the browser extension, and its app shortcut.', browserFields);
