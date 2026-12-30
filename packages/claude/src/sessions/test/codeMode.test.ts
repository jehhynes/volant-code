import { PIPELESS } from './pipeless.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMISSION_PROMPT, START_PROMPT } from '../../view.js';
import type { Session } from '@volant/domain/model';
import type { StartAction } from '@volant/domain/contract/harness';
import { HolderError } from '@volant/holder';
import type { HolderAccess, HolderLookup, SessionEntry, SpawnRequest } from '@volant/holder';
import {
  CODE_MODE_IDLE_MS,
  CodeModeRunner,
  LINK_PROMPT,
  PANEL_PROMPT,
  codeModeEnvironment,
  codeModeEvidence,
  codeModePrompt,
  codeModeResumeArgs,
  resumeModel,
  codeModeSettings,
  codeModeStartArgs,
  makeArtifactsDir,
  showsStartPrompt,
} from '../codeMode.js';
import type { CodeModeRunnerDeps } from '../codeMode.js';
import { conversationRules } from '../conversationRules.js';
import { questionRules } from '@volant/domain/conversation/conversationRules';
import { sessionContract } from '@volant/domain/settings/template';
import { reportTools } from '@volant/domain/reports/reports';
import { heldRecord } from '../record.js';
import { artifactsDir } from '@volant/core/folders/paths';
import { toolHookSettings } from '../../hooks/hooks.js';
import { toolsLogPath } from '../../terminal/tools.js';
import { structuredResumeArgs, structuredStartArgs } from '../../structured/args.js';

const fixture = (name: string): { head: string; text: string } => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'codemode', `${name}.json`), 'utf8')) as { head: string; text: string };
const ON = fixture('on');
const OFF = fixture('telemetry-off');
const TRUST = fixture('trust');
const SETTINGS = '{"env":{"ANTHROPIC_BASE_URL":"https://api.anthropic.com","ANTHROPIC_API_KEY":"","ANTHROPIC_AUTH_TOKEN":"","ANTHROPIC_CUSTOM_HEADERS":"","CLAUDE_CODE_EXPERIMENTAL_CODE_MODE":"1"},"viewMode":"focus","tui":"default","disableAgentView":true}';
const NATIVE = '11111111-2222-3333-4444-555555555555';
const LAUNCH = 'launch-1';
const ARTIFACTS = join('D:/w12', '.wip', 'artifacts', 'w12');
/** Work item 1's artifact folder in D:/work, with the folder set to `.wip/artifacts`. */
const W1 = join('D:/work', '.wip', 'artifacts', 'w1');
/** The rule that lets work item 12's sessions in a D:/ folder read every work item's folder and write in theirs. */
const READS = (parent: string) => `"permissions":{"allow":["Read(//d/${parent}/.wip/artifacts/w*/**)","Edit(//d/${parent}/.wip/artifacts/w12/**)"]},`;
const W12_SETTINGS = SETTINGS.replace('"viewMode"', `${READS('w12')}"viewMode"`);
const RULES = conversationRules(ARTIFACTS);
const PROMPT = codeModePrompt('C', ARTIFACTS);

describe('Code Mode command', () => {
  it('builds the environment from the server\'s without VS Code, Node.js options, session markers or credentials, with Code Mode, the direct API, the launch and the artifact folder', () => {
    const env = codeModeEnvironment(
      {
        PATH: 'C:/bin',
        CLAUDE_CONFIG_DIR: 'C:/cfg',
        ELECTRON_RUN_AS_NODE: '1',
        VSCODE_PID: '7',
        NODE_OPTIONS: '--inspect',
        CLAUDECODE: '1',
        CLAUDE_CODE_SESSION_ID: 'parent',
        AI_AGENT: 'x',
        ANTHROPIC_API_KEY: 'key',
        ANTHROPIC_AUTH_TOKEN: 'token',
        ANTHROPIC_CUSTOM_HEADERS: 'X-Api-Key: k',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        ANTHROPIC_MODEL: 'kept',
        CLAUDE_CODE_GIT_BASH_PATH: 'C:/git/bin/bash.exe',
        CLAUDE_CODE_MESSAGING_PORT: '9',
        CLAUDE_CODE_NO_FLICKER: '1',
        // It would override --effort and a typed /effort.
        CLAUDE_CODE_EFFORT_LEVEL: 'high',
        // A Claude session's Bash tool sets NO_COLOR, which would draw the suggested prompt as a draft.
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        // The holder's terminal is an xterm, whatever the server's says.
        TERM: 'dumb',
      },
      LAUNCH,
      'claude',
      'D:/w/.wip/artifacts/w7',
    );

    expect(env).toEqual({
      PATH: 'C:/bin',
      CLAUDE_CONFIG_DIR: 'C:/cfg',
      ANTHROPIC_MODEL: 'kept',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:/git/bin/bash.exe',
      CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1',
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      TERM: 'xterm-256color',
      VOLANT_LAUNCH: LAUNCH,
      CLAUDE_ARTIFACTS_DIR: 'D:/w/.wip/artifacts/w7',
    });
  });

  it('builds a held session without Code Mode with neither Code Mode nor the direct API, even when the server has them, and keeps the credentials', () => {
    const env = codeModeEnvironment({ PATH: 'C:/bin', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318', ANTHROPIC_API_KEY: 'key', NO_COLOR: '1', CLAUDE_CODE_EFFORT_LEVEL: 'high' }, LAUNCH, 'claude', ARTIFACTS, false);

    expect(env).toEqual({ PATH: 'C:/bin', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318', ANTHROPIC_API_KEY: 'key', TERM: 'xterm-256color', VOLANT_LAUNCH: LAUNCH, CLAUDE_ARTIFACTS_DIR: ARTIFACTS });
    expect(codeModeSettings(false)).toBe('{"viewMode":"focus","tui":"default","disableAgentView":true}');
  });

  it('sets no CLAUDE_ARTIFACTS_DIR while no artifact folder is set', () => {
    // Not even one the server inherited, as when a session started it.
    expect(codeModeEnvironment({ PATH: 'C:/bin', CLAUDE_ARTIFACTS_DIR: 'D:/other/w1' }, LAUNCH, 'claude', null)).not.toHaveProperty('CLAUDE_ARTIFACTS_DIR');
    expect(codeModeEnvironment({ PATH: 'C:/bin', CLAUDE_ARTIFACTS_DIR: 'D:/other/w1' }, LAUNCH, 'claude', ARTIFACTS)['CLAUDE_ARTIFACTS_DIR']).toBe(ARTIFACTS);

  });

  it('puts an absolute claudePath\'s folder first on PATH', () => {
    const claude = join(tmpdir(), 'tools', 'claude.exe');
    const env = codeModeEnvironment({ Path: 'C:/bin' }, LAUNCH, claude, ARTIFACTS);

    expect(env['Path']).toBe(`${join(tmpdir(), 'tools')}${delimiter}C:/bin`);
    expect(env['PATH']).toBeUndefined();
  });

  it('appends conversation rules that name only the tags the view reads and set no reply length or style', () => {
    expect(RULES.match(/\[[a-z]+\]/g)?.filter((tag, index, all) => all.indexOf(tag) === index)).toEqual(['[details]', '[state]', '[voice]']);
    expect(RULES).toContain('- `[details]`: before the part of a reply the operator can skip and still act correctly');
    expect(RULES).toContain('- `[state]`: at the end of a turn that changed where the work stands');
    // The view dims progress by its place, and text before a tool call reaches it, so no rule tags or explains either.
    expect(RULES).not.toMatch(/\[aside\]|thinking|between tool calls/);
    expect(RULES).not.toMatch(/\d+ words\b|\bsentences\b|short answer|don't paste/i);
    expect(PROMPT.endsWith(RULES)).toBe(true);
  });

  it('asks for a card only for a real decision, in a reply, in the shape the view draws, and leaves AskUserQuestion to the tool flag', () => {
    const cards = questionRules('task');

    expect(cards).toContain('Ask with a card only for a real decision between known alternatives that blocks or shapes your work.');
    expect(cards).toContain('Ask only in a reply, never in a file: at its end, before any `[state]`, at most four questions');
    // The shape the parser reads (packages/shared/src/conversation/questions.ts).
    expect(cards).toContain('[questions]\n  1. **New sources.**');
    expect(cards).toContain('{#source-registered}');
    expect(cards).toContain("- A) Register on save (recommended) — keeps today's behavior");
    expect(cards).toContain('End each question\'s line with `{#slug}`');
    expect(cards).toContain('Add "Select all that apply." when several options can go together.');
    expect(cards).toContain('with a line `[withdraw: <slug>]`');
    expect(`${cards}\n${RULES}`).not.toContain('AskUserQuestion');
  });

  it('gives a child no card rules: its prompt says to ask in the reply its parent gets', () => {
    const child = codeModePrompt(sessionContract('c1', 'R', ['stage', 'link'], reportTools(), 'child'), ARTIFACTS);
    const task = codeModePrompt(sessionContract('s1', 'R', ['stage'], reportTools(), 'task'), ARTIFACTS);

    expect(child).toContain('When you need a decision, end your turn with the question in your reply, not with your harness\'s question tool; your reply goes to the session that started you');
    for (const marker of ['{#', '[withdraw', '[answers]', 'a card']) expect(child).not.toContain(marker);
    expect(task).toContain(questionRules('task'));
  });

  it('adds the dictation section: what [voice] means and when not to act on it', () => {
    expect(RULES.indexOf('## Dictated messages\n')).toBeLessThan(RULES.indexOf('## Artifacts'));
    expect(RULES).toContain("When one clearly isn't addressed to you, don't act on it and reply in one line that you ignored it; never act on such a message alone when the action would be hard to undo.");
  });

  it('explains how to list an artifact and where to write it, naming the folder and its variable, and no file name pattern or front matter', () => {
    expect(RULES).toMatch(/\n\n## Artifacts\n/);
    expect(RULES).toContain('list it with a line `[artifact: <path> | title: <title>]` in the reply that presents it');
    expect(RULES).toContain(`in this session's artifact folder, \`${ARTIFACTS}\` (\`$CLAUDE_ARTIFACTS_DIR\`), in a folder named for the skill that asked for it, or \`chat\``);
    expect(RULES).toContain('a ```mermaid block as a diagram');
    expect(RULES).not.toMatch(/<word>|-<slug>|front matter|no spaces/);
    expect(RULES).toContain("The `w<ID>` folders beside it hold other work items' files, which you may read but not change.");
  });
  it('makes the artifact folder with a .gitignore that ignores everything in it, and keeps one the session changed', () => {
    const root = mkdtempSync(join(tmpdir(), 'artifacts-'));
    const dir = join(root, '.wip', 'artifacts', 'w3');

    try {
      makeArtifactsDir(dir);
      expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('*\n');
      writeFileSync(join(dir, '.gitignore'), '*\n!keep\n');
      makeArtifactsDir(dir);
      expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('*\n!keep\n');
      // A folder that cannot be made, under a file, fails nothing.
      writeFileSync(join(root, 'file'), '');
      expect(() => makeArtifactsDir(join(root, 'file', 'w4'))).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('overrides the gateway and credentials in --settings, so user settings cannot restore them, and starts in Focus view in the classic renderer', () => {
    expect(codeModeSettings()).toBe(SETTINGS);
  });

  it("appends only the panel's Code References and Focus view sections", () => {
    expect(PANEL_PROMPT.match(/^## .*$/gm)).toEqual(['## Code References in Text', '## Focus view in this editor']);
    expect(PANEL_PROMPT).toContain('DO NOT USE backtickets ` or HTML tags');
    expect(PANEL_PROMPT).toMatch(/^## Code References in Text\n[\s\S]*the user's workspace\.\n\n## Focus view in this editor\nWhen a section titled "Focus mode" appears earlier in this prompt, the user still sees every text message you write[\s\S]*so put everything it needs there\.$/);
  });

  it('tells the session to write updates and a final reply that stands on its own, which the Focus view section does not contradict', () => {
    expect(RULES).toContain('When you move to a new step of the work, such as from reading code to editing it or running tests, write a one-line update on what you found or what you do next. Make your final reply stand on its own, with the results, decisions and what the operator must do: earlier updates can fold away, and a session that started you gets only your final reply.');
    expect(PROMPT.indexOf(RULES)).toBeGreaterThan(PROMPT.indexOf('## Focus view in this editor'));
    expect(PANEL_PROMPT).toContain("that section's guidance not to narrate between tool calls does not apply");
    expect(PANEL_PROMPT).not.toMatch(/Do not repeat|recap|brief closing note/);
  });

  it('adds a link section after the contract and the panel\'s, so relative link targets start with./ and the terminal makes them clickable', () => {
    expect(PROMPT).toBe(`C\n\n${PANEL_PROMPT}\n\n${LINK_PROMPT}\n\n${RULES}`);
    expect(LINK_PROMPT).toMatch(/^## Links in this terminal\nStart each relative file link target with "\.\/", as in \[filename\.ts:42\]\(\.\/src\/filename\.ts#L42\), so VS Code's terminal makes it clickable\.$/);
  });

  it('starts with the session ID, permission mode, name, model, contract, AskUserQuestion turned off and settings, and the prompt as one last argument', () => {
    const action = { permissionMode: 'auto', name: 'Volant Code · #12', model: 'haiku', contract: 'C', prompt: '/fix the bug\nnow', artifacts: ARTIFACTS } as const;

    expect(codeModeStartArgs(action, NATIVE)).toEqual(['--session-id', NATIVE, '--permission-mode', 'auto', '-n', 'Volant Code · #12', '--model', 'haiku', '--append-system-prompt', PROMPT, '--disallowedTools', 'AskUserQuestion', '--settings', W12_SETTINGS, '/fix the bug\nnow']);
    expect(codeModeStartArgs({ ...action, model: null }, NATIVE)).not.toContain('--model');
    // An empty prompt is left out, so the session waits for the first message.
    expect(codeModeStartArgs({ ...action, prompt: '' }, NATIVE).at(-1)).toBe(W12_SETTINGS);
  });

  it('resumes with no prompt and no model, keeping the permission mode and settings, and appends the contract and the rules as a start does, so a resumed process has them once', () => {
    // Without --model, `claude -p --resume` ran on the session's own model (live check, Claude Code 2.1.345, 2026-12-10); the interactive resume is assumed to match.
    expect(codeModeResumeArgs(NATIVE, 'auto', 'C', ARTIFACTS)).toEqual(['--resume', NATIVE, '--permission-mode', 'auto', '--append-system-prompt', PROMPT, '--disallowedTools', 'AskUserQuestion', '--settings', W12_SETTINGS]);
  });

  it("resumes a session that ran without Code Mode without Code Mode's settings, still without AskUserQuestion", () => {
    expect(codeModeResumeArgs(NATIVE, 'auto', 'C', ARTIFACTS, false)).toEqual(['--resume', NATIVE, '--permission-mode', 'auto', '--append-system-prompt', PROMPT, '--disallowedTools', 'AskUserQuestion', '--settings', `{${READS('w12')}"viewMode":"focus","tui":"default","disableAgentView":true}`]);
  });

  it('starts and resumes with the effort the session launched with, and none for the model default', () => {
    const start = codeModeStartArgs({ permissionMode: 'auto', name: '', model: 'opus', effort: 'xhigh', contract: 'C', prompt: '', artifacts: ARTIFACTS }, NATIVE);

    expect(start.slice(start.indexOf('--model'), start.indexOf('--model') + 4)).toEqual(['--model', 'opus', '--effort', 'xhigh']);
    expect(codeModeStartArgs({ permissionMode: 'auto', name: '', model: null, effort: null, contract: 'C', prompt: '', artifacts: ARTIFACTS }, NATIVE)).not.toContain('--effort');
    expect(codeModeResumeArgs(NATIVE, 'auto', 'C', ARTIFACTS, true, 'low').slice(0, 6)).toEqual(['--resume', NATIVE, '--permission-mode', 'auto', '--effort', 'low']);
  });

  it('resumes with the model the session recorded, since a switch does not survive --resume, and none for a session an older build left to Claude', () => {
    expect(codeModeResumeArgs(NATIVE, 'auto', 'C', ARTIFACTS, true, 'low', 'claude-sonnet-5-5').slice(0, 8)).toEqual(['--resume', NATIVE, '--permission-mode', 'auto', '--model', 'claude-sonnet-5-5', '--effort', 'low']);
    expect(resumeModel({ launched: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5');
    expect(resumeModel({ launched: null })).toBeNull();
  });

});

describe('codeModeEvidence', () => {
  it('reads the is-on line from a recorded start', () => {
    expect(codeModeEvidence(ON.head)).toEqual({ on: true });
  });

  it("reads Claude's reason from a recorded start without Code Mode, across the line wrap", () => {
    expect(codeModeEvidence(OFF.head)).toEqual({
      off: "Code Mode (experimental) isn't available: it needs settings that Claude Code downloads from Anthropic, and this session doesn't download them (DISABLE_TELEMETRY, DO_NOT_TRACK, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC or CLAUDE_CODE_DISABLE_FEATURE_FLAGS turns that off). Starting with the ordinary tools.",
    });
  });

  it('stops at the refusal when the screen continues with unrelated output', () => {
    const refusal = "Code Mode (experimental) isn't available: telemetry disabled. Starting with the ordinary tools.";
    const output = refusal + '\n' + 'unrelated output '.repeat(100);
    expect(codeModeEvidence(output)).toEqual({ off: refusal });
  });

  it('reads nothing from a dialog before the start, which shows a start prompt', () => {
    expect(codeModeEvidence(TRUST.head)).toBeNull();
    expect(showsStartPrompt(TRUST.text)).toBe(true);
    expect(showsStartPrompt(ON.text)).toBe(false);
  });

  it('reads cursor moves as the spaces they skip, and takes the first of the two lines when output quotes the other later', () => {
    expect(codeModeEvidence('Code\u001b[1CMode (experimental)\u001b[2Cis on')).toEqual({ on: true });
    expect(codeModeEvidence(`${ON.head}\r\n● Quoting: Code Mode (experimental) isn't available: x`)).toEqual({ on: true });
  });

  it('reads the Linux banner and refusal with absolute column moves', () => {
    expect(codeModeEvidence(fixture('linux-on').head)).toEqual({ on: true });
    expect(codeModeEvidence("Code\u001b[8GMode\u001b[13G(experimental)\u001b[28Gisn't\u001b[34Gavailable: telemetry disabled. Starting with the ordinary tools.")).toEqual({ off: "Code Mode (experimental) isn't available: telemetry disabled. Starting with the ordinary tools." });
  });

  it('reads the refusal without the warning sign and split by escape sequences', () => {
    expect(codeModeEvidence("\u001b[33mCode Mode (experimental) isn't\u001b[0m\r\n available: for now it only works directly")).toEqual({ off: "Code Mode (experimental) isn't available: for now it only works directly" });
  });
});

/** How the holder client fails a request at its deadline (`HolderClient`), which the runner relies on instead of a wait of its own. */
const UNANSWERED = 'The terminal host did not answer the request (list) within 5 seconds. The terminal host may still have done what was asked.';

/**
 * A holder whose answers the test sets; it fails on a call it was not set up for. A fake, not a stub: a spawn adds to the list and a kill ends
 * the entry, as the holder's do, since the runner reads the list back after each.
 */
class FakeHolder implements HolderAccess {
  spawned: SpawnRequest[] = [];
  killed: string[] = [];
  /** The launch each kill was for, so a kill never ends a later launch. */
  killLaunches: Array<string | undefined> = [];
  screens = new Map<string, { head: string; text: string }>();
  entries: SessionEntry[] = [];
  failSpawn: string | null = null;
  failKill: string | null = null;

  spawn(request: SpawnRequest): Promise<{ session: string; pid: number }> {
    if (this.failSpawn !== null) {
      return Promise.reject(new Error(this.failSpawn));
    }

    this.spawned.push(request);
    this.entries.push(entry(request.session));

    return Promise.resolve({ session: request.session, pid: 100 });
  }

  list(): Promise<SessionEntry[]> {
    return Promise.resolve(this.entries);
  }

  kill(session: string, launch?: string): Promise<number | null> {
    this.killLaunches.push(launch);

    if (this.failKill !== null) {
      return Promise.reject(new Error(this.failKill));
    }

    const found = this.entries.find((one) => one.session === session && one.exitedAt === null);

    if (found === undefined) {
      return Promise.reject(new Error(`No session ${session} is held.`));
    }

    this.killed.push(session);
    found.exitedAt = 1;
    found.exitCode = 1;

    return Promise.resolve(1);
  }

  readonly pipes = PIPELESS.pipes;
  readonly writePipe = PIPELESS.writePipe;
  readonly ack = PIPELESS.ack;
  readonly tail = PIPELESS.tail;

  screen(session: string): Promise<{ head: string; text: string }> {
    const screen = this.screens.get(session);

    return screen === undefined ? Promise.reject(new Error(`No screen for ${session}`)) : Promise.resolve(screen);
  }
}

function entry(session: string, exited = false): SessionEntry {
  return { session, label: 'l', pid: 100, cwd: 'D:/work', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? 5 : null, exitCode: exited ? 3 : null, clients: 0, memoryBytes: null, owner: null, starting: false };
}

const ACTION: StartAction = {
  sessionId: 'vc-1',
  workItemId: 1,
  kind: 'task',
  harness: 'claude',
  cwd: 'D:/work',
  prompt: 'Do it',
  contract: 'Contract',
  name: 'Volant Code · #1',
  permissionMode: 'auto',
  model: 'haiku',
  effort: null,
  speed: null,
  mode: 'terminal',
  nativeSessionId: NATIVE,
  launchId: LAUNCH,
};

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'vc-1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: NATIVE, shortId: NATIVE.slice(0, 8), cwd: 'D:/work', state: 'running', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: heldRecord(true), launchId: LAUNCH, ...overrides,
  };
}

let volantFolder: string;
let clock: number;
let holder: FakeHolder;
let lookup: HolderLookup;
let onSleep: ((now: number) => void) | null;
let roster: Array<{ sessionId: string; pid?: number }>;
let made: string[];
/** Each credential issued, as `session expected→pending`. */
let issued: string[];

function marker(sessionId: string, fields: Record<string, unknown>): void {
  mkdirSync(join(volantFolder, 'activity'), { recursive: true });
  writeFileSync(join(volantFolder, 'activity', `${sessionId}.json`), JSON.stringify({ v: 1, sessionId, at: clock, notificationType: null, source: null, toolName: null, cwd: null, promptTool: null, backgroundTasks: 0, backgroundTypes: [], error: null, errorMessage: null, ...fields }));
}

function runner(extra: Partial<CodeModeRunnerDeps> = {}): CodeModeRunner {
  return new CodeModeRunner({
    launch: () => ({ file: 'claude', args: [], program: 'claude' }),
    volantFolder,
    holder: () => Promise.resolve(lookup),
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      onSleep?.(clock);

      return Promise.resolve();
    },
    newId: () => 'new-id',
    roster: () => Promise.resolve(roster),
    environment: { PATH: 'C:/bin' },
    platform: 'linux',
    makeArtifactsDir: (dir) => made.push(dir),
    artifactsDir: (cwd, workItemId) => artifactsDir(cwd, workItemId, '.wip/artifacts', 'D:/home/.volant'),
    credentials: { issue: (sessionId, expected, pending) => (issued.push(`${sessionId} ${expected}→${pending}`), `vsc_${pending}`) },
    ...extra,
  });
}

beforeEach(() => {
  volantFolder = mkdtempSync(join(tmpdir(), 'code-mode-'));
  clock = 1_000;
  holder = new FakeHolder();
  lookup = { holder };
  onSleep = null;
  roster = [];
  made = [];
  issued = [];
});

afterEach(() => {
  rmSync(volantFolder, { recursive: true, force: true });
});

describe('CodeModeRunner.start', () => {
  it('spawns claude in the holder and starts once the output shows Code Mode on and a marker of the launch exists', async () => {
    holder.screens.set('vc-1', { head: '', text: '' });
    onSleep = (now) => {
      if (now >= 3_000) {
        holder.screens.set('vc-1', ON);
        marker(NATIVE, { event: 'UserPromptSubmit', launch: LAUNCH });
      }
    };

    expect(await runner({ workItemKey: (id) => (id === 1 ? 'gh 1' : null) }).start(ACTION)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH });
    expect(holder.spawned).toEqual([
      {
        session: 'vc-1',
        label: `Volant Code · #1 ${NATIVE}`,
        owner: { session: 'vc-1', workItemId: 1, key: 'gh 1', nativeSessionId: NATIVE, role: 'agent', launch: LAUNCH },
        file: 'claude',
        args: codeModeStartArgs({ ...ACTION, artifacts: W1 }, NATIVE),
        cwd: 'D:/work',
        env: { PATH: 'C:/bin', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1', ANTHROPIC_BASE_URL: 'https://api.anthropic.com', TERM: 'xterm-256color', VOLANT_LAUNCH: LAUNCH, CLAUDE_ARTIFACTS_DIR: join('D:/work', '.wip', 'artifacts', 'w1'), VOLANT_SESSION_TOKEN: `vsc_${LAUNCH}` },
        cols: 120,
        rows: 40,
      },
    ]);
    // A start's launch is stored before its spawn, so it is both the launch the credential is issued against and the one it is for.
    expect(issued).toEqual([`vc-1 ${LAUNCH}→${LAUNCH}`]);
    expect(made).toEqual([join('D:/work', '.wip', 'artifacts', 'w1')]);
    expect(holder.killed).toEqual([]);
  });

  it('starts and resumes a terminal leg with its own tool hook entries in --settings, beside the global ones, and creates its tools log', async () => {
    const hooks = toolHookSettings('C:/node/node.exe', `${volantFolder.replaceAll('\\', '/')}/hook.mjs`);
    const settingsOf = (args: readonly string[]) => JSON.parse(args[args.indexOf('--settings') + 1]!) as Record<string, unknown>;

    holder.screens.set('vc-1', ON);
    marker(NATIVE, { event: 'UserPromptSubmit', launch: LAUNCH });
    await runner({ nodePath: () => 'C:/node/node.exe' }).start(ACTION);
    await runner({ nodePath: () => 'C:/node/node.exe' }).resumeHeld(session(), 'auto', 'label', 'l2', 'C');
    await runner({ nodePath: () => 'C:/node/node.exe' }).resumeHeld(session({ harnessRecord: heldRecord(false) }), 'auto', 'label', 'l3', 'C');

    expect(holder.spawned[0]!.args).toEqual(codeModeStartArgs({ ...ACTION, artifacts: W1 }, NATIVE, true, hooks));
    expect(holder.spawned[1]!.args).toEqual(codeModeResumeArgs(NATIVE, 'auto', 'C', W1, true, null, null, hooks));
    expect(holder.spawned.map((one) => settingsOf(one.args)['hooks'])).toEqual([hooks, hooks, hooks]);
    expect(settingsOf(holder.spawned[0]!.args)).toMatchObject({ viewMode: 'focus', env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } });
    expect(hooks['PreToolUse']).toEqual([{ matcher: '*', hooks: [{ type: 'command', command: 'C:/node/node.exe', args: [`${volantFolder.replaceAll('\\', '/')}/hook.mjs`, 'tools'], async: true, timeout: 5 }] }]);
    expect(Object.keys(hooks)).toEqual(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'PostToolBatch', 'UserPromptSubmit', 'Stop', 'StopFailure']);
    expect([LAUNCH, 'l2', 'l3'].map((launch) => existsSync(toolsLogPath(volantFolder, launch)))).toEqual([true, true, true]);
  });

  it('gives a structured leg no tool hook entries, since its stream shows its calls', () => {
    const settings = structuredStartArgs({ kind: 'task', permissionMode: 'auto', name: '', model: null, contract: 'C', artifacts: ARTIFACTS }, NATIVE, true);

    expect(JSON.parse(settings.at(-1)!)).not.toHaveProperty('hooks');
    expect(JSON.parse(structuredResumeArgs('task', NATIVE, 'auto', 'C', ARTIFACTS, true).at(-1)!)).not.toHaveProperty('hooks');
  });

  it("fails with Claude's reason and ends the process when Claude starts without Code Mode", async () => {
    holder.screens.set('vc-1', OFF);

    const result = await runner().start(ACTION);

    expect(result).toEqual({ error: expect.stringMatching(/^Code Mode \(experimental\) isn't available: it needs settings/) as unknown });
    expect(holder.killed).toEqual(['vc-1']);
    expect(holder.killLaunches).toEqual([LAUNCH]);
  });

  it('fails a start whose marker arrives without the is-on line, after one more look', async () => {
    holder.screens.set('vc-1', { head: 'Claude Code v2.1.327\r\n', text: '' });
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH });

    expect(await runner().start(ACTION)).toEqual({ error: 'Claude started the session without Code Mode: its output has no "Code Mode (experimental) is on" line.' });
    expect(clock).toBe(2_000);
    expect(holder.killed).toEqual(['vc-1']);
  });

  it('starts a session without Code Mode on its launch\'s first marker, with neither Code Mode nor the direct API, and ignores a Code Mode line', async () => {
    const regular: StartAction = { ...ACTION, harnessRecord: heldRecord(false) };

    holder.screens.set('vc-1', { head: 'Claude Code v2.1.330\r\n', text: '' });
    onSleep = (now) => {
      if (now >= 3_000) {
        marker(NATIVE, { event: 'UserPromptSubmit', launch: LAUNCH });
      }
    };

    expect(await runner({ environment: { PATH: 'C:/bin', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1', ANTHROPIC_AUTH_TOKEN: 'token' } }).start(regular)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH });
    expect(clock).toBe(3_000);
    expect(holder.spawned[0]!.args).toEqual(codeModeStartArgs({ ...regular, artifacts: W1 }, NATIVE, false));
    expect(holder.spawned[0]!.args[holder.spawned[0]!.args.indexOf('--settings') + 1]).toBe(codeModeSettings(false, true, null, W1));
    expect(holder.spawned[0]!.env).toEqual({ PATH: 'C:/bin', ANTHROPIC_AUTH_TOKEN: 'token', TERM: 'xterm-256color', VOLANT_LAUNCH: LAUNCH, CLAUDE_ARTIFACTS_DIR: join('D:/work', '.wip', 'artifacts', 'w1'), VOLANT_SESSION_TOKEN: `vsc_${LAUNCH}` });
    expect(holder.killed).toEqual([]);

    // A refusal line means nothing to a session that never asked for Code Mode.
    holder = new FakeHolder();
    lookup = { holder };
    holder.screens.set('vc-1', OFF);
    expect(await runner().start(regular)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH });
    expect(holder.killed).toEqual([]);
  });

  it('ignores a marker of an older launch or another session, and starts waiting on a prompt after the start-prompt wait', async () => {
    holder.screens.set('vc-1', { head: ON.head, text: '' });
    marker(NATIVE, { event: 'Stop', launch: 'older' });
    marker('other', { event: 'Stop', launch: LAUNCH });

    expect(await runner().start(ACTION)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH, startPrompt: START_PROMPT });
    expect(clock).toBe(21_000);
  });

  it('starts waiting on a prompt at once when a dialog shows, such as folder trust', async () => {
    holder.screens.set('vc-1', TRUST);

    expect(await runner().start(ACTION)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH, startPrompt: START_PROMPT });
    expect(clock).toBe(1_000);
  });

  it("fails a process that exits before the session starts with the screen's last lines", async () => {
    holder.screens.set('vc-1', { head: '', text: 'Claude Code v2.1.327\n\nError: something broke\n\n' });
    holder.spawn = (request) => {
      holder.spawned.push(request);
      holder.entries.push(entry(request.session, true));

      return Promise.resolve({ session: request.session, pid: 100 });
    };

    expect(await runner().start(ACTION)).toEqual({ error: 'Claude exited with code 3 before the session started: Claude Code v2.1.327\nError: something broke' });
  });

  it('looks again after a holder read fails, and ends the process when the deadline passes without an answer', async () => {
    let reads = 0;

    holder.screen = () => (++reads <= 2 ? Promise.reject(new Error('The terminal host closed the connection.')) : Promise.resolve(TRUST));
    expect(await runner().start(ACTION)).toMatchObject({ startPrompt: START_PROMPT });
    expect(reads).toBe(3);

    holder.screen = () => Promise.reject(new Error('The terminal host closed the connection.'));
    holder.entries = [];
    clock = 1_000;
    expect(await runner().start(ACTION)).toEqual({ error: 'The session did not start within 60 seconds: The terminal host closed the connection.' });
    expect(holder.killed).toEqual(['vc-1']);
  });

  it("keeps a start unconfirmed at once when the holder's connection has closed, rather than looking until the start deadline", async () => {
    let reads = 0;

    // The client refuses every request on a closed connection without sending it, as when the holder is stopped while a session starts.
    holder.list = () => {
      reads += 1;
      return Promise.reject(new HolderError('The terminal host closed the connection.', false, true));
    };

    expect(await runner().start(ACTION)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH, pending: 'The terminal host did not confirm that the session started: The terminal host closed the connection.' });
    expect([reads, clock]).toEqual([1, 1_000]);
  });

  it('counts a holder request the client gave up on at its deadline as failed, and ends the process at the start deadline', async () => {
    holder.screen = () => Promise.reject(new HolderError(UNANSWERED));

    expect(await runner().start(ACTION)).toEqual({ error: `The session did not start within 60 seconds: ${UNANSWERED}` });
    expect(holder.killed).toEqual(['vc-1']);
  });

  it('says so when ending a refused start fails too', async () => {
    holder.screens.set('vc-1', OFF);
    holder.failKill = 'Access is denied.';

    expect(await runner().start(ACTION)).toEqual({ error: expect.stringMatching(/Starting with the ordinary tools\. The process could not be ended either: Access is denied\.$/) as unknown });
  });

  it('fails with the reason when the holder cannot start or refuses the spawn', async () => {
    lookup = { error: 'The terminal host did not write its record within 10 seconds; see C:/h/holder.log.' };
    expect(await runner().start(ACTION)).toEqual({ error: 'The terminal host did not write its record within 10 seconds; see C:/h/holder.log.' });

    lookup = { holder };
    holder.failSpawn = 'claude could not be started: File not found';
    expect(await runner().start(ACTION)).toEqual({ error: 'claude could not be started: File not found' });
  });

  it('fails a start the holder refused, but keeps one whose spawn answer was lost unconfirmed, since the process may run', async () => {
    holder.spawn = () => Promise.reject(new HolderError('A session vc-1 is already held.', true));
    expect(await runner().start(ACTION)).toEqual({ error: 'A session vc-1 is already held.' });

    holder.spawn = (request) => {
      holder.entries.push(entry(request.session));
      return Promise.reject(new HolderError('The connection to the terminal host closed.'));
    };
    expect(await runner().start(ACTION)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH, pending: 'The terminal host did not confirm that the session started: The connection to the terminal host closed.' });

    // A spawn the client never sent, as on a connection already closed, started nothing.
    holder.spawn = () => Promise.reject(new HolderError('The terminal host closed the connection.', false, true));
    expect(await runner().start(ACTION)).toEqual({ error: 'The terminal host closed the connection.' });
  });

  it('keeps a start unconfirmed when its check throws after the spawn', async () => {
    holder.screens.set('vc-1', { head: '', text: '' });
    const failing = runner({ sleep: () => Promise.reject(new Error('The timer was canceled.')) });

    expect(await failing.start(ACTION)).toEqual({ shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE, launchId: LAUNCH, pending: 'The terminal host did not confirm that the session started: The timer was canceled.' });
    expect(holder.spawned).toHaveLength(1);
  });

  it('names a missing bare executable from the Linux terminal exit', async () => {
    holder.screens.set('vc-1', { head: '', text: 'execvp(3) failed.: No such file or directory' });
    holder.spawn = async request => {
      holder.entries.push({ ...entry(request.session, true), cwd: volantFolder });
      return { session: request.session, pid: 100 };
    };
    expect(await runner({ launch: () => ({ file: 'missing-claude', args: [], program: 'missing-claude' }) }).start(ACTION)).toEqual({ error: 'Claude Code was not found. Install Claude Code, or set its path in Settings.' });
  });

  it('names an absolute missing executable before asking the holder to spawn', async () => {
    const missing = join(volantFolder, 'missing', 'claude');
    expect(await runner({ launch: () => ({ file: missing, args: [], program: missing }) }).start(ACTION)).toEqual({ error: 'Claude Code was not found. Install Claude Code, or set its path in Settings.', missing: true });
  });

  it('generates the session ID and launch when the action names none', async () => {
    holder.screens.set('vc-1', ON);
    marker('new-id', { event: 'UserPromptSubmit', launch: 'new-id' });

    const { nativeSessionId: _native, launchId: _launch, ...action } = ACTION;

    expect(await runner().start(action)).toEqual({ shortId: 'new-id', nativeSessionId: 'new-id', launchId: 'new-id' });
  });
});

describe('CodeModeRunner.observe', () => {
  it('lists held sessions with the state of their own launch\'s marker, and leaves out exited and unheld ones', async () => {
    holder.entries = [entry('vc-1'), entry('vc-2', true)];
    marker(NATIVE, { event: 'Stop', launch: LAUNCH });

    expect(await runner().observe([session(), session({ id: 'vc-2' }), session({ id: 'vc-3' })])).toEqual({ sessions: [{ sessionId: 'vc-1', state: 'idle', detail: null }], identities: [], idle: [], idleSince: { 'vc-1': 1_000 }, unobserved: [] });
  });

  it('keeps the last state when no marker of the launch exists, and reads a promptless resume as idle', async () => {
    holder.entries = [entry('vc-1')];
    marker(NATIVE, { event: 'Stop', launch: 'older' });

    expect(await runner().observe([session({ state: 'waiting', stateDetail: PERMISSION_PROMPT })])).toMatchObject({ sessions: [{ state: 'waiting', detail: PERMISSION_PROMPT }] });

    marker(NATIVE, { event: 'SessionStart', source: 'resume', launch: LAUNCH });
    expect(await runner().observe([session()])).toMatchObject({ sessions: [{ state: 'idle', detail: null }] });
  });

  it('reads a fresh start as running and leaves the state as it was after a compaction', async () => {
    holder.entries = [entry('vc-1')];
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH });
    expect(await runner().observe([session({ state: 'starting' })])).toMatchObject({ sessions: [{ state: 'running' }] });

    marker(NATIVE, { event: 'SessionStart', source: 'compact', launch: LAUNCH });
    expect(await runner().observe([session({ state: 'idle' })])).toMatchObject({ sessions: [{ state: 'idle' }] });
  });

  it('takes no resumed ID as a change while the session\'s own marker remains, as for a nested claude -p --resume', async () => {
    holder.entries = [entry('vc-1')];
    marker(NATIVE, { event: 'PostToolBatch', launch: LAUNCH });
    marker('resumed-elsewhere', { event: 'SessionStart', source: 'resume', launch: LAUNCH, startSource: 'resume' });

    expect(await runner().observe([session()])).toMatchObject({ identities: [] });
  });

  it('keeps a session waiting on its start prompt when its screen cannot be read', async () => {
    holder.entries = [entry('vc-1')];
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH });

    expect(await runner().observe([session({ state: 'waiting', stateDetail: START_PROMPT })])).toMatchObject({ sessions: [{ state: 'waiting', detail: START_PROMPT }] });
    expect(holder.killed).toEqual([]);
  });

  it('reports an ID change in the terminal as a fork, but not a nested claude -p run', async () => {
    holder.entries = [entry('vc-1')];
    marker('nested', { event: 'Stop', launch: LAUNCH, startSource: null });

    expect(await runner().observe([session()])).toMatchObject({ identities: [] });

    marker('cleared-id', { event: 'UserPromptSubmit', launch: LAUNCH, startSource: 'clear' });
    // Not followed until the roster lists the held process with the new ID.
    expect(await runner().observe([session()])).toMatchObject({ identities: [] });

    roster = [{ sessionId: 'cleared-id', pid: 100 }];
    expect((await runner().observe([session()]) as { identities: unknown[] }).identities).toEqual([{ sessionId: 'vc-1', nativeSessionId: 'cleared-id', shortId: 'cleared-', state: 'running', detail: null }]);
  });

  it('follows the ID the roster lists for the held process when a nested resumed run left a marker too', async () => {
    holder.entries = [entry('vc-1')];
    marker('nested-resumed', { event: 'Stop', launch: LAUNCH, startSource: 'resume' });
    marker('cleared-id', { event: 'SessionStart', source: 'clear', launch: LAUNCH, startSource: 'clear' });
    roster = [{ sessionId: 'nested-resumed' }, { sessionId: 'cleared-id', pid: 100 }];

    expect((await runner().observe([session()]) as { identities: Array<{ nativeSessionId: string }> }).identities.map((change) => change.nativeSessionId)).toEqual(['cleared-id']);
  });

  it('fails and ends a session that started on a prompt when its first marker comes without Code Mode', async () => {
    holder.entries = [entry('vc-1')];
    holder.screens.set('vc-1', { head: 'no banner', text: '' });
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH });

    expect(await runner().observe([session({ state: 'waiting', stateDetail: START_PROMPT })])).toMatchObject({ sessions: [{ state: 'failed', detail: expect.stringContaining('without Code Mode') as unknown }] });
    expect(holder.killed).toEqual(['vc-1']);

    holder.entries = [entry('vc-1')];
    holder.screens.set('vc-1', ON);
    expect(await runner().observe([session({ state: 'waiting', stateDetail: START_PROMPT })])).toMatchObject({ sessions: [{ state: 'running', detail: null }] });
  });

  it('takes the first marker of a session without Code Mode that started on a prompt as its state, without looking for Code Mode', async () => {
    holder.entries = [entry('vc-1')];
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH });

    expect(await runner().observe([session({ state: 'waiting', stateDetail: START_PROMPT, harnessRecord: heldRecord(false) })])).toMatchObject({ sessions: [{ state: 'running', detail: null }] });
    expect(holder.killed).toEqual([]);
  });

  it('reports a gone holder and a failed read apart', async () => {
    lookup = { gone: true };
    expect(await runner().observe([session()])).toEqual({ sessions: [], identities: [], gone: true, idle: [] });

    lookup = { error: 'The terminal host did not answer.' };
    expect(await runner().observe([session()])).toEqual({ error: 'The terminal host did not answer.' });

    lookup = { holder };
    holder.list = () => Promise.reject(new Error('The terminal host closed the connection.'));
    expect(await runner().observe([session()])).toEqual({ error: 'The terminal host closed the connection.' });
  });

  it('reports a holder that does not answer the list as a failed read, not an end', async () => {
    holder.list = () => Promise.reject(new HolderError(UNANSWERED));

    expect(await runner().observe([session()])).toEqual({ error: UNANSWERED });
    expect(await runner().reconcile([session({ state: 'starting' })])).toEqual([{ sessionId: 'vc-1', pending: 'The terminal host did not answer.' }]);
  });

  it('keeps a session waiting on its start prompt when the holder does not answer its screen read', async () => {
    holder.entries = [entry('vc-1')];
    holder.screen = () => Promise.reject(new HolderError(UNANSWERED));
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH });

    expect(await runner().observe([session({ state: 'waiting', stateDetail: START_PROMPT })])).toMatchObject({ sessions: [{ state: 'waiting', detail: START_PROMPT }] });
    expect(holder.killed).toEqual([]);
  });

  it('names held sessions with no terminal attached and no input or output for the idle limit', async () => {
    clock = CODE_MODE_IDLE_MS + 1_000;
    holder.entries = [
      { ...entry('vc-1'), lastOutputAt: clock - CODE_MODE_IDLE_MS },
      { ...entry('vc-2'), lastOutputAt: clock - CODE_MODE_IDLE_MS, clients: 1 },
      { ...entry('vc-3'), lastInputAt: clock - CODE_MODE_IDLE_MS + 1 },
      { ...entry('vc-4'), startedAt: clock - CODE_MODE_IDLE_MS + 1 },
    ];

    const observed = await runner().observe(['vc-1', 'vc-2', 'vc-3', 'vc-4'].map((id) => session({ id, state: 'idle' })));

    expect(observed).toMatchObject({ idle: ['vc-1'] });
  });

  it('measures a held session idle from its turn-end marker, not the output Claude repaints after it', async () => {
    clock = CODE_MODE_IDLE_MS + 10_000;
    marker(NATIVE, { event: 'Stop', launch: LAUNCH, at: 5_000 });
    // The update check's repaint, long after the turn ended.
    holder.entries = [{ ...entry('vc-1'), lastOutputAt: clock - 1_000 }];

    expect(await runner().observe([session({ state: 'idle' })])).toMatchObject({ idle: ['vc-1'], idleSince: { 'vc-1': 5_000 } });
  });

  it("measures a structured session idle from its turn end, not the pipe stamps of Volant Code's own `initialize`", async () => {
    clock = CODE_MODE_IDLE_MS + 10_000;
    holder.entries = [{ ...entry('vc-1'), lastInputAt: clock - 1_000, lastOutputAt: clock - 1_000 }];
    const structured = (patch: Partial<Session>) => session({ harnessRecord: heldRecord(false, 'structured'), ...patch });

    expect(await runner({ structuredQuiet: () => true }).observe([structured({ state: 'idle', stateAt: 5_000 })])).toMatchObject({ idle: ['vc-1'], idleSince: { 'vc-1': 5_000 } });
    // A running turn's output is activity.
    expect(await runner({ structuredQuiet: () => true }).observe([structured({ state: 'running', stateAt: 5_000 })])).toMatchObject({ idle: [], idleSince: { 'vc-1': clock - 1_000 } });
  });

  it('starts the idle time at a turn end the roster read finds, though the stored state is older', async () => {
    clock = CODE_MODE_IDLE_MS + 10_000;
    marker(NATIVE, { event: 'Stop', launch: LAUNCH, at: clock - 1_000 });
    holder.entries = [entry('vc-1')];

    expect(await runner().observe([session({ state: 'idle', stateAt: 0 })])).toMatchObject({ idle: [], idleSince: { 'vc-1': clock - 1_000 } });
  });

  it('counts input after the turn end, and a turn end only while it is the latest marker', async () => {
    clock = CODE_MODE_IDLE_MS + 10_000;
    marker(NATIVE, { event: 'Stop', launch: LAUNCH, at: 1_000 });
    holder.entries = [{ ...entry('vc-1'), lastInputAt: clock - 2_000 }];

    expect(await runner().observe([session({ state: 'idle' })])).toMatchObject({ idle: [], idleSince: { 'vc-1': clock - 2_000 } });

    // A failed turn is a turn end too.
    marker(NATIVE, { event: 'StopFailure', launch: LAUNCH, at: 1_000, error: 'rate_limit' });
    holder.entries = [{ ...entry('vc-1'), lastOutputAt: clock - 1_000 }];

    expect(await runner().observe([session({ state: 'failed' })])).toMatchObject({ idle: ['vc-1'] });
  });

  it('counts output when the latest marker is no turn end: a turn running, a compaction or another launch', async () => {
    clock = CODE_MODE_IDLE_MS + 10_000;
    holder.entries = [{ ...entry('vc-1'), lastOutputAt: clock - 1_000 }];

    for (const fields of [{ event: 'PostToolBatch', launch: LAUNCH }, { event: 'SessionStart', source: 'compact', launch: LAUNCH }, { event: 'Stop', launch: 'other-launch' }, { event: 'Stop', launch: LAUNCH, backgroundTasks: 1 }]) {
      marker(NATIVE, { ...fields, at: 1_000 });

      expect(await runner().observe([session({ state: 'idle' })])).toMatchObject({ idle: [], idleSince: { 'vc-1': clock - 1_000 } });
    }
  });

  it('names a session idle past the limit only after a turn end the flow applied', async () => {
    clock = CODE_MODE_IDLE_MS + 10_000;
    holder.entries = [{ ...entry('vc-1'), lastOutputAt: 1_000 }];
    marker(NATIVE, { event: 'PostToolBatch', launch: LAUNCH, at: 1_000 });

    expect(await runner().observe([session({ state: 'running' })])).toMatchObject({ sessions: [{ state: 'running' }], idle: [] });

    // A turn end this read finds waits for the flow to apply it, with any limit read after it.
    marker(NATIVE, { event: 'Stop', launch: LAUNCH, at: 1_000 });
    expect(await runner().observe([session({ state: 'running' })])).toMatchObject({ sessions: [{ state: 'idle' }], idle: [] });
    expect(await runner().observe([session({ state: 'idle' })])).toMatchObject({ idle: ['vc-1'] });
  });

  it('reads the terminals attached to a held session and its last input, none for an exited one or a gone holder, and fails a failed read', async () => {
    holder.entries = [{ ...entry('vc-1'), clients: 2 }, { ...entry('vc-2', true), clients: 1 }];

    holder.entries[0]!.lastInputAt = 900;
    holder.entries[0]!.lastOutputAt = 950;
    expect(await runner().heldActivity('vc-1')).toEqual({ clients: 2, lastInputAt: 900, lastOutputAt: 950 });
    expect(await runner().heldActivity('vc-2')).toEqual({ clients: 0, lastInputAt: null, lastOutputAt: null });
    lookup = { gone: true };
    expect(await runner().heldActivity('vc-1')).toEqual({ clients: 0, lastInputAt: null, lastOutputAt: null });
    lookup = { error: 'The terminal host runs but does not answer.' };
    expect(await runner().heldActivity('vc-1')).toEqual({ error: 'The terminal host runs but does not answer.' });
  });

  it('reads markers of its sessions\' own launches only', () => {
    marker(NATIVE, { event: 'PermissionRequest', toolName: 'Bash', launch: LAUNCH, at: 42 });
    marker('other', { event: 'Stop', launch: 'x' });

    expect([...runner().markers([session()])]).toEqual([[NATIVE, { at: 42, observed: { state: 'waiting', detail: PERMISSION_PROMPT } }]]);
    expect(runner().markers([session({ launchId: 'other' })]).size).toBe(0);

    marker(NATIVE, { event: 'SessionStart', source: 'compact', launch: LAUNCH, at: 43 });
    expect(runner().markers([session()]).get(NATIVE)).toEqual({ at: 43, observed: null, compacted: true });

    // Claude Code calls Manual `default`.
    marker(NATIVE, { event: 'Stop', launch: LAUNCH, at: 44, permissionMode: 'default' });
    expect(runner().markers([session()]).get(NATIVE)).toMatchObject({ permissionMode: 'manual' });
  });

  it('reads a running turn as ended once its transcript ends at an interruption written after the marker, as Esc fires no hook', () => {
    marker(NATIVE, { event: 'UserPromptSubmit', launch: LAUNCH, at: 42 });
    const read = (interruptedAt: number | null) => runner({ interruptedAt: () => interruptedAt }).markers([session()]).get(NATIVE)?.observed;

    expect(read(50)).toEqual({ state: 'idle', detail: null });
    expect(read(42)).toEqual({ state: 'idle', detail: null });
    // An interruption before the latest marker belongs to an earlier turn.
    expect(read(41)).toEqual({ state: 'running', detail: null });
    expect(read(null)).toEqual({ state: 'running', detail: null });

    // Only a running turn: a wait on a prompt is the prompt's to end.
    marker(NATIVE, { event: 'PermissionRequest', toolName: 'Bash', launch: LAUNCH, at: 60 });
    expect(read(70)).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
    // A prompt answered in the terminal leaves its marker, which the permission requests read as running; Esc then ends the tool call's turn.
    const answered = { state: () => ({ state: 'running' as const, detail: null }) };
    expect(runner({ interruptedAt: () => 70, permissions: answered }).markers([session()]).get(NATIVE)?.observed).toEqual({ state: 'idle', detail: null });
    expect(runner({ interruptedAt: () => 50, permissions: answered }).markers([session()]).get(NATIVE)?.observed).toEqual({ state: 'running', detail: null });
  });

  it("lets a terminal launch's permission requests decide the state its marker shows, for the marker read and the release guard alike", () => {
    marker(NATIVE, { event: 'PermissionRequest', toolName: 'Bash', launch: LAUNCH, at: 42 });
    const state = vi.fn(() => ({ state: 'idle' as const, detail: null }));

    expect(runner({ permissions: { state } }).markers([session()]).get(NATIVE)).toEqual({ at: 42, observed: { state: 'idle', detail: null } });
    expect(state).toHaveBeenCalledWith(expect.objectContaining({ id: session().id }), expect.objectContaining({ event: 'PermissionRequest', at: 42 }), { state: 'waiting', detail: PERMISSION_PROMPT });
  });
});

describe('CodeModeRunner stop, resume and reconcile', () => {
  it('stops by killing the session in the holder; an unheld session or a gone holder has stopped already', async () => {
    holder.entries = [entry('vc-1')];
    expect(await runner().stop({ sessionId: 'vc-1', shortId: null }, 'operator')).toBeNull();
    expect(holder.killed).toEqual(['vc-1']);
    expect(await runner().stop({ sessionId: 'vc-9', shortId: null }, 'operator')).toBeNull();

    holder.entries = [entry('vc-1')];
    holder.failKill = 'Session vc-1 did not exit within 15 seconds.';
    expect(await runner().stop({ sessionId: 'vc-1', shortId: null }, 'operator')).toEqual({ error: 'Session vc-1 did not exit within 15 seconds.' });

    lookup = { gone: true };
    expect(await runner().stop({ sessionId: 'vc-1', shortId: null }, 'operator')).toBeNull();
  });

  it('fails a stop while the holder runs the session under another launch than the stop names, and stops it once that program has exited', async () => {
    const target = { sessionId: 'vc-1', shortId: null, launchId: 'launch-1' };

    holder.entries = [{ ...entry('vc-1'), owner: { session: 'vc-1', workItemId: 1, key: null, nativeSessionId: NATIVE, role: 'agent', launch: 'launch-2' } }];
    // The holder's answer to a kill under a launch its program was not spawned for.
    holder.failKill = 'No session vc-1 is held under launch launch-1.';
    expect(await runner().stop(target, 'operator')).toEqual({ error: 'The terminal host runs session vc-1 under another launch than launch-1, so the session was not stopped.' });
    // Once the other launch's program has exited, nothing of the session runs.
    holder.entries[0]!.exitedAt = 5;
    expect(await runner().stop(target, 'operator')).toBeNull();
    // A list that fails leaves it unknown whether the program runs.
    holder.list = () => Promise.reject(new Error(UNANSWERED));
    expect(await runner().stop(target, 'operator')).toEqual({ error: UNANSWERED });
    expect(holder.killLaunches).toEqual(['launch-1', 'launch-1', 'launch-1']);
    expect(holder.killed).toEqual([]);
  });


  it('starts a promptless session that ended before its first message again under its session ID, on its recorded model, since it has no transcript to resume', async () => {
    const fresh = { name: 'volant · ad-hoc · adhoc 3' };

    expect(await runner({ transcriptExists: () => false }).resumeHeld(session({ launched: 'claude-haiku-5-5' }), 'auto', 'label', 'l2', 'C', fresh)).toEqual({ launchId: 'l2' });
    expect(holder.spawned[0]!.args).toEqual(codeModeStartArgs({ permissionMode: 'auto', name: fresh.name, model: 'claude-haiku-5-5', contract: 'C', prompt: '', artifacts: W1 }, NATIVE));
    expect(holder.spawned[0]!.args.at(-2)).toBe('--settings');

    // With a transcript, or for a session started with a prompt, it resumes.
    expect(await runner({ transcriptExists: () => true }).resumeHeld(session(), 'auto', 'label', 'l3', 'C', fresh)).toEqual({ launchId: 'l3' });
    expect(await runner({ transcriptExists: () => false }).resumeHeld(session(), 'auto', 'label', 'l4', 'C')).toEqual({ launchId: 'l4' });
    expect(holder.spawned.slice(1).map((one) => one.args[0])).toEqual(['--resume', '--resume']);

    // A session without Code Mode starts again without it.
    expect(await runner({ transcriptExists: () => false }).resumeHeld(session({ harnessRecord: heldRecord(false), launched: 'claude-haiku-5-5' }), 'auto', 'label', 'l5', 'C', fresh)).toEqual({ launchId: 'l5' });
    expect(holder.spawned[3]!.args).toEqual(codeModeStartArgs({ permissionMode: 'auto', name: fresh.name, model: 'claude-haiku-5-5', contract: 'C', prompt: '', artifacts: W1 }, NATIVE, false));
    expect(holder.spawned[3]!.env).not.toHaveProperty('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE');
  });

  it('reads a promptless start as idle and a prompted one as running', () => {
    marker(NATIVE, { event: 'SessionStart', source: 'startup', launch: LAUNCH, at: 44 });

    expect(runner().markers([session()]).get(NATIVE)?.observed).toEqual({ state: 'running', detail: null });
    expect(runner().markers([session({ promptless: true })]).get(NATIVE)?.observed).toEqual({ state: 'idle', detail: null });
  });

  it('resumes a session that ran without Code Mode without it, and one that ran in Code Mode with Code Mode', async () => {
    const artifacts = join('D:/work', '.wip', 'artifacts', 'w1');

    expect(await runner({ environment: { PATH: 'C:/bin', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } }).resumeHeld(session({ harnessRecord: heldRecord(false) }), 'auto', 'label', 'l1', 'C')).toEqual({ launchId: 'l1' });
    expect(holder.spawned[0]!.args).toEqual(codeModeResumeArgs(NATIVE, 'auto', 'C', artifacts, false));
    expect(holder.spawned[0]!.env).not.toHaveProperty('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE');
    expect(holder.spawned[0]!.env).not.toHaveProperty('ANTHROPIC_BASE_URL');

    expect(await runner().resumeHeld(session({ harnessRecord: heldRecord(true) }), 'auto', 'label', 'l2', 'C')).toEqual({ launchId: 'l2' });
    expect(holder.spawned[1]!.args).toEqual(codeModeResumeArgs(NATIVE, 'auto', 'C', artifacts));
    expect(holder.spawned[1]!.env).toMatchObject({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1', ANTHROPIC_BASE_URL: 'https://api.anthropic.com' });
  });

  it('resumes an ended session in the holder with a new launch and no prompt', async () => {
    expect(await runner().resumeHeld(session(), 'auto', 'label', undefined, 'C')).toEqual({ launchId: 'new-id' });
    expect(holder.spawned[0]).toMatchObject({ session: 'vc-1', label: 'label', owner: { session: 'vc-1', workItemId: 1, key: null, nativeSessionId: NATIVE, role: 'agent' }, args: codeModeResumeArgs(NATIVE, 'auto', 'C', join('D:/work', '.wip', 'artifacts', 'w1')), env: { VOLANT_LAUNCH: 'new-id', CLAUDE_ARTIFACTS_DIR: join('D:/work', '.wip', 'artifacts', 'w1') } });
    expect(made).toEqual([join('D:/work', '.wip', 'artifacts', 'w1')]);
    expect(await runner().resumeHeld(session({ nativeSessionId: null }), 'auto', 'label', undefined, 'C')).toEqual({ error: 'The session never started, so the session cannot be resumed.' });
  });

  it('issues each spawn its own credential against the launch stored now, passes no inherited one, and spawns nothing when the session moved on', async () => {
    expect(await runner({ environment: { PATH: 'C:/bin', VOLANT_SESSION_TOKEN: 'vsc_inherited' } }).resumeHeld(session({ launchId: 'stored' }), 'auto', 'label', 'l2', 'C')).toEqual({ launchId: 'l2' });
    expect(await runner().resumeHeld(session({ launchId: 'l2' }), 'auto', 'label', 'l3', 'C')).toEqual({ launchId: 'l3' });
    expect(issued).toEqual(['vc-1 stored→l2', 'vc-1 l2→l3']);
    expect(holder.spawned.map((one) => one.env['VOLANT_SESSION_TOKEN'])).toEqual(['vsc_l2', 'vsc_l3']);

    expect(await runner({ credentials: { issue: () => null } }).resumeHeld(session(), 'auto', 'label', 'l4', 'C')).toEqual({ error: 'The session changed while it started. Try again.' });
    expect(holder.spawned).toHaveLength(2);
  });

  it('resumes unconfirmed when the spawn answer was lost, since the process may run, and fails a refused or unsent spawn', async () => {
    holder.spawn = () => Promise.reject(new HolderError('The terminal host did not answer the request (spawn) within 20 seconds. The terminal host may still have done what was asked.'));
    expect(await runner().resumeHeld(session(), 'auto', 'label', 'l1', 'C')).toEqual({ launchId: 'l1', unconfirmed: 'The terminal host did not answer the request (spawn) within 20 seconds. The terminal host may still have done what was asked.' });

    holder.spawn = () => Promise.reject(new HolderError('Session vc-1 is already held.', true));
    expect(await runner().resumeHeld(session(), 'auto', 'label', 'l2', 'C')).toEqual({ error: 'Session vc-1 is already held.' });

    holder.spawn = () => Promise.reject(new HolderError('The terminal host closed the connection.', false, true));
    expect(await runner().resumeHeld(session(), 'auto', 'label', 'l3', 'C')).toEqual({ error: 'The terminal host closed the connection.' });


  });

  it('settles sessions a stopped server left starting with the same check', async () => {
    holder.entries = [entry('vc-1'), entry('vc-2'), entry('vc-4'), entry('vc-6')];
    holder.screens.set('vc-1', ON);
    holder.screens.set('vc-2', OFF);
    holder.screens.set('vc-4', { head: '', text: '' });
    holder.screens.set('vc-6', { head: 'no banner', text: '' });
    marker(NATIVE, { event: 'Stop', launch: LAUNCH });
    marker('six', { event: 'Stop', launch: LAUNCH });
    clock = 5_000;

    expect(
      await runner().reconcile([
        session({ state: 'starting' }),
        session({ id: 'vc-2', state: 'starting' }),
        session({ id: 'vc-3', state: 'starting' }),
        session({ id: 'vc-4', state: 'starting', nativeSessionId: 'other' }),
        session({ id: 'vc-5', state: 'starting', nativeSessionId: null }),
        session({ id: 'vc-6', state: 'starting', nativeSessionId: 'six' }),
      ]),
    ).toEqual([
      { sessionId: 'vc-1', started: { shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE } },
      { sessionId: 'vc-2', failed: expect.stringMatching(/^Code Mode \(experimental\) isn't available/) as unknown },
      { sessionId: 'vc-3', failed: 'The server stopped while the session was starting.' },
      { sessionId: 'vc-4', pending: 'The session is still starting.' },
      { sessionId: 'vc-5', failed: 'The server stopped while the session was starting.' },
      { sessionId: 'vc-6', failed: 'Claude started the session without Code Mode: its output has no "Code Mode (experimental) is on" line.' },
    ]);
    expect(holder.killed).toEqual(['vc-2', 'vc-6']);
    expect(holder.killLaunches).toEqual([LAUNCH, LAUNCH]);
  });

  it('keeps a start pending while the holder lists its program as still starting, reading no screen and ending nothing', async () => {
    holder.entries = [{ ...entry('vc-1'), pid: 0, starting: true }];
    holder.screen = () => Promise.reject(new Error('No session vc-1 is held.'));
    clock = 5_000;

    expect(await runner().reconcile([session({ state: 'starting' })])).toEqual([{ sessionId: 'vc-1', pending: 'The session is still starting.' }]);
    expect(holder.killed).toEqual([]);
  });

  it('keeps a start pending when the holder lists it but its screen read is never sent, as from a holder of another protocol', async () => {
    holder.entries = [entry('vc-1')];
    holder.screen = () => Promise.reject(new HolderError('The terminal host uses protocol 9, not 2.', false, true));
    clock = 5_000;

    expect(await runner().reconcile([session({ state: 'starting' })])).toEqual([{ sessionId: 'vc-1', pending: 'The terminal host uses protocol 9, not 2.' }]);
  });

  it('settles a starting session without Code Mode on its marker alone', async () => {
    holder.entries = [entry('vc-1')];
    holder.screens.set('vc-1', { head: 'no banner', text: '' });
    marker(NATIVE, { event: 'Stop', launch: LAUNCH });
    clock = 5_000;

    expect(await runner().reconcile([session({ state: 'starting', harnessRecord: heldRecord(false) })])).toEqual([{ sessionId: 'vc-1', started: { shortId: NATIVE.slice(0, 8), nativeSessionId: NATIVE } }]);
    expect(holder.killed).toEqual([]);
  });

  it('fails starting sessions when the holder is gone, and waits when it does not answer', async () => {
    lookup = { gone: true };
    expect(await runner().reconcile([session({ state: 'starting' })])).toEqual([{ sessionId: 'vc-1', failed: 'The server stopped while the session was starting.' }]);

    lookup = { error: 'The terminal host did not answer.' };
    expect(await runner().reconcile([session({ state: 'starting' })])).toEqual([{ sessionId: 'vc-1', pending: 'The terminal host did not answer.' }]);
  });
});

describe('CodeModeRunner resume support', () => {
  const TREE = [{ pid: 100, created: '133' }, { pid: 101, created: '134' }, { pid: 102, created: '135' }];
  const row = (pid: number, created: string) => ({ pid, ppid: 1, created, memoryBytes: 0 });

  it("carries a held session's process tree when the holder gives one", async () => {
    holder.entries = [{ ...entry('vc-1'), tree: TREE }, entry('vc-2')];

    const observed = await runner().observe([session(), session({ id: 'vc-2' })]);

    expect(observed).toMatchObject({ sessions: [{ sessionId: 'vc-1', tree: TREE }, { sessionId: 'vc-2' }] });
    expect('error' in observed ? null : observed.sessions[1]).not.toHaveProperty('tree');
  });

  it('names held sessions idle after the idle limit it was given', async () => {
    clock = 61_000;
    holder.entries = [{ ...entry('vc-1'), lastOutputAt: 1_000 }, { ...entry('vc-2'), lastOutputAt: 2_000 }];

    expect(await runner({ idleMs: 60_000 }).observe(['vc-1', 'vc-2'].map((id) => session({ id, state: 'idle' })))).toMatchObject({ idle: ['vc-1'] });
  });

  it('finds the program of the last tree while it runs with the same creation time, not a reused pid or a process it left running', async () => {
    let reads = 0;
    let rows = [row(100, '133'), row(101, '134'), row(102, '135')];
    const processes = async () => {
      reads += 1;
      return rows;
    };

    expect(await runner({ processes }).leftovers(TREE)).toEqual([{ pid: 100, created: '133' }]);

    // The program exited; a daemon it started, such as an MCP server's, outlives it and is no longer the session's.
    rows = [row(102, '135')];
    expect(await runner({ processes }).leftovers(TREE)).toEqual([]);

    rows = [row(100, '999')];
    expect(await runner({ processes }).leftovers(TREE)).toEqual([]);
    expect(reads).toBe(3);
    expect(await runner({ processes }).leftovers([])).toEqual([]);
    expect(reads).toBe(3);
  });

  it('fails the check when the process table cannot be read', async () => {
    expect(await runner({ processes: async () => ({ error: 'Access is denied.' }) }).leftovers(TREE)).toEqual({ error: 'Could not read the process table: Access is denied.' });
  });

  it('stops the leftover program with its tree, not the session or a process it left running, and names one it could not end', async () => {
    const killed: number[] = [];
    let rows = [row(100, '133'), row(102, '135')];
    const stop = (failing: number[]) =>
      runner({
        processes: async () => rows,
        killTree: async (pid) => {
          killed.push(pid);
          return failing.includes(pid) ? { error: 'Access is denied.' } : null;
        },
      }).stop({ sessionId: 'vc-1', shortId: null, lastTree: TREE }, 'operator');

    holder.entries = [entry('vc-1')];
    expect(await stop([])).toBeNull();
    expect(killed).toEqual([100]);
    expect(holder.killed).toEqual([]);
    expect(await stop([100])).toEqual({ error: 'Could not end process 100: Access is denied.' });

    killed.length = 0;
    rows = [row(102, '135')];
    expect(await stop([])).toBeNull();
    expect(killed).toEqual([]);
  });

  it('fails a leftover stop when the process table cannot be read', async () => {
    expect(await runner({ processes: async () => ({ error: 'Access is denied.' }) }).stop({ sessionId: 'vc-1', shortId: null, lastTree: TREE }, 'operator')).toEqual({ error: 'Could not read the process table: Access is denied.' });
  });
});
