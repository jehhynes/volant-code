// Sessions the page starts to follow a skill included with Volant Code (skills/), such as setup: a standalone session in the config folder.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { NewSessionMade } from '@volant/shared/routes/newSessionRoutes';
import type { SkillSessionChoice } from '@volant/shared/routes/setupRoutes';
import { pageClosed } from '../access/pageScopes.js';
import { operationKey, record, repeated } from '../routes/operations.js';
import { CHOOSE_PERMISSION_MODE, modeMissing } from './newSession.js';
import type { NewSessionDeps } from './newSession.js';

export interface SkillSessionDeps extends Pick<NewSessionDeps, 'harnesses' | 'project' | 'operations' | 'actor' | 'now' | 'newStandalone' | 'show' | 'workItemChanged'> {
  /** The folder of the included skills; null for a build that carries none. */
  skillsFolder: string | null;
  /** The folder the session runs in. */
  configDir: string;
  /** Why the harness is not Ready, or null. */
  notReady(harness: string): string | null;
}

/** What to start: the skill's folder name, the work item's title, and what the first message says after naming the skill's file. */
export interface SkillSession {
  opId: string;
  skill: string;
  title: string;
  message: string;
  project?: string;
  choice: SkillSessionChoice;
}

type Answer = { status: 200; body: { workItemId: number } } | { status: 400 | 409; body: { error: string } } | ReturnType<typeof pageClosed>;

/** Starts a session that follows an included skill and opens its work item on the page that holds `key`; a repeated `opId` answers the first. */
export function startSkillSession(deps: SkillSessionDeps, key: string, { opId, skill, title, message, project: named, choice }: SkillSession): Answer {
  const { harness, modelRef, effort, speed, permissionMode } = choice;
  const actor = deps.actor(key);

  if (actor === null) return pageClosed();
  if (modeMissing(deps.harnesses(), harness, permissionMode)) return { status: 400, body: { error: CHOOSE_PERMISSION_MODE } };

  const operation = operationKey(actor, 'new-session', opId, [skill, message, named ?? null, harness, JSON.stringify(modelRef ?? null), effort ?? null, speed ?? null, permissionMode ?? null]);
  const earlier = repeated<NewSessionMade>(deps.operations, operation);

  if (earlier !== null) return earlier;

  const file = deps.skillsFolder === null ? null : join(deps.skillsFolder, skill, 'SKILL.md');
  const refused = deps.notReady(harness) ?? (file === null || !existsSync(file) ? 'This install of Volant Code is missing its included skills. Install it again.' : null);

  if (refused !== null) return { status: 409, body: { error: refused } };

  // A structured session asks nothing in a terminal, such as to trust the config folder, which is Volant Code's own.
  const mode = deps.harnesses().find((one) => one.id === harness)?.switches === true ? 'structured' : undefined;
  const made = deps.newStandalone(
    named ?? deps.project(key) ?? '',
    deps.configDir,
    harness,
    modelRef ?? null,
    `Read ${file} and follow it. ${message}`,
    (workItemId) => record(deps.operations, operation, { workItemId, folder: deps.configDir }, deps.now()),
    mode,
    { ...(effort === undefined ? {} : { effort }), ...(speed === undefined ? {} : { speed }), ...(permissionMode === undefined ? {} : { permissionMode }) },
    undefined,
    title,
  );

  if ('refused' in made) return { status: 409, body: { error: made.refused } };

  deps.show(key, made.workItemId);
  deps.workItemChanged();
  return { status: 200, body: { workItemId: made.workItemId } };
}
