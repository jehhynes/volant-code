import { t } from '@volant/shared/language/serverTexts';
import type { InterruptIo } from '@volant/core/terminal/escape';
import type { LogLevel } from '@volant/domain/contract/log';
import type { PermissionAnswer } from '@volant/domain/contract/permission';
import { reasonRefusal } from '@volant/domain/conversation/permissions';
import { writeSteps } from '@volant/domain/harnesses/sessionWrites';
import type { StagedOutcome } from '@volant/domain/harnesses/sessionWrites';
import type { Session } from '@volant/domain/model';
import type { TerminalPermissions } from './permissions.js';
import { readPermissionDialog, screenRows } from './prompt.js';

/**
 * Gives a terminal launch's request the operator's answer by keys (design §6.2): the tracker claims it and names the steps, written one at a
 * time with the holder's revision-checked write, each while `check` holds and the screen still shows the dialog; the words go on one line,
 * since Enter would confirm the field. Throws when the keys did not all take.
 */
export async function answerByKeys(tracker: TerminalPermissions, session: Session, id: string, answer: PermissionAnswer, from: string, io: Omit<InterruptIo, 'reserve'> & { log(line: string, level?: LogLevel): void }): Promise<void> {
  /** The session's screen with the permission dialog it shows. */
  const read = async () => {
    const snapshot = await io.snapshot();

    if (snapshot === null) return null;
    const rows = await screenRows(snapshot);

    return { rows, rev: snapshot.rev, keyAt: snapshot.keyAt, dialog: readPermissionDialog(rows, io.now()) };
  };
  // The words are checked as typed, then their tabs and line breaks become spaces.
  const refused = answer.reason === undefined ? null : reasonRefusal(answer.reason);

  if (refused !== null) throw new Error(refused);
  const words = answer.reason?.replace(/ *[\r\n\t]+ */g, ' ').trim();
  const claimed = await tracker.answer(session, id, { decision: answer.decision, ...(words === undefined || words === '' ? {} : { reason: words }) }, from, read);
  let outcome: StagedOutcome = 'partial';

  try {
    outcome = await writeSteps((screen) => screen.promptId === claimed.promptId, claimed.steps, {
      read: () => tracker.screen(read),
      write: io.write,
      check: io.check,
      now: io.now,
      sleep: io.sleep,
    });
  } finally {
    // Every claim reports one outcome, a failed screen read too; unknown counts as partial.
    claimed.wrote(outcome);
  }

  if (outcome !== 'confirmed') {
    io.log(`session ${session.id}: the page's answer to permission request ${id} stopped ${outcome === 'none' ? 'before its first key' : 'partway'}`);
    throw new Error(outcome === 'none' ? t('session.prompt.changed.error') : t('harness.prompt.stalled.note'));
  }
}
