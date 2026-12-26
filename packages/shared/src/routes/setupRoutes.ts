// The sessions the page starts to follow an included skill: Connect your process's setup, with its Skip for now, and Build a plugin…'s.
import { modelRefSchema } from '../models.js';
import type { ModelRef } from '../models.js';
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, expecting, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, textUpTo, trueSchema } from './schema.js';

/** How the setup skill works: `suggest` looks around, then proposes; `steps` explains and asks, and looks at nothing without asking. */
export const SETUP_MODES = ['suggest', 'steps'] as const;
export type SetupMode = (typeof SETUP_MODES)[number];

/** What the Model and harness selector chose for a session that follows an included skill. */
export type SkillSessionChoice = {
  harness: string;
  modelRef?: ModelRef;
  effort?: string;
  speed?: string;
  permissionMode?: string;
};

export const skillSessionFields = {
  harness: stringSchema,
  modelRef: absentOr(modelRefSchema),
  effort: absentOr(stringSchema),
  speed: absentOr(stringSchema),
  permissionMode: absentOr(stringSchema),
};

export type SetupStart = SkillSessionChoice & { opId: string; mode: SetupMode };

/** Starts setup in a work item of its own, which opens on the page; 409 with why not. A repeated `opId` answers the first. */
export const SETUP_START: Route<SetupStart, { workItemId: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-setup-start`,
  input: expecting('Expected {opId, mode, harness, modelRef?, effort?, speed?, permissionMode?}.', objectOf<SetupStart>({ opId: opIdSchema, mode: oneOf(...SETUP_MODES), ...skillSessionFields })),
  response: objectOf<{ workItemId: number }>({ workItemId: numberSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The dialog no longer opens by itself. */
export const SETUP_SKIP: Route<Record<string, never>, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-setup-skip`,
  input: { parse: () => ({ value: {} }) },
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: true, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The longest service name Build a plugin… takes. */
export const SERVICE_MAX = 80;

export type PluginBuild = SkillSessionChoice & { opId: string; service: string; project: string };

/** Starts a session that builds a ticket source plugin for `service`, in a work item of `project`, which opens on the page; 409 with why not. */
export const PLUGIN_BUILD: Route<PluginBuild, { workItemId: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-plugin-build`,
  input: expecting('Expected {opId, service, project, harness, modelRef?, effort?, speed?, permissionMode?}.', objectOf<PluginBuild>({ opId: opIdSchema, service: textUpTo(SERVICE_MAX), project: stringSchema, ...skillSessionFields })),
  response: objectOf<{ workItemId: number }>({ workItemId: numberSchema }),
  access: { localOnly: true, scope: 'page', project: { inProject: 'project' } },
  timeoutMs: COMMAND_MS,
};
