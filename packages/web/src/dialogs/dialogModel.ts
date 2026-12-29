import { t } from '../language/pageTexts.js';
import type { PageAction, PageForm, RowControl } from '@volant/shared/routes/workItemActionRoutes';
import { snoozeChoices } from '@volant/shared/list/snooze';
import { pageLocale } from '../language/pageTexts.js';
import type { SnoozeChoice } from '@volant/shared/list/snooze';

/**
 * A dialog: a control's form, with what is entered in each field (a text, the chosen value, a wake field's choice: a day's index or `date`
 * for the picked `day`, an icon's or a color's name or a tile's letter or '' for none, or `true` or `false` for a check box) and the days a
 * wake field offers.
 */
export type FormDialog = {
  readonly row: string;
  readonly action: PageAction;
  readonly form: PageForm;
  readonly values: readonly string[];
  readonly day: string;
  readonly days: readonly Readonly<SnoozeChoice>[];
};

/** A field's value as its form gives it (`FormDialog`). */
function givenValue(field: PageForm['fields'][number]): string {
  switch (field.kind) {
    case 'text':
    case 'line':
      return field.text ?? '';
    case 'choice':
      return field.value;
    case 'wake':
      return '0';
    case 'icon':
    case 'letter':
    case 'color':
      return field.value ?? '';
    case 'check':
      return String(field.value);
  }
}

/** Whether a field holds other than its form gave, a text by its trimmed words. */
function changed(field: PageForm['fields'][number], value: string): boolean {
  return field.kind === 'text' || field.kind === 'line' ? value.trim() !== givenValue(field).trim() : value !== givenValue(field);
}

/** Whether the form sets a work item's look (an icon, a letter, a color or a check box), which goes ahead once any field changed. */
function setsLook(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'icon' || field.kind === 'letter' || field.kind === 'color' || field.kind === 'check');
}

/**
 * Whether the form needs an icon or a letter before it goes ahead: Pin…'s, or Customize's while its pin check box is checked, as a pinned work
 * item needs a tile.
 */
export function tileRequired(dialog: FormDialog): boolean {
  return dialog.form.fields.some((field, index) => (field.kind === 'icon' && field.required) || (field.kind === 'check' && dialog.values[index] === 'true'));
}

/** Whether the form has an icon or a letter chosen. */
const tiled = (dialog: FormDialog): boolean => dialog.form.fields.some((field, index) => (field.kind === 'icon' || field.kind === 'letter') && dialog.values[index] !== '');

/** The dialog for `action`'s form on the row `row` at `now`: each field as the form gives it, and each wake time on its first day. */
export function formDialog(row: string, action: PageAction, form: PageForm, now: number): FormDialog {
  const values = form.fields.map(givenValue);

  return { row, action, form, values, day: '', days: form.fields.some((field) => field.kind === 'wake') ? snoozeChoices(new Date(now), t, pageLocale()) : [] };
}

/** Whether the form has a main text box, which its question names and Ctrl+Enter sends: one of several lines or of one line. */
export function hasMainText(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'text' || field.kind === 'line');
}

/** Whether the form's main text box takes one line, which Enter sends. */
export function hasLine(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'line');
}

/** The first day a snooze date can wake on: the day of the earliest timed choice, as `yyyy-mm-dd`; null with none. */
export function firstSnoozeDay(choices: readonly SnoozeChoice[]): string | null {
  const times = choices.flatMap((choice) => (choice.until === null ? [] : [choice.until]));

  if (times.length === 0) {
    return null;
  }

  const day = new Date(Math.min(...times));

  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** A snooze date's wake time: that day at the time of day the timed choices wake at, which is when a day starts. */
export function snoozeDateUntil(date: string, choices: readonly SnoozeChoice[]): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timed = choices.find((choice) => choice.until !== null);

  if (match === null || timed === undefined) {
    return null;
  }

  const wake = new Date(timed.until!);

  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), wake.getHours(), wake.getMinutes()).getTime();
}

/**
 * Whether a form can go ahead: one without fields at once, one that sets a look once a field changed and it has a tile where it needs one
 * (`tileRequired`), else once a field is given: a text not blank, a changed choice, or a wake time.
 */
export function formReady(dialog: FormDialog): boolean {
  const { fields } = dialog.form;

  if (setsLook(dialog.form)) {
    return fields.some((field, index) => changed(field, dialog.values[index]!)) && (!tileRequired(dialog) || tiled(dialog));
  }

  // Start with guidance… in another environment goes ahead blank, as Start there.
  if (dialog.action.id.startsWith('start-in:')) {
    return true;
  }

  return fields.length === 0 || fields.some((field, index) => (field.kind === 'text' || field.kind === 'line' ? dialog.values[index]!.trim() !== '' : field.kind === 'choice' ? dialog.values[index] !== field.value : true));
}

/**
 * What a form sends, each field by its key: a trimmed text, a changed choice, a wake time, an icon, a letter or a
 * color or null for none, and a check box, only those changed in a form that sets a look; null when a picked date is missing or before the
 * first day it can wake on.
 */
export function formSent(dialog: FormDialog): RowControl | null {
  const sent: RowControl = {};
  const look = setsLook(dialog.form);

  for (const [index, field] of dialog.form.fields.entries()) {
    const value = dialog.values[index]!;

    // A form that sets a look sends only the fields changed, so an unchanged ticket title in the name's box is not taken for a name.
    if (look && !changed(field, value)) {
      continue;
    }

    if (field.kind === 'wake') {
      const until = value === 'date' ? snoozeDateUntil(dialog.day, dialog.days) : (dialog.days[Number(value)]?.until ?? null);
      const first = firstSnoozeDay(dialog.days);

      if (value === 'date' && (until === null || first === null || dialog.day < first)) {
        return null;
      }

      sent[field.key] = until;
    } else if (field.kind === 'choice') {
      if (value !== field.value) {
        sent[field.key] = value;
      }
    } else if (field.kind === 'icon' || field.kind === 'letter' || field.kind === 'color') {
      sent[field.key] = value === '' ? null : value;
    } else if (field.kind === 'check') {
      sent[field.key] = value === 'true';
    } else {
      sent[field.key] = value.trim();
    }
  }

  return sent;
}

/**
 * What a form's clear button sends (`PageForm.clear`): the text box empty and no icon, letter or color, but a pinned work item's icon and letter
 * as they are, which its pin needs; a check box stays as it is.
 */
export function formCleared(form: PageForm): RowControl {
  const sent: RowControl = {};
  const pinned = form.fields.some((field) => field.kind === 'check' && field.value);

  for (const field of form.fields) {
    if (field.kind === 'text' || field.kind === 'line') {
      sent[field.key] = '';
    } else if (field.kind === 'color' || (!pinned && (field.kind === 'icon' || field.kind === 'letter'))) {
      sent[field.key] = null;
    }
  }

  return sent;
}
