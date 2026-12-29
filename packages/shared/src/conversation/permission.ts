// A tool call an agent waits on the operator to allow, as the session's view carries it to the page and the harnesses' contract declares it.
import { arrayOf, booleanSchema, absentOr, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema, viewOf } from '../routes/schema.js';
import type { Schema } from '../routes/schema.js';

/** What an answer does to one tool call. Never a change of the session's permission mode. */
export type DecisionKind = 'allow-once' | 'allow-always' | 'deny';

/** An answer a permission request offers, as its button shows it. */
export interface PermissionDecision {
  /** Opaque, unique within the request; the harness keeps what it maps to. */
  id: string;
  kind: DecisionKind;
  /** The button, from the harness: "Allow once", "Allow `node *` in this project", "Deny", "Deny and stop". */
  label: string;
  /** For a deny that takes the operator's words: the field's placeholder. */
  reason?: { placeholder: string };
}

/** A tool call an agent waits on the operator to allow (design §3), as the page draws it. */
export interface PermissionCard {
  id: string;
  tool: string;
  /** One line for the card: the command, a file's path, a URL. */
  summary: string;
  /** The whole input, such as an edit's diff or a plan; the screen's lines for a prompt the page cannot answer; null when the summary says it all. */
  detail: string | null;
  asker: { kind: 'main' } | { kind: 'agent'; label: string };
  /** Why the agent asked, when its harness says. */
  why: string | null;
  since: number;
  /** When the agent blocks it itself, by the deadline its harness shows; null when it shows none. */
  expires: number | null;
  decisions: PermissionDecision[];
  /** The prompt has choices the card leaves out, such as a change of permission mode, for the "More choices in the Console" note. */
  more: boolean;
  /** Null while the page can answer it; else why not, such as that the terminal shows another prompt first. */
  notNow: string | null;
  /** `notNow` says only that the terminal is being read, which the page shows late, as any read. */
  reading?: true;
}

const DECISION_KINDS: DecisionKind[] = ['allow-once', 'allow-always', 'deny'];

const decision = viewOf<PermissionDecision>({ id: stringSchema, kind: oneOf(...DECISION_KINDS), label: stringSchema, reason: absentOr(objectOf<{ placeholder: string }>({ placeholder: stringSchema })) });

const asker: Schema<PermissionCard['asker']> = {
  parse: (value) => {
    const kind = (value as { kind?: unknown } | null)?.kind;

    return kind === 'main' ? objectOf<{ kind: 'main' }>({ kind: oneOf('main') }).parse(value) : objectOf<{ kind: 'agent'; label: string }>({ kind: oneOf('agent'), label: stringSchema }).parse(value);
  },
};

/** A permission card as the page draws it: every field the card reads, checked; fields a newer server adds are kept. */
export const permissionCardSchema = viewOf<PermissionCard>({
  id: stringSchema,
  tool: stringSchema,
  summary: stringSchema,
  detail: nullOr(stringSchema),
  asker,
  why: nullOr(stringSchema),
  since: numberSchema,
  expires: nullOr(numberSchema),
  decisions: arrayOf(decision),
  more: booleanSchema,
  notNow: nullOr(stringSchema),
  reading: absentOr(trueSchema),
});
