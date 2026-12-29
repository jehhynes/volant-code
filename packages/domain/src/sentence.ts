// Imports nothing, so the read model and the browser can bundle it.
import { t } from '@volant/shared/language/serverTexts';

/** `text` ended as a sentence: with a full stop added unless it already ends in `.`, `!` or `?`. */
export function endSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Why a work item stopped at a failed turn, from the turn's detail. */
export function turnFailed(detail: string | null): string {
  return endSentence(t('harness.turnFailedWhy.note', { why: detail ?? t('harness.unknownError.error') }));
}
