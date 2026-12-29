import { t } from './language/serverTexts.js';

/** Why `file` is no JSON, from its parser's `message`: where only, since the message quotes the text, which can hold a key. */
export function jsonProblem(file: string, message: string): string {
  const at = /line \d+ column \d+|position \d+/.exec(message)?.[0];

  return at === undefined ? t('settings.check.badJson.error', { file }) : t('settings.check.badJsonAt.error', { file, place: at });
}
