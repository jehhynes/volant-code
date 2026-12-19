import { SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt, getAt } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

export const SESSIONS_PAGE = 'sessions';

/** Whether the edited settings let work start by itself on this environment (`sessions.autoStart`, on by default). */
export const autoStartAllowed = (state: Pick<EditorState, 'value'>): boolean => getAt(state.value ?? undefined, 'sessions.autoStart') !== false;

/** What a project's or playbook's Auto-start says while `sessions.autoStart` is off and holds it off. */
export const AUTO_START_HELD = 'Off while Settings › Sessions › Auto-start is off; turn that on to let work start by itself.';

/** The Sessions page: how many sessions run at once, whether work starts by itself on this environment, and where artifacts go. */
function sessionsFields(): Section[] {
  return [{ heading: '', fields: [declaredAt(SESSIONS_FIELDS, 'sessions', 'concurrency'), declaredAt(SESSIONS_FIELDS, 'sessions', 'autoStart'), declaredAt(SESSIONS_FIELDS, 'sessions', 'artifactsFolder')] }];
}

export const SESSIONS = fixedPage('All projects', SESSIONS_PAGE, 'Sessions', 'How playbook and ad-hoc sessions run.', sessionsFields, ['sessions']);
