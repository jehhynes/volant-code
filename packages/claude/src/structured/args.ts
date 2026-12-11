import type { PermissionMode } from '@volant/domain/model';
import type { StartAction } from '@volant/domain/contract/provider';
import { artifactsDir } from '@volant/core/folders/paths';
import { codeModeSettings } from '../sessions/codeMode.js';
import { conversationRules } from '../sessions/conversationRules.js';

/**
 * `claude -p` with stream-json on both pipes (§4). `--permission-prompt-tool stdio` is required: without it every permission prompt is denied
 * at once and AskUserQuestion is not offered. `--replay-user-messages` echoes each message with its UUID; `--include-partial-messages` adds the
 * text deltas. The first message goes over stdin, never as an argument.
 */
const STREAM = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio'];

/**
 * What a structured leg appends to the system prompt: the conversation rules without the terminal-only sections (`PANEL_PROMPT`'s Focus view and
 * `LINK_PROMPT`), which describe a terminal this leg does not have.
 */
export function structuredPrompt(artifacts: string): string {
  return conversationRules(artifacts);
}

/** A structured start under a known session ID, with its contract appended; it waits for its first message on stdin. */
export function structuredStartArgs(action: Pick<StartAction, 'permissionMode' | 'name' | 'model' | 'contract' | 'cwd' | 'workItemId'>, nativeSessionId: string, codeMode: boolean): string[] {
  return [
    ...STREAM,
    '--session-id',
    nativeSessionId,
    '--permission-mode',
    action.permissionMode,
    ...(action.name === '' ? [] : ['-n', action.name]),
    ...(action.model === null ? [] : ['--model', action.model]),
    '--append-system-prompt',
    `${action.contract}\n\n${structuredPrompt(artifactsDir(action.cwd, action.workItemId))}`,
    '--settings',
    codeModeSettings(codeMode),
  ];
}

/** A structured resume; as a terminal resume, it passes no `--model`, so Claude keeps the session's. */
export function structuredResumeArgs(nativeSessionId: string, permissionMode: PermissionMode, artifacts: string, codeMode: boolean): string[] {
  return [...STREAM, '--resume', nativeSessionId, '--permission-mode', permissionMode, '--append-system-prompt', structuredPrompt(artifacts), '--settings', codeModeSettings(codeMode)];
}
