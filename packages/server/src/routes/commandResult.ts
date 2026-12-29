import { t } from '@volant/shared/language/serverTexts';
import type { RefusalCode } from '@volant/shared/routes/route';

/** Why a command was not done: its text, or its text with its refusal's code; null when it was done. */
export type Why = string | { error: string; code: RefusalCode } | null;

/** The 404 of an artifact route, for any name it does not serve, so a refusal tells nothing of why. */
export const noArtifact = () => ({ status: 404, body: { error: t('session.artifact.none.error') } }) as const;
