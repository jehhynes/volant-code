import { t } from '@volant/shared/language/serverTexts';
import { stripVTControlCharacters } from 'node:util';
import { stripMessageTags } from '@volant/shared/conversation/messageTags';
import { redactCredentials } from '@volant/domain/reports/credential';
import type { SlashCommand } from '@volant/shared/routes/sessionRoutes';
import type { TranscriptLine } from './file.js';

/**
 * One transcript entry the conversation shows: a reply Claude wrote, a message Claude received, or a message the operator sent while Claude was
 * busy, which Claude Code records twice: a `queue-operation` `enqueue` line when it is sent, and a `queued_command` attachment line where Claude
 * received it, which is where the conversation places it.
 */
export type TranscriptEntry =
  | {
      kind: 'reply';
      uuid: string | null;
      at: number;
      text: string;
      /** The API message's ID: Claude Code writes one line per content block. */
      messageId: string | null;
      /** The API message goes on to a tool call (stop_reason `tool_use`, which each of its lines carries), so its text is progress. */
      toolUse?: true;
    }
  | { kind: 'message'; uuid: string | null; at: number; text: string; /** Received from Claude Code's queue mid-turn, not as a prompt. */ queued?: true }
  | { kind: 'sent'; uuid: null; at: number; text: string };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text Claude Code itself puts in a user entry: a command's output, a shell escape, a reminder or an interruption note. */
const NOT_TYPED = /^\s*(<local-command-|<bash-(input|stdout|stderr)>|<system-reminder>|<task-notification>|\[Request interrupted|Caveat: The messages below)/;

/**
 * The notice Claude Code queues as plain text when the operator stops background agents. Its queue line names no origin and does not say it
 * is a notification, so the text decides there and in a line from before Claude Code wrote origins; a line from the operator
 * with the same words is theirs.
 */
const AGENTS_STOPPED = /^\s*(Background agent ".*" was stopped by the user\.|\d+ background agents were stopped by the user: )/;

/**
 * What Claude Code queues itself at a usage limit: `/rate-limit-options` when the limit is reached, which it receives as no user
 * line, and its continue text when the limit resets or usage comes back before the reset, which it receives as a meta line. Their queue lines name no origin, so the text decides.
 */
const AT_LIMIT = /^\s*(\/rate-limit-options|Your claude\.ai usage (limit has reset|is available again before the usage-limit reset)\. Continue the task you were working on when the limit was reached; do not repeat work that is already complete\.)\s*$/;

/** Text in a queue line that Claude Code put there, such as a task notification, a poll event or a message from another session. */
const NOT_SENT = /^\s*(<|\[Cross-session delivery notice\])/;

/** Whether a line's `origin` is the operator: `{kind: 'human'}`, not a task notification or another session. */
function fromHuman(origin: unknown): boolean {
  return isObject(origin) && origin['kind'] === 'human';
}

/** The placeholder Claude Code puts in a message's text for each image it attached. */
const IMAGE_PLACEHOLDER = /\[Image #\d+\]/g;

/** A pasted line that holds only an image file's path, quoted or not, which Claude Code takes as an image. */
const IMAGE_PATH_LINE = /^\s*(["']?)(?:[A-Za-z]:[\\/]|[\\/]|~[\\/])[^"'\n]*\.(?:png|jpe?g|gif|webp)\1\s*$/i;

/** The lines of a paste that hold only an image file's path, trimmed, which Claude Code takes as images. */
export function imageLines(pasted: string): string[] {
  return pasted.split('\n').filter((line) => IMAGE_PATH_LINE.test(line)).map((line) => line.trim());
}

/**
 * Whether a transcript line's text `said` is the `pasted` text after Claude Code took its image path lines as images: each such line removed
 * and an `[Image #N]` placeholder put in the text for it. Spacing and the tags Volant Code typed are ignored, since the placeholders go where the paste began, before the tags.
 */
export function imagePasted(said: string, pasted: string): boolean {
  const placeholders = said.match(IMAGE_PLACEHOLDER)?.length ?? 0;
  const lines = pasted.split('\n');
  const images = lines.filter((line) => IMAGE_PATH_LINE.test(line)).length;

  const rest = (text: string): string => stripMessageTags(text.replace(/\s+/g, ' ').trim());

  const kept = rest(lines.filter((line) => !IMAGE_PATH_LINE.test(line)).join('\n'));

  // Text besides the images tells this paste from another of as many images.
  return placeholders > 0 && placeholders === images && kept !== '' && rest(said.replace(IMAGE_PLACEHOLDER, ' ')) === kept;
}

/** The text of a message's content: a string, or its text blocks beside images; null for anything else, such as a tool result. */
function contentText(content: unknown): string | null {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content) && content.every((block) => isObject(block) && (block['type'] === 'text' || block['type'] === 'image'))) {
    return content
      .filter((block) => isObject(block) && block['type'] === 'text')
      .map((block) => String((block as Json)['text'] ?? ''))
      .join('\n');
  }

  return null;
}

/**
 * The text of a user entry without the tags Claude Code wraps a pasted block in, `<pasted_content id="…">` and its closing tag on lines of their
 * own, as it records a paste of several lines.
 */
export function unwrapPasted(text: string): string {
  return text.replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g, '$2');
}

/**
 * A slash command as the operator typed it, `/name args`, from the tags Claude Code records it with; the text itself otherwise, without the tags
 * Volant Code typed before it, such as `[voice]`.
 */
export function typedText(text: string): string {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text)?.[1];

  if (name === undefined) {
    return stripMessageTags(unwrapPasted(text));
  }

  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim() ?? '';

  return `${name.startsWith('/') ? name : `/${name}`}${args === '' ? '' : ` ${args}`}`;
}

/**
 * A transcript line as an entry, or null for one the conversation does not show: a tool call or result, a subagent's or a meta entry, an API
 * error, a compaction summary. A reply saved only as a thinking block (its terminal copy shows "· summary") is still the reply.
 * `assistantAt` is set for every assistant line, which a screen copy's withdrawal needs. `received` is the text of any
 * user line or queued command, shown or not, so a sent message Claude received as something else is withdrawn. `popped` is the text of queued
 * messages taken back into the input box with Up (a `popAll` queue line, M198), which Claude never receives. `note` is what the conversation
 * notes of a line (`noteOf`).
 */
export function parseLine(line: TranscriptLine): { entry: TranscriptEntry | null; assistantAt: number | null; uuid: string | null; parent: string | null; at: number | null; received: string | null; popped?: string; note?: LineNote } {
  const raw = line.json;
  const none = { entry: null, assistantAt: null, uuid: null, parent: null, at: null, received: null };

  if (raw === null) {
    return none;
  }

  const uuid = typeof raw['uuid'] === 'string' ? raw['uuid'] : null;
  const parent = typeof raw['parentUuid'] === 'string' ? raw['parentUuid'] : null;
  const line_ = { uuid, parent };
  const at = typeof raw['timestamp'] === 'string' && Number.isFinite(Date.parse(raw['timestamp'])) ? Date.parse(raw['timestamp']) : null;
  const message = isObject(raw['message']) ? raw['message'] : null;
  const side = raw['isSidechain'] === true || raw['isMeta'] === true || raw['isCompactSummary'] === true || raw['isApiErrorMessage'] === true;
  const note = raw['isSidechain'] === true ? null : noteOf(raw, message);

  if (note !== null) {
    return { ...none, ...line_, at, note };
  }

  if (raw['type'] === 'assistant') {
    // A line Claude Code made up, such as an added Poll call or "No response requested.", was never the model's.
    const madeUp = raw['isVirtual'] === true || raw['madeBy'] === 'other' || message?.['model'] === '<synthetic>';
    const assistantAt = side || madeUp ? null : at;

    if (side || madeUp || message === null || !Array.isArray(message['content'])) {
      return { ...line_, entry: null, assistantAt, at, received: null };
    }

    const blocks = message['content'].filter(isObject);
    let text = blocks
      .filter((block) => block['type'] === 'text')
      .map((block) => String(block['text'] ?? ''))
      .join('\n');

    if (text.trim() === '' && raw['thinkingDisplay'] === 'updates') {
      text = blocks
        .filter((block) => block['type'] === 'thinking')
        .map((block) => String(block['thinking'] ?? ''))
        .join('\n');
    }

    const messageId = typeof message['id'] === 'string' ? message['id'] : null;

    const toolUse = message['stop_reason'] === 'tool_use' ? { toolUse: true as const } : {};

    return { ...line_, entry: text.trim() === '' ? null : { kind: 'reply', uuid, at: at ?? 0, text, messageId, ...toolUse }, assistantAt, at, received: null };
  }

  // Sent while Claude was busy; the line where Claude received it follows.
  if (raw['type'] === 'queue-operation') {
    const content = raw['content'];

    // A paste of several lines starts with its `pasted_content` tag, which is the operator's text, not Claude Code's.
    if (raw['operation'] === 'enqueue' && typeof content === 'string' && content.trim() !== '' && !NOT_TYPED.test(unwrapPasted(content)) && !NOT_SENT.test(unwrapPasted(content)) && !AGENTS_STOPPED.test(content) && !AT_LIMIT.test(content)) {
      return { entry: { kind: 'sent', uuid: null, at: at ?? 0, text: typedText(content) }, assistantAt: null, uuid: null, parent: null, at, received: null };
    }

    if (raw['operation'] === 'popAll' && typeof content === 'string' && content.trim() !== '') {
      return { ...none, at, popped: typedText(content) };
    }

    return { ...none, at };
  }

  // A message sent while Claude was busy, where Claude received it, mid-turn.
  const attachment = raw['type'] === 'attachment' && isObject(raw['attachment']) && raw['attachment']['type'] === 'queued_command' ? raw['attachment'] : null;

  if (attachment !== null) {
    const text = contentText(attachment['prompt']);
    const human = (attachment['origin'] === undefined ? attachment['commandMode'] === 'prompt' : fromHuman(attachment['origin'])) && !side;

    if (text !== null && text.trim() !== '' && human && !NOT_TYPED.test(text) && !(attachment['origin'] === undefined && AGENTS_STOPPED.test(text))) {
      return { ...line_, entry: { kind: 'message', uuid, at: at ?? 0, text: typedText(text), queued: true }, assistantAt: null, at, received: typedText(text) };
    }

    return { ...none, ...line_, at, received: text === null ? null : typedText(text) };
  }

  if (raw['type'] === 'user' && message !== null) {
    const text = contentText(message['content']);
    // Claude Code 2.1.326 and later name who wrote a user line; an earlier one is read by its text alone.
    const human = raw['origin'] === undefined || fromHuman(raw['origin']);

    if (text !== null && text.trim() !== '' && human && !side && !NOT_TYPED.test(text) && !(raw['origin'] === undefined && AGENTS_STOPPED.test(text))) {
      return { ...line_, entry: { kind: 'message', uuid, at: at ?? 0, text: typedText(text) }, assistantAt: null, at, received: typedText(text) };
    }

    return { ...none, ...line_, at, received: text === null ? null : typedText(text) };
  }

  return { ...none, ...line_, at };
}

/** How much of a transcript's end `interruptedAt` is given: an interruption is followed only by Claude Code's bookkeeping lines. */
export const INTERRUPT_TAIL_BYTES = 64 * 1024;

/** Whether a transcript line is the note Claude Code writes when Esc stops a turn, during a reply or a tool call (M198). */
export function isInterruption(raw: Json): boolean {
  const text = raw['type'] === 'user' && isObject(raw['message']) ? contentText(raw['message']['content']) : null;

  return text === '[Request interrupted by user]' || text === '[Request interrupted by user for tool use]';
}

/**
 * When the transcript's main thread ends at an interruption, which no hook reports: its time; null when the last message or reply is
 * anything else.
 */
export function interruptedAt(lines: readonly TranscriptLine[]): number | null {
  for (const { json: raw } of [...lines].reverse()) {
    if (raw === null || raw['isSidechain'] === true || (raw['type'] !== 'user' && raw['type'] !== 'assistant')) continue;

    const at = typeof raw['timestamp'] === 'string' ? Date.parse(raw['timestamp']) : NaN;

    return isInterruption(raw) && Number.isFinite(at) ? at : null;
  }

  return null;
}

/** The note a transcript line makes in the conversation. */
export interface LineNote {
  text: string;
  /** Claude Code's retry, of which a streak gets one note. */
  retry?: true;
  /** The `tool_use` ID of the call the note is about, whose label follows its text. */
  call?: string;
  /** What the note is about, such as a hook, which gets one note per launch. */
  perLaunch?: string;
}

/** How Claude Code answers a call auto mode could not check, whose line marks it only as refused by a rule. */
const NOT_CHECKED = /^This code was NOT run\. Auto mode could not check it(?:, because ([^.]+))?/;

/** The longest note a line's text makes. */
const NOTE_CHARS = 300;
/** The longest slash command output a note shows, more than `/context` and `/usage` print. */
const OUTPUT_CHARS = 10_000;

/**
 * The note a main-thread line makes: Claude Code's retry after an API error (`system` `api_error`), an API error that ended a turn other than
 * a rate limit, which the session's limit shows (`isApiErrorMessage`), a warning (`system` `informational` at level `warning`), a
 * compaction, a slash command's output (`system` `local_command`), a hook
 * that failed, or a call auto mode refused; null for any other line.
 */
function noteOf(raw: Json, message: Json | null): LineNote | null {
  if (raw['type'] === 'system' && raw['subtype'] === 'api_error') {
    const status = isObject(raw['error']) && typeof raw['error']['status'] === 'number' ? ` (${raw['error']['status']})` : '';
    const attempt = typeof raw['retryAttempt'] === 'number' && typeof raw['maxRetries'] === 'number' ? `: attempt ${raw['retryAttempt']} of ${raw['maxRetries']}` : '';

    return { text: t('claude.apiRetry.note', { status, attempt }), retry: true };
  }

  if (raw['type'] === 'assistant' && raw['isApiErrorMessage'] === true && raw['error'] !== 'rate_limit') {
    const text = message === null ? null : contentText(message['content']);

    return { text: (text?.trim() || t('claude.apiError.note')).slice(0, NOTE_CHARS) };
  }

  if (raw['type'] === 'system' && raw['subtype'] === 'informational' && raw['level'] === 'warning' && typeof raw['content'] === 'string' && raw['content'].trim() !== '') {
    return { text: t('claude.warns.note', { text: raw['content'].trim() }).slice(0, NOTE_CHARS) };
  }

  if (raw['type'] === 'system' && raw['subtype'] === 'compact_boundary') {
    return { text: compactionNote(isObject(raw['compactMetadata']) ? raw['compactMetadata'] : {}) };
  }

  if (raw['type'] === 'system' && raw['subtype'] === 'local_command' && typeof raw['content'] === 'string') {
    const output = /^\s*<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>\s*$/.exec(raw['content'])?.[2];
    const text = stripVTControlCharacters(output ?? '').trim();

    return text === '' ? null : { text: text.slice(0, OUTPUT_CHARS) };
  }

  if (raw['type'] === 'attachment' && isObject(raw['attachment']) && raw['attachment']['type'] === 'hook_non_blocking_error') {
    return hookNote(raw['attachment']);
  }

  return raw['type'] === 'user' ? refusalNote(raw['toolDenialKind'], message) : null;
}

/** The note of a hook that failed without stopping Claude: its name, exit code and error output, else its command. */
function hookNote(hook: Json): LineNote {
  const name = String(hook['hookName'] ?? hook['hookEvent'] ?? '');
  const command = String(hook['command'] ?? '');
  // Claude Code's own words, before the hook's error output or in place of it.
  const said = String(hook['stderr'] ?? '').replace(/^Failed with non-blocking status code: /, '').replace(/^No stderr output$/, '').trim();
  const code = typeof hook['exitCode'] === 'number' ? ` (${t('common.exit.error', { code: String(hook['exitCode']) })})` : '';

  return { text: redactCredentials(t('claude.hookFailed.note', { hook: name, code, why: said || command })).slice(0, NOTE_CHARS), perLaunch: `hook ${name} ${command}` };
}

/**
 * The note of a call Claude Code's auto mode refused or could not check; null for any other tool result, one the operator, a hook or a rule
 * refused included.
 */
function refusalNote(kind: unknown, message: Json | null): LineNote | null {
  if (typeof kind !== 'string' || message === null || !Array.isArray(message['content'])) return null;

  const result = message['content'].filter(isObject).find((block) => block['type'] === 'tool_result');
  const said = typeof result?.['content'] === 'string' ? result['content'] : (contentText(result?.['content']) ?? '');
  const call = typeof result?.['tool_use_id'] === 'string' ? { call: result['tool_use_id'] } : {};
  const why = (reason: string | undefined): string => (reason === undefined ? '' : ` (${reason})`);
  const notRun = (reason: string | undefined): LineNote => ({ text: t('claude.autoUnchecked.note', { why: why(reason) }), ...call });
  const unchecked = NOT_CHECKED.exec(said);

  if (kind === 'automode-blocked') return { text: t('claude.autoRefused.note', { why: why(/Reason: \[([^\]]+)\]/.exec(said)?.[1]) }), ...call };
  if (kind === 'automode-unavailable') return notRun(/gave no verdict \(([^)]+)\)/.exec(said)?.[1]);

  return unchecked === null ? null : notRun(unchecked[1]);
}

/** A compaction's note: what started it and the tokens before and after, each where the line has it. */
function compactionNote(meta: Json): string {
  const what = t(meta['trigger'] === 'auto' ? 'claude.compactedAuto.note' : meta['trigger'] === 'manual' ? 'claude.compactedAsked.note' : 'claude.compacted.note');
  const size = (value: unknown): string | null => (typeof value !== 'number' || value <= 0 ? null : value < 1_000 ? String(value) : `${Math.round(value / 1_000)}k`);
  const before = size(meta['preTokens']);
  const after = size(meta['postTokens']);

  return before === null ? what : after === null ? t('claude.compactedFrom.note', { what, before }) : t('claude.compactedFromTo.note', { what, before, after });
}

/** The longest skill description the command list keeps. */
const DESCRIPTION_CHARS = 300;

/**
 * The skills a `skill_listing` attachment line names, each with its description from the listing's `- name: description` lines, and whether the
 * listing is the whole list (`isInitial`) or adds to and updates the one before; null for any other line.
 */
export function skillListing(line: TranscriptLine): { initial: boolean; skills: SlashCommand[] } | null {
  if (!line.text.includes('"skill_listing"')) {
    return null;
  }

  const raw = line.json;

  if (raw === null || raw['type'] !== 'attachment' || !isObject(raw['attachment']) || raw['attachment']['type'] !== 'skill_listing') {
    return null;
  }

  const listing = raw['attachment'];
  const described = new Map<string, string>();

  for (const row of String(listing['content'] ?? '').split('\n')) {
    const match = /^- (\S+?): (.*)$/.exec(row);

    if (match !== null) {
      described.set(match[1]!, match[2]!.trim());
    }
  }

  const names = Array.isArray(listing['names']) ? listing['names'].filter((name): name is string => typeof name === 'string' && /^[\w:.-]+$/.test(name)) : [];

  return { initial: listing['isInitial'] !== false, skills: names.map((name) => ({ name, description: (described.get(name) ?? '').slice(0, DESCRIPTION_CHARS) })) };
}
