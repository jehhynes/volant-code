import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import { CopyValue } from '../dialogs/copyValue.js';
import { t } from '../language/pageTexts.js';
import { STATUS_LABELS } from '../settings/pages/harnesses.js';

/** What to do about a harness that is not Ready: its command or install link, else the reason and a way to its settings. */
function Fix({ state, openHarnesses }: { state: HarnessState; openHarnesses(): void }) {
  const { install, update, signIn } = state.program;
  const command = state.status === 'signed-out' ? signIn : state.status === 'outdated' ? update : state.status === 'not-found' ? install.command : undefined;

  if (state.status === 'checking') return null;

  if (state.status === 'not-found') {
    return (
      <>
        <a href={install.url} target="_blank" rel="noreferrer">
          {t('settings.harness.install.label')}
        </a>
        {command === undefined ? null : <CopyValue value={command} label={t('settings.harness.command.label')} />}
      </>
    );
  }

  return command !== undefined ? (
    <CopyValue value={command} label={t('settings.harness.command.label')} />
  ) : (
    <>
      {state.status === 'error' && state.reason !== null ? <span class="setup-harness-reason">{state.reason}</span> : null}
      <button type="button" class="link" onClick={openHarnesses}>
        {t('settings.harnesses.page.label')}
      </button>
    </>
  );
}

/** Each harness with its status and what makes it Ready, for a dialog that needs one. */
export function HarnessFixes({ states, checking, check, openHarnesses }: { states: readonly HarnessState[]; checking: boolean; check(): void; openHarnesses(): void }) {
  return (
    <div class="dialog-field">
      <ul class="setup-harnesses">
        {states.map((state) => (
          <li key={state.id}>
            <span class="setup-harness-name">{state.mark?.label ?? state.program.name}</span>
            <span class={`setup-harness-status ${state.status}`}>{t(STATUS_LABELS[state.status])}</span>
            <Fix state={state} openHarnesses={openHarnesses} />
          </li>
        ))}
      </ul>
      <button type="button" class="dialog-button setup-check" data-action="setup-check" disabled={checking} aria-busy={checking ? 'true' : undefined} onClick={check}>
        {t('common.checkAgain.label')}
      </button>
    </div>
  );
}
