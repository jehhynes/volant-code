import type { PermissionMode, SessionKind } from '@volant/domain/model';
import type { StartAction } from '@volant/domain/contract/harness';
import { codeModeSettings, effortArgs, NO_ASK_TOOL } from '../sessions/codeMode.js';
import { conversationRules } from '../sessions/conversationRules.js';


/** A child asks its parent in its reply, never with AskUserQuestion, which would wait on the operator in its conversation. */
const childArgs = (kind: SessionKind): string[] => (kind === 'child' ? NO_ASK_TOOL : []);

/**
 * `claude -p` with stream-json on both pipes (§4). `--permission-prompt-tool stdio` is required: without it every permission prompt is denied
 * at once and AskUserQuestion is not offered. `--replay-user-messages` echoes each message with its UUID; `--include-partial-messages` adds the
 * text deltas. The first message goes over stdin, never as an argument.
 */
const STREAM = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio'];

/**
 * What a structured leg appends to the system prompt at every start and resume: the session's report contract and the conversation rules,
 * without the terminal-only sections (`PANEL_PROMPT`'s Focus view and `LINK_PROMPT`), which describe a terminal this leg does not have. Its
 * settings leave out Focus view too (`codeModeSettings`), so Claude Code adds no "Focus mode" section.
 */
export function structuredPrompt(contract: string, artifacts: string): string {
  return `${contract}\n\n${conversationRules(artifacts)}`;
}

/** A structured start under a known session ID; it waits for its first message on stdin. */
export function structuredStartArgs(action: Pick<StartAction, 'kind' | 'permissionMode' | 'name' | 'model' | 'contract'> & { effort?: string | null; artifacts: string }, nativeSessionId: string, codeMode: boolean): string[] {
  return [
    ...STREAM,
    ...childArgs(action.kind),
    '--session-id',
    nativeSessionId,
    '--permission-mode',
    action.permissionMode,
    ...(action.name === '' ? [] : ['-n', action.name]),
    ...(action.model === null ? [] : ['--model', action.model]),
    ...effortArgs(action.effort),
    '--append-system-prompt',
    structuredPrompt(action.contract, action.artifacts),
    '--settings',
    codeModeSettings(codeMode, false, null, action.artifacts),
  ];
}

/**
 * A structured resume with the session's current `contract`, as a start has it, though Claude Code 2.1.353 sends the sections the start recorded
 * (docs/research/claude-code.md M205); as a terminal resume, it passes the model (`resumeModel`) and
 * effort the session recorded, since a switch does not survive `--resume`.
 */
export function structuredResumeArgs(kind: SessionKind, nativeSessionId: string, permissionMode: PermissionMode, contract: string, artifacts: string, codeMode: boolean, effort: string | null = null, model: string | null = null): string[] {
  return [...STREAM, ...childArgs(kind), '--resume', nativeSessionId, '--permission-mode', permissionMode, ...(model === null ? [] : ['--model', model]), ...effortArgs(effort), '--append-system-prompt', structuredPrompt(contract, artifacts), '--settings', codeModeSettings(codeMode, false, null, artifacts)];
}
