// The page's reads of a session's harness-native subagents: the list of one session of the shown work item, and what the page lacks of one
// subagent's conversation. Both read the harness's own files on request and change nothing. Each refuses 403 outside the page's scope and 409 for a stale `scopeGen`.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** What the harness observes of a subagent's work: `running` only on its evidence, `finished` on its record, else `unknown`. */
export type SubagentState = 'running' | 'finished' | 'unknown';

/** A subagent a session's agent started with its harness's own tool. */
export interface SubagentView {
  id: string;
  label: string;
  task: string | null;
  /** The listed subagent that started it; null for the session's own agent. */
  parent: string | null;
  startedAt: number | null;
  state: SubagentState;
}

/** A subagent's message, reply or tool call, as its harness's transcript gives it, and when; an older server sends no time. */
export type SubagentEntry = ({ role: 'user' | 'assistant'; text: string } | { role: 'tool'; text: string; error?: string }) & { at?: number };

/** The subagents of `of`, a session of the shown work item. */
export type SubagentsRead = { scopeGen: number; workItemId: number; of: string };
/** One subagent of `of` and the part of its conversation the page lacks since its last `cursor` (`after`; null at first). */
export type SubagentRead = SubagentsRead & { id: string; after: string | null };

export interface SubagentsAnswer {
  subagents: SubagentView[];
}

/**
 * A subagent now and the part of its conversation the page lacks: `entries` start at index `from` of the whole conversation and replace the
 * page's from there on (its last entry or tool calls may have changed); with `reset`, the page drops what it had first. The next read names `cursor` as `after`.
 */
export interface SubagentAnswer {
  subagent: SubagentView;
  cursor: string;
  from: number;
  reset: boolean;
  entries: SubagentEntry[];
}

const state: Schema<SubagentState> = oneOf('running', 'finished', 'unknown');
const subagent = objectOf<SubagentView>({ id: stringSchema, label: stringSchema, task: nullOr(stringSchema), parent: nullOr(stringSchema), startedAt: nullOr(numberSchema), state });
/** An entry: a message or reply, or a tool call with its error when it failed. */
const entry: Schema<SubagentEntry> = {
  parse: (value) => {
    const role = isObject(value) ? value['role'] : undefined;

    return role === 'tool'
      ? objectOf<{ role: 'tool'; text: string; error?: string; at?: number }>({ role: oneOf('tool'), text: stringSchema, error: absentOr(stringSchema), at: absentOr(numberSchema) }).parse(value)
      : objectOf<{ role: 'user' | 'assistant'; text: string; at?: number }>({ role: oneOf('user', 'assistant'), text: stringSchema, at: absentOr(numberSchema) }).parse(value);
  },
};
const subagentsRead = expecting('Expected {pageKey, scopeGen, workItemId, of}.', objectOf<SubagentsRead>({ scopeGen: numberSchema, workItemId: integerSchema, of: stringSchema }));
const subagentRead = expecting(
  'Expected {pageKey, scopeGen, workItemId, of, id, after}.',
  objectOf<SubagentRead>({ scopeGen: numberSchema, workItemId: integerSchema, of: stringSchema, id: stringSchema, after: nullOr(stringSchema) }),
);

/** The subagents of a session of the shown work item, oldest first; 409 with why when its harness cannot read them. */
export const SUBAGENTS: Route<SubagentsRead, SubagentsAnswer> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}subagents`,
  input: subagentsRead,
  response: objectOf<SubagentsAnswer>({ subagents: arrayOf(subagent) }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

/** One subagent of a session of the shown work item now, with what the page lacks of its conversation; 409 with why when it cannot be read. */
export const SUBAGENT_CONVERSATION: Route<SubagentRead, SubagentAnswer> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}subagent-conversation`,
  input: subagentRead,
  response: objectOf<SubagentAnswer>({ subagent, cursor: stringSchema, from: integerSchema, reset: booleanSchema, entries: arrayOf(entry) }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};
