import { WEB_FIELDS } from '@volant/domain/settings/sections';
import { t } from '../../language/pageTexts.js';
import { type Field, type Section, declaredAt, getAt } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** Embedded browser tabs, saying where it applies while it is on and this page is outside the extension's host (`window.parent === window`). */
function embeddedTabs(state: EditorState): Field {
  const field = declaredAt(WEB_FIELDS, 'web', 'iframeBrowser');

  return getAt(state.value, 'web.iframeBrowser') === true && window.parent === window ? { ...field, help: `${field.help} ${t('settings.browser.outsideHost.note')}` } : field;
}

/** The Embedded browser page: Embedded browser tabs, then while it is on the extension's download and the app shortcut, which its block draws. */
function browserFields(state: EditorState): Section[] {
  return [{ heading: '', block: 'browser', fields: [embeddedTabs(state)] }];
}

export const EMBEDDED_BROWSER = fixedPage('app', 'browser', 'settings.browser.page.label', 'settings.browser.page.help', browserFields);
