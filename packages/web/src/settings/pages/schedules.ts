import { SCHEDULE_FIELDS } from '@volant/domain/settings/sections';
import { t } from '../../language/pageTexts.js';
import { type Field, type Section, declaredAt, getAt, setAt, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { repoOptions } from './repos.js';
import { type SettingsPage, add, entryPages, group, item, named, newPage, settingsPage } from '../settingsPage.js';

/** A schedule's fields; the day and time show only for the period that uses them. */
function scheduleFields(state: EditorState, name: string): Section[] {
  const path = `schedules.${name}`;
  const value = state.value ?? undefined;
  const period = getAt(value, `${path}.every`);
  const every = typeof period === 'string' ? period : '';
  const tasks = state.playbookNames.filter((entry) => state.playbookValue(entry)?.kind === 'task').map((entry) => ({ value: entry, label: entry }));
  const fields: Field[] = [
    { ...declaredAt(SCHEDULE_FIELDS, path, 'playbook'), kind: 'select', required: true, options: withCurrent([{ value: '', label: t('settings.none.label') }, ...tasks], getAt(value, `${path}.playbook`)) },
    { ...declaredAt(SCHEDULE_FIELDS, path, 'repo'), kind: 'select', required: true, options: repoOptions(state, getAt(value, `${path}.repo`)) },
    { ...declaredAt(SCHEDULE_FIELDS, path, 'every'), required: true },
  ];

  if (every === 'week') {
    const day = declaredAt(SCHEDULE_FIELDS, path, 'day', 'select');

    fields.push({ ...day, required: true, options: withCurrent(day.options ?? [], getAt(value, `${path}.day`)) });
  } else if (every === 'month') {
    fields.push({ ...declaredAt(SCHEDULE_FIELDS, path, 'day', 'integer'), required: true });
  }

  if (every !== '') {
    fields.push({ ...declaredAt(SCHEDULE_FIELDS, path, 'at'), required: true });
  }

  return [{ heading: t('settings.schedules.schedule.label'), fields }];
}

export const SCHEDULES: SettingsPage = {
  category: 'project',
  key: 'schedules',
  holds: (page) => page === 'new-schedule' || named(page, 'schedule:') !== null,
  entry: (state) => group(state, 'schedules', t('settings.schedules.page.label'), [...state.scheduleNames.map((name) => item(state, `schedule:${name}`, name)), add(state, t('settings.schedules.new.label'), 'new-schedule')], undefined, 'schedules'),
  ...entryPages('schedules', (state) => state.scheduleNames, scheduleFields),
  view: (state, page) => {
    const name = named(page, 'schedule:');

    if (name !== null) {
      return state.scheduleNames.includes(name)
        ? settingsPage(state, name, scheduleFields(state, name), [{ command: 'remove-schedule', label: t('settings.schedules.remove.label'), argument: name, danger: true }], [])
        : { title: name, lede: null, buttons: [], notes: [], errors: [], message: t('settings.schedules.gone.note'), sections: [] };
    }

    const typed = state.newSchedule.name;

    return { ...newPage(t('settings.schedules.new.label')), newName: { label: t('settings.newEntry.name.label'), help: t('settings.schedules.new.help'), placeholder: t('settings.schedules.new.placeholder'), name: typed, error: state.waits('new-schedule', true) ? null : state.entryNameError('schedules', typed.trim()) } };
  },
  create: (state, value) => {
    if (state.entryNameError('schedules', state.newSchedule.name.trim()) !== null) {
      state.show('new-schedule');
      return null;
    }

    const name = state.newSchedule.name.trim();

    state.newSchedule = { name: '' };
    state.hold('new-schedule');
    return { value: setAt(value, `schedules.${name}`, state.inProject({ every: 'day' })), page: `schedule:${name}` };
  },
  name: (state, _part, text) => {
    state.newSchedule = { ...state.newSchedule, name: text };
  },
};
