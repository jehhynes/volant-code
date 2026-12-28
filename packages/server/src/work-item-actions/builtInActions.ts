// The built-in work item actions, each an operator event the flow runs, in the row menu's order.
import { activeSession, groupOf, openReview, ownPrompt, retries, retryOffered } from '@volant/domain/list/group';
import { startAllowed } from '@volant/domain/harnesses/detection';
import { approvable } from '@volant/domain/transitions/approval';
import { shownTitle } from '@volant/domain/model';
import { MAX_NAME_CHARS } from '@volant/domain/transitions/operatorActions';
import { workIconShapes } from '../read-model/workIcons.js';
import type { WorkItemView } from '../read-model/snapshot.js';
import { deleteConfirm, isStoppableSession, waitsInTerminal } from '../read-model/rows.js';
import type { ControlIcon, RowOperatorEvent } from '../read-model/rows.js';
import { workAction } from './workActions.js';
import { isWorktree } from '../git/worktrees.js';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { ActionForm, ActionOffer, ActionRow, FormField, SentControl, WorkActionEntry } from './workActions.js';
import type { ModelPreference } from '@volant/shared/models';

/** The fields an action's input sets on its event. */
type Fields = Record<string, string | number | null | ModelPreference | ((workItemId: number) => string)>;

/** Why Approve waits while the agent works on a message the operator sent instead. */
export const APPROVE_WAITS = 'You can approve once the agent stops working.';

/** Whether the row shows Approve: its review is open and has a prompt. It runs only while the work item waits in review (`approvable`). */
const showsApprove = (item: WorkItemView): boolean => item.approval?.prompt != null && openReview(item, item.approval);

/** An offer before the row's main action is marked; its icon is one the font has. */
type Offered = Omit<ActionOffer, 'main' | 'icon'> & { icon: ControlIcon };

/**
 * The row's main action, which it shows as its button, on a Blocked on you, Ready for review or Unstarted row: Start, Approve for a review with a prompt, or Retry; a pool ticket's Start once triage chose a playbook, or Triage again after a failed
 * triage. None while the session waits in its terminal, which the operator answers there.
 */
function mainOf(row: ActionRow): string | null {
  if ('pool' in row) {
    return row.pool.triage?.error != null ? 'triage-again' : row.pool.triage?.playbook != null ? 'start' : null;
  }

  const { item } = row;
  const group = groupOf(item);

  if (group === 'progress' || group === 'done' || (isStoppableSession(activeSession(item)) && waitsInTerminal(activeSession(item)))) {
    return null;
  }

  return item.status === 'unstarted' ? 'start' : showsApprove(item) ? 'approve' : retries(item) ? 'retry' : null;
}

/**
 * The fields the page sent for the offer's form, each read by its key and set as its event's field: a trimmed text, a choice changed from the
 * first, and a wake time. Why not when the choice is not one offered, or when no field is given: every
 * text blank and every choice unchanged. An action without a form takes nothing.
 */
function formInput(sent: RowControl, offer: ActionOffer): { value: Fields } | { refused: string } {
  const fields = offer.form?.fields ?? [];
  const value: Fields = {};
  let given = fields.length === 0;

  for (const field of fields) {
    if (field.kind === 'wake') {
      value[field.sets] = sent[field.key] ?? null;
      given = true;
    } else if (field.kind === 'choice') {
      const choice = sent[field.key] ?? null;

      if (choice !== null && choice !== field.value) {
        if (!field.values.includes(choice)) {
          return { refused: `Choose one of the offered ${field.label.toLowerCase()}s.` };
        }

        value[field.sets] = choice;
        given = true;
      }
    } else if (field.kind === 'text' || field.kind === 'line') {
      const text = (sent[field.key] ?? '').trim();

      value[field.sets] = text;
      given ||= text !== '';
    }
  }

  if (!given) {
    const named = fields.find((field) => field.kind === 'text')?.sets;
    const choice = fields.find((field) => field.kind === 'choice');

    return { refused: named === undefined && choice?.kind === 'choice' ? `Choose another ${choice.label.toLowerCase()}.` : `Type the ${named === undefined || named === 'text' ? 'comment' : named} first.` };
  }

  return { value };
}

/**
 * What Start takes from a work item's start draft, which has no form: the box's text as guidance, or an edited prompt in its place, and the
 * playbook chosen over triage's; each left out when not sent.
 */
function draftInput(sent: SentControl): Fields {
  return {
    ...(sent.text?.trim() ? { guidance: sent.text } : {}),
    ...(sent.prompt == null ? {} : { prompt: sent.prompt }),
    ...(sent.promptFor === undefined ? {} : { promptFor: sent.promptFor }),
    ...(sent.choice == null ? {} : { playbook: sent.choice }),
  };
}

/** A form that asks `question` and goes ahead with `action`, with no subtitle, detail or fields unless given. */
const form = (asks: Pick<ActionForm, 'question' | 'action'> & Partial<ActionForm>): ActionForm => ({ subtitle: null, detail: null, danger: false, clear: null, fields: [], ...asks });

/** A form's main text box, sent as `text`, set as `sets` and holding `text` at first. */
const mainText = (sets: string, text: string | null = null): FormField => ({ kind: 'text', key: 'text', sets, text });

/**
 * An action that sends the flow `event` of the row it is offered on, with the fields its input sets; `offer` gives what the row shows. A start
 * (`starts`) also takes the harness, model and mode the page chose for its task session.
 */
function flowAction(id: string, offer: (row: ActionRow) => Offered | null, event: (row: ActionRow) => RowOperatorEvent, starts = false): WorkActionEntry {
  return workAction<Fields>(id, {
    offer: (row) => {
      const offered = offer(row);

      return offered === null ? null : { ...offered, main: mainOf(row) === id };
    },
    input: (sent, offer) => {
      if (starts && pickedWithoutMode(sent.model)) return { refused: CHOOSE_START_MODE };

      const read = offer.form == null && starts ? { value: draftInput(sent) } : formInput(sent, offer);

      return starts && 'value' in read ? { value: { ...read.value, ...(sent.model != null && Object.keys(sent.model).length > 0 ? { choice: sent.model } : {}), ...(sent.mode == null ? {} : { mode: sent.mode }) } } : read;
    },
    run: (fields, row, ports) => ports.send({ ...event(row), ...fields } as RowOperatorEvent),
  });
}

/** Why a start the page's picker chose is refused without a permission mode: the picker always shows one, so the start never falls back to the playbook's. */
export const CHOOSE_START_MODE = 'Choose a permission mode for the start.';

/** Whether the page's picker sent a choice that names no permission mode; a start with no choice, as the row's own Start, takes the playbook's. */
const pickedWithoutMode = (model: ModelPreference | null | undefined): boolean => model != null && Object.keys(model).length > 0 && model.permission === undefined;

/** The row's work item, or null on a pool ticket's row. */
const itemOf = (row: ActionRow) => ('item' in row ? row.item : null);

/** The ticket of the row. */
const ticketOf = (row: ActionRow) => ('item' in row ? row.item.ticket : row.pool.ticket);

/** A work item's event of `type`, which only a work item's row offers. */
const onItem =
  (type: 'approve' | 'stop' | 'retry' | 'mark-done' | 'reopen' | 'delete' | 'comment') =>
  (row: ActionRow): RowOperatorEvent =>
    ({ type, workItemId: itemOf(row)!.id }) as RowOperatorEvent;

/** Start on a work item, or a pool ticket's pick, which starts triage's playbook. */
const startEvent = (row: ActionRow): RowOperatorEvent => ('item' in row ? { type: 'start', workItemId: row.item.id } : { type: 'pick', ticketId: row.pool.ticket.id });

/**
 * Retry setup in another harness…'s form, for a setup that Retry runs again with no worktree linked while another harness may start: the harness, by its label,
 * starting at the latest session's; null when not offered.
 */
function retryInForm(item: WorkItemView): ActionForm | null {
  // The harnesses a manual start may use, which a Signed out or Checking one is.
  const labels = Object.entries(item.harnessLabels).flatMap(([id, label]) => (startAllowed(item.harnessStatuses[id] ?? 'checking', 'manual') ? [label] : []));

  if (!retryOffered(item) || item.sessions.at(-1)?.kind !== 'setup' || item.worktrees.some((worktree) => isWorktree(worktree.path)) || !labels.some((label) => label !== item.harnessLabels[item.latestHarness])) {
    return null;
  }

  return form({
    question: 'Retry worktree setup in another harness',
    detail: "Worktree setup starts now in the harness you choose. The task session that follows runs in the playbook's harness.",
    action: 'Retry',
    fields: [{ kind: 'choice', key: 'choice', sets: 'harness', label: 'Harness', value: labels.find((label) => label === item.harnessLabels[item.latestHarness]) ?? labels[0]!, values: labels }],
  });
}

const snoozeForm = (title: string): ActionForm => form({ question: 'Snooze', subtitle: title, action: 'Snooze', fields: [{ kind: 'wake', key: 'until', sets: 'until', label: 'Snooze until' }] });

/** Whether a pool ticket's row offers Start: once triage chose a playbook, unless triage failed. */
const picks = (row: ActionRow): boolean => mainOf(row) === 'start' && 'pool' in row;

/**
 * Customize…'s form: the work item's shown title in a one-line box, with the ticket's title under it while it has a name, its tile's icon or
 * letter, its color and its pin; Reset while it has a name, an icon, a letter or a color, but on a pinned work item only while it has a tile
 * and a name or color, as Reset keeps a pin's tile. With `pins`, Pin…'s form: the tile, which it needs, and the color, under the shown title.
 */
function customizeForm(item: WorkItemView, pins = false): ActionForm {
  const named = item.name != null;
  const tiled = item.icon != null || item.letter != null;
  const resets = item.pinnedAt != null ? tiled && (named || item.color != null) : named || tiled || item.color != null;
  const tile: FormField[] = [
    { kind: 'icon', key: 'icon', sets: 'icon', label: 'Tile', value: item.icon ?? null, shapes: item.icon == null ? null : workIconShapes(item.icon), required: pins },
    { kind: 'letter', key: 'letter', sets: 'letter', value: item.letter ?? null },
    { kind: 'color', key: 'color', sets: 'color', label: 'Color', value: item.color ?? null },
  ];

  return pins
    ? form({ question: 'Pin work item', subtitle: shownTitle(item, item.ticket), action: 'Pin', fields: tile })
    : form({
        question: 'Customize work item',
        action: 'Save',
        clear: resets ? 'Reset' : null,
        fields: [
          { kind: 'line', key: 'text', sets: 'name', label: 'Name', text: shownTitle(item, item.ticket), max: MAX_NAME_CHARS, ...(named ? { note: `Ticket title: ${item.ticket.title}` } : {}) },
          ...tile,
          { kind: 'check', key: 'pinned', sets: 'pinned', label: 'Pin to the side bar', value: item.pinnedAt != null },
        ],
      });
}

/** What Customize… sends: each field the page sent, a blank name, no icon, no letter or no color clearing it; a field left out stays as it is. */
type Customized = Omit<Extract<RowOperatorEvent, { type: 'customize' }>, 'type' | 'workItemId'>;

/** What Customize… and Pin… take from the page. */
const customized = (sent: RowControl): { value: Customized } => ({
  value: {
    ...(sent.text === undefined ? {} : { name: sent.text?.trim() || null }),
    ...(sent.icon === undefined ? {} : { icon: sent.icon || null }),
    ...(sent.letter === undefined ? {} : { letter: sent.letter || null }),
    ...(sent.color === undefined ? {} : { color: sent.color || null }),
    ...(sent.pinned == null ? {} : { pinned: sent.pinned }),
  },
});

/**
 * Unpin, or Pin on a work item's row: Pin… asks for the tile a pin needs and a color when the work item has neither icon nor letter, else Pin
 * pins it at once.
 */
const pinAction = (id: 'pin' | 'unpin'): WorkActionEntry =>
  workAction<Customized>(id, {
    offer: (row) => {
      const item = itemOf(row);

      if (item === null || (item.pinnedAt != null) !== (id === 'unpin')) return null;
      if (id === 'unpin') return { label: 'Unpin', icon: 'pinned', group: 'notes', main: false };

      return item.icon == null && item.letter == null ? { label: 'Pin…', icon: 'pin', group: 'notes', main: false, form: customizeForm(item, true) } : { label: 'Pin', icon: 'pin', group: 'notes', main: false };
    },
    // Pin… takes the tile and color alone; Pin takes them too, so a Pin… form sent after another device gave the work item a tile keeps them.
    input: ({ text: _name, pinned: _pinned, ...tile }) => (id === 'pin' ? customized(tile) : { value: {} }),
    run: (fields, row, ports) => ports.send({ type: 'customize', workItemId: itemOf(row)!.id, ...fields, pinned: id === 'pin' }),
  });

/** Whether the row offers Snooze…: a pool ticket's, or a work item's not done or snoozed. */
const snoozes = (row: ActionRow): boolean => 'pool' in row || row.item.status !== 'done' || row.item.ticket.snoozed;

/** The built-in work item actions, in the row menu's order within each group. */
export const BUILT_IN_ACTIONS: readonly WorkActionEntry[] = [
  flowAction('start', (row) => (itemOf(row)?.status === 'unstarted' || picks(row) ? { label: 'Start', icon: 'play', group: 'work' } : null), startEvent, true),
  // Change start… on a queued work item that never had a session: the page's draft sends every choice whole (the playbook as `choice`, the
  // guidance as `text`, and the model and mode), so a blank or null one clears it; one that leaves any out is from a page that has no draft.
  workAction<Extract<RowOperatorEvent, { type: 'change-start' }>>('change-start', {
    offer: (row) => {
      const item = itemOf(row);

      return item?.status === 'queued' && item.sessions.length === 0 ? { label: 'Change start…', icon: 'edit', group: 'work', main: false } : null;
    },
    input: (sent) => pickedWithoutMode(sent.model) ? { refused: CHOOSE_START_MODE } : (sent.choice === undefined || sent.text === undefined || sent.model === undefined || sent.mode === undefined ? { refused: 'Change start… runs from the composer. Reload the page to use it.' } : { value: { type: 'change-start', workItemId: -1, playbook: sent.choice, guidance: sent.text ?? null, choice: sent.model ?? null, mode: sent.mode ?? null } }),
    run: (event, row, ports) => ports.send({ ...event, workItemId: itemOf(row)!.id }),
  }),
  // The review's caption, such as ship, names the button; the action is still Approve.
  flowAction(
    'approve',
    (row) => {
      const item = itemOf(row);
      const caption = item?.approval?.caption ?? null;

      return item !== null && showsApprove(item)
        ? { label: caption === null ? 'Approve' : caption.replace(/^\p{L}/u, (first) => first.toUpperCase()), icon: 'check', group: 'work', ...(approvable(item, item.approval) ? {} : { disabled: APPROVE_WAITS }) }
        : null;
    },
    onItem('approve'),
  ),
  // Processes an ended Code Mode session left can keep it from resuming, so Stop session ends them; the page asks first.
  flowAction(
    'stop',
    (row) => {
      const item = itemOf(row);
      const session = item === null ? null : activeSession(item);
      // A session a message resumes is one Volant Code reaches in every state, so Stop ends it after a release too; a held session while it
      // starts, since its stop waits for the start and ends what it started; and an ended session while the server resumes it.
      const starting = session?.state === 'starting' && session.view.held;
      const stops = item !== null && (isStoppableSession(session) || starting || session?.view.messageResumes === true || (session === null && ((item.leftovers?.length ?? 0) > 0 || item.resuming === true)));

      return stops ? { label: 'Stop session', icon: 'debug-stop', group: 'work', form: form({ question: `Stop the session for ${row.ticket}?`, detail: "Volant Code stops the session's process. The work item then waits for you: as Stopped by you, or for your review if one was pending.", action: 'Stop session', danger: true }) } : null;
    },
    onItem('stop'),
  ),
  // Retries from the step that failed, or setup that stopped before it finished, as at a usage limit.
  flowAction(
    'retry',
    (row) => {
      const item = itemOf(row);

      return item !== null && retryOffered(item) ? { label: 'Retry', icon: 'refresh', group: 'work' } : null;
    },
    onItem('retry'),
  ),
  // Retries setup in another harness, as when its own is at a usage limit; the task session that follows runs in the playbook's.
  workAction<Fields>('retry-in', {
    offer: (row) => {
      const item = itemOf(row);
      const form = item === null ? null : retryInForm(item);

      return form === null ? null : { label: 'Retry setup in another harness…', icon: 'refresh', group: 'work', main: false, form };
    },
    input: formInput,
    run: (fields, row, ports) => {
      const item = itemOf(row)!;
      const harness = Object.entries(item.harnessLabels).find(([, label]) => label === fields['harness'])?.[0];

      return ports.send({ type: 'retry', workItemId: item.id, ...(harness === undefined ? {} : { harness }) });
    },
  }),
  // A pool ticket's triage again, after a failed triage.
  flowAction('triage-again', (row) => (mainOf(row) === 'triage-again' ? { label: 'Triage again', icon: 'search', group: 'work' } : null), (row) => ({ type: 'retriage-pool', ticketId: ticketOf(row).id })),
  flowAction('mark-done', (row) => (itemOf(row) !== null && itemOf(row)!.status !== 'done' ? { label: 'Mark done', icon: 'pass', group: 'state' } : null), onItem('mark-done')),
  flowAction('reopen', (row) => (itemOf(row)?.status === 'done' && itemOf(row)!.reopenable ? { label: 'Reopen', icon: 'issue-reopened', group: 'state' } : null), onItem('reopen')),
  // Snooze… asks for the wake time; Unsnooze shows while snoozed, so a snoozed ticket can take a new wake time without waking first.
  flowAction('snooze', (row) => (snoozes(row) ? { label: 'Snooze…', icon: 'clockface', group: 'state', form: snoozeForm('item' in row ? shownTitle(row.item, row.item.ticket) : row.pool.ticket.title) } : null), (row) => ({ type: 'snooze', ticketId: ticketOf(row).id })),
  flowAction('unsnooze', (row) => (snoozes(row) && ticketOf(row).snoozed ? { label: 'Unsnooze', icon: 'debug-restart', group: 'state' } : null), (row) => ({ type: 'restore', ticketId: ticketOf(row).id })),
  // The work item's name, which it shows in place of its ticket's title, its tile's icon or letter and color, and its pin to the side bar.
  workAction<Customized>('customize', {
    offer: (row) => {
      const item = itemOf(row);

      return item === null ? null : { label: 'Customize…', icon: 'edit', group: 'notes', main: false, form: customizeForm(item) };
    },
    input: customized,
    run: (fields, row, ports) => ports.send({ type: 'customize', workItemId: itemOf(row)!.id, ...fields }),
  }),
  pinAction('pin'),
  pinAction('unpin'),
  // A note on the work item, which its row shows in a tooltip on line 2.
  flowAction('comment', (row) => (itemOf(row) === null ? null : { label: 'Add comment…', icon: 'comment', group: 'notes', form: form({ question: 'Add comment', detail: 'Shown on the work item only; it is not sent to the ticket.', action: 'Add', fields: [mainText('text')] }) }), onItem('comment')),
  // A starting session has no short ID to stop yet, except one the server holds, which it ends once its start returns.
  flowAction(
    'delete',
    (row) => {
      const item = itemOf(row);
      const session = item === null ? null : activeSession(item);
      const heldStart = session?.state === 'starting' && session.view.held;

      return item === null || (session?.state === 'starting' && !heldStart) ? null : { label: 'Delete', icon: 'trash', group: 'asking', form: form({ ...deleteConfirm(item, heldStart || isStoppableSession(session), { labels: 'item' in row ? row.labels : {} }), danger: true }) };
    },
    onItem('delete'),
  ),
];
