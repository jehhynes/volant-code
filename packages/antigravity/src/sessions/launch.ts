import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ARTIFACTS_ENV } from '@volant/domain/conversation/conversationRules';
import { CREDENTIAL_VARIABLE } from '@volant/domain/reports/credential';
import { executableDirOnPath } from '@volant/core/exec';
import { defaultArtifactsFolder } from '@volant/core/folders/paths';
import { hostPlatform } from '@volant/domain/git/pathCase';
import { AGY_MODE, agyMode, SKIP_PERMISSIONS } from '../settings.js';
import { FOLDER_VARIABLE, LAUNCH_VARIABLE, launchFiles } from '../hooks/script.js';
import { reportRule } from './reportRule.js';

/** The holder's terminal size, which the screen readers were read at. */
export const COLS = 120;
export const ROWS = 40;

/**
 * Removed from the server's environment: VS Code's runtime, Node.js options, and the markers of an agent session the server may have been
 * started from, its report credential among them. `ANTIGRAVITY_CONVERSATION_ID` goes, since `agy` sets its own for each conversation.
 */
const REMOVED = /^(ELECTRON_.*|VSCODE_.*|NODE_OPTIONS|CLAUDECODE|CLAUDE_CODE_.*|ANTIGRAVITY_CONVERSATION_ID|NO_COLOR|FORCE_COLOR|VOLANT_SESSION_TOKEN)$/i;

/**
 * The environment of a session's `agy`: the server's, less what `REMOVED` names and any artifact folder it inherited, with `TERM` for the holder's
 * xterm, the program's folder first on PATH, the Volant Code folder and launch the hook script checks, the work item's artifact folder and the
 * launch's report credential.
 */
export function agyEnvironment(base: NodeJS.ProcessEnv, program: string, volantFolder: string, launchId: string, artifacts: string, credential: string): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !REMOVED.test(name) && name.toUpperCase() !== ARTIFACTS_ENV) env[name] = value;
  }

  return {
    ...env,
    ...executableDirOnPath(program, env),
    TERM: 'xterm-256color',
    [FOLDER_VARIABLE]: volantFolder.replaceAll('\\', '/'),
    [LAUNCH_VARIABLE]: launchId,
    [ARTIFACTS_ENV]: artifacts,
    [CREDENTIAL_VARIABLE]: credential,
  };
}

/**
 * A launch's `--settings`, which apply to it alone and are never saved (AG16, AG22, AG23): the session's folder trusted, the alternate buffer the
 * screen readers read, a rule that lets it read every work item's artifacts in the default folder (`agy` matches no pattern in such a rule, so a
 * folder the operator set, which may hold other files, asks), and on Windows the one rule that lets its report command run without a prompt. The rule was measured only against Windows
 * PowerShell, the agent's shell there; a POSIX shell parses quotes differently (`\"` escapes a quote), so elsewhere each report asks in the Console.
 */
export function launchSettings(cwd: string, nodePath: string, volantFolder: string, sessionId: string, platform: string | undefined = hostPlatform()): Record<string, unknown> {
  return {
    trustedWorkspaces: [cwd],
    altScreenMode: 'always',
    permissions: { allow: [`read_file(${defaultArtifactsFolder(volantFolder)})`, ...(platform === 'win32' ? [reportRule(nodePath, volantFolder, sessionId)] : [])] },
  };
}

/** A permission mode as `agy`'s flags: its `--mode`, and for Bypass permissions the flag that approves every request. */
export function modeArgs(mode: string): string[] {
  return ['--mode', agyMode(mode || AGY_MODE), ...(mode === 'bypassPermissions' ? [SKIP_PERMISSIONS] : [])];
}

/** A fresh start: the first prompt run interactively, the variant alone (never `--effort`, AG21), the permission mode, and the launch's settings file. */
export function startArgs(prompt: string, variant: string, settingsPath: string, mode: string = AGY_MODE): string[] {
  return [...(prompt === '' ? [] : ['-i', prompt]), '--model', variant, ...modeArgs(mode), '--settings', settingsPath];
}

/** A resume of the conversation on the session's variant, which `agy` applies (AG25), with its permission mode, which a resume does not keep (AG12). */
export function resumeArgs(conversation: string, variant: string, settingsPath: string, mode: string = AGY_MODE): string[] {
  return ['--conversation', conversation, '--model', variant, ...modeArgs(mode), '--settings', settingsPath];
}

/**
 * Writes a launch's files before its spawn: an empty event log, which records the launch for the hook script; its instructions, which the script
 * injects; and its settings. A launch's earlier injection record is never there, since each launch has its own ID.
 */
export function writeLaunch(volantFolder: string, launchId: string, instructions: string, settings: Record<string, unknown>): string {
  const files = launchFiles(volantFolder, launchId);

  mkdirSync(dirname(files.events), { recursive: true });
  writeFileSync(files.instructions, instructions);
  writeFileSync(files.settings, `${JSON.stringify(settings, null, 2)}\n`);
  writeFileSync(files.events, '', { flag: 'a' });

  return files.settings;
}
