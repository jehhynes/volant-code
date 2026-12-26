// Connect your process: the dialog that starts setup, a session that follows the included setup skill. A new install's page opens it by itself
// until setup starts or is skipped, which it confirms; Settings › This environment › General opens it any time. The `setupDialog` slice holds
// its mode, its selector's choice and what the server listed; only this module writes it. Its words never say that Volant Code needs setup before
// use (operator decision 2026-12-26).
import type { ModelPreference } from '@volant/shared/models';
import { SETUP_SKIP, SETUP_START } from '@volant/shared/routes/setupRoutes';
import type { SetupMode } from '@volant/shared/routes/setupRoutes';
import { ModalFrame } from '../dialogs/modalFrame.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import { ModelPicker } from '../models/modelPicker.js';
import type { Store } from '../shell/store.js';
import { HarnessFixes } from './harnessFixes.js';
import { anyReady, readHarnesses, runWith, sentChoice, UNREAD } from './skillStart.js';
import type { SkillClient, SkillStart } from './skillStart.js';

interface Setup {
  /** Whether the page opened the dialog by itself, so closing it asks first and ends the offer. */
  readonly offered: boolean;
  /** Whether it asks to skip. */
  readonly skipping: boolean;
  readonly mode: SetupMode;
  readonly start: SkillStart;
  /** The start's operation ID, kept until what it sends changes, so Continue after a lost answer opens the work item already made. */
  readonly opId: string;
  /** Whether Continue or Skip for now is on its way. */
  readonly busy: boolean;
  readonly error: string | null;
}

const CLOSED: Setup = { offered: false, skipping: false, mode: 'suggest', start: UNREAD, opId: '', busy: false, error: null };

const MODES: ReadonlyArray<{ mode: SetupMode; label: string; detail: string }> = [
  { mode: 'suggest', label: 'Suggest a setup for me', detail: 'Looks at your tools, repositories and skill names, then proposes a setup.' },
  { mode: 'steps', label: 'Walk me through each step', detail: 'Explains each part and asks what you want. Looks at nothing without asking.' },
];

export interface SetupDialogDeps {
  readonly dialogs: HeaderDialog;
  /** The page's own environment, which alone it sets up. */
  readonly client: SkillClient & { newOp(): string };
  /** Whether the page is this computer's. */
  local(): boolean;
  /** Opens a work item the start made. */
  select(workItemId: number): void;
  /** Opens Settings › Models and harnesses. */
  openHarnesses(): void;
}

/** Adds the setupDialog slice to the store. */
export function setupDialog(store: Store, { dialogs, client, local, select, openHarnesses }: SetupDialogDeps) {
  const slice = store.own<'setupDialog', Setup>('setupDialog', CLOSED);
  const update = (change: Partial<Setup>): void => slice.set({ ...slice.get(), ...change });
  const shown = (): boolean => dialogs.shown() === 'setup';
  /** Counts the dialog's openings, so an answer for one closed since changes nothing. */
  let opening = 0;

  const read = async (refresh: 'stale' | 'all'): Promise<void> => {
    const mine = opening;

    update({ start: { ...slice.get().start, checking: true } });

    const answer = await readHarnesses(client, refresh);

    if (mine === opening) update({ start: { ...slice.get().start, ...answer, checking: false } });
  };
  const close = (): void => {
    opening++;
    if (shown()) dialogs.close();
    slice.set(CLOSED);
  };
  const open = (offered: boolean): void => {
    opening++;
    slice.set({ ...CLOSED, offered, opId: client.newOp() });
    dialogs.open('setup');
    void read('stale');
  };
  /** Runs a command of the dialog, which stays with why when it fails. */
  const run = async (command: () => ReturnType<typeof start | typeof skip>): Promise<void> => {
    if (slice.get().busy) return;
    const mine = opening;

    update({ busy: true, error: null });

    const answer = await command();

    if (mine !== opening) return;
    if ('failed' in answer) return update({ busy: false, error: String(answer.failed.body['error'] ?? 'The server did not answer.') });

    close();
    if ('workItemId' in answer.value) select(answer.value.workItemId);
  };
  const start = () => client.callRoute(SETUP_START, { opId: slice.get().opId, mode: slice.get().mode, ...sentChoice(slice.get().start) });
  const skip = () => client.callRoute(SETUP_SKIP, {});

  return {
    get: (): Setup => slice.get(),
    subscribe: slice.subscribe,
    /** Opens it from Settings. */
    open: (): void => open(false),
    /** The page's own server says whether setup is offered: this computer's page opens the dialog, or closes one another page answered. */
    offer: (offered: boolean): void => {
      if (offered && local() && dialogs.shown() === null) open(true);
      else if (!offered && shown() && slice.get().offered && !slice.get().busy) close();
    },
    setMode: (mode: SetupMode): void => update({ mode, opId: client.newOp() }),
    setChoice: (choice: ModelPreference): void => update({ start: { ...slice.get().start, choice }, opId: client.newOp() }),
    check: (): void => void read('all'),
    /** ×, Escape, a press outside it and Set it up myself: asks first where the page opened it, and back from that question. */
    dismiss: (): void => {
      const { offered, skipping, busy } = slice.get();

      if (busy) return;
      if (offered) update({ skipping: !skipping, error: null });
      else close();
    },
    start: (): Promise<void> => run(start),
    skip: (): Promise<void> => run(skip),
    openHarnesses: (): void => {
      close();
      openHarnesses();
    },
  };
}

export type SetupDialog = ReturnType<typeof setupDialog>;

export function SetupDialogView({ dialog }: { dialog: SetupDialog }) {
  const { skipping, mode, start, busy, error } = dialog.get();
  const failure = error === null ? null : <p class="dialog-error" role="alert">{error}</p>;

  if (skipping) {
    return (
      <ModalFrame
        key="skip"
        title="Skip this for now?"
        titleId="setup-title"
        role="alertdialog"
        dismiss={dialog.dismiss}
        escape={dialog.dismiss}
        focus=".dialog-button"
        buttons={
          <>
            <button type="button" class="dialog-button" data-action="setup-back" data-dismiss disabled={busy} onClick={dialog.dismiss}>
              Back
            </button>
            <button type="button" class="dialog-button primary" data-action="setup-skip" disabled={busy} onClick={() => void dialog.skip()}>
              Skip for now
            </button>
          </>
        }
      >
        <p>You can connect your process any time from Settings › General.</p>
        {failure}
      </ModalFrame>
    );
  }

  // With none Ready the fixes stand in the selector's place; while the list is on its way the selector says so.
  const stuck = start.read !== null && !anyReady(start);

  return (
    <ModalFrame
      key="setup"
      title="Connect your process"
      titleId="setup-title"
      wide="setup-dialog"
      dismiss={dialog.dismiss}
      escape={dialog.dismiss}
      close
      focus=".setup-mode input:checked"
      buttons={
        <>
          <button type="button" class="link setup-skip" data-action="setup-myself" disabled={busy} onClick={dialog.dismiss}>
            Set it up myself
          </button>
          <button type="button" class="dialog-button primary" data-action="setup-start" disabled={busy || !anyReady(start)} aria-busy={busy ? 'true' : undefined} onClick={() => void dialog.start()}>
            Continue
          </button>
        </>
      }
    >
      <p class="setup-lead">
        {stuck
          ? 'You can use an agent to connect the tickets, repositories and skills you already work with. Get one of these ready, then check again.'
          : 'You can use Volant Code right away, or let an agent connect the tickets, repositories and skills you already work with. You review its setup before anything is applied.'}
      </p>
      {stuck ? <HarnessFixes states={start.read!.states} checking={start.checking} check={dialog.check} openHarnesses={dialog.openHarnesses} /> : null}
      <fieldset class="dialog-field">
        <legend>How should the agent help?</legend>
        {MODES.map((one) => (
          <label key={one.mode} class="setup-mode">
            <input type="radio" name="setup-mode" value={one.mode} checked={mode === one.mode} disabled={busy} onChange={() => dialog.setMode(one.mode)} />
            <span>
              <span class="setup-mode-label">{one.label}</span>
              <span class="setup-mode-detail">{one.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {stuck ? null : (
        <div class="dialog-field">
          <label class="dialog-label" for="setup-run-with">
            Run with
          </label>
          <ModelPicker id="setup-run-with" {...runWith(start, busy, dialog.setChoice)} />
          {start.failed === null ? null : (
            <p class="dialog-error" role="alert">
              {start.failed}{' '}
              <button type="button" class="link" onClick={dialog.check}>
                Try again
              </button>
            </p>
          )}
        </div>
      )}
      {failure}
    </ModalFrame>
  );
}
