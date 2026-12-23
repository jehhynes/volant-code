import { WEB_FIELDS } from '@volant/domain/settings/sections';
import { type Field, type Section, declaredAt, getAt, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';
import { pluginOff } from './plugins.js';

/** What dictates for the mics: the dictation plugins that are on, or none. */
function dictationField(state: EditorState): Field {
  const field = declaredAt(WEB_FIELDS, 'web', 'dictation');
  const on = (state.config.plugins ?? []).filter((one) => one.dictation === true && !pluginOff(state, one.id));

  return { ...field, kind: 'select', options: withCurrent([{ value: 'off', label: 'Off' }, ...on.map((one) => ({ value: one.id, label: one.name }))], getAt(state.value ?? undefined, 'web.dictation') ?? field.placeholder) };
}

/** The Display page: how conversations show, and dictation. */
function displayFields(state: EditorState): Section[] {
  return [
    { heading: 'Conversations', fields: [declaredAt(WEB_FIELDS, 'web', 'messageTimes'), declaredAt(WEB_FIELDS, 'web', 'focusMode')] },
    { heading: 'Dictation', fields: [dictationField(state), declaredAt(WEB_FIELDS, 'web', 'holdToTalk'), declaredAt(WEB_FIELDS, 'web', 'holdToTalkKey')] },
  ];
}

// It owns the retired `alerts` section, whose warning shows here.
export const DISPLAY = fixedPage('App', 'display', 'Display', 'How the pages show conversations and take dictation.', displayFields, ['alerts']);
