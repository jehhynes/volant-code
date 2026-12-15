# Antigravity CLI

Dated experiments and source inspections of Google's Antigravity CLI (`agy`), gathered to decide how Volant Code could run Antigravity sessions. Each entry records the version tested, the method, the result and its limits. Entries use AG IDs, separate from the M IDs of the other [research files](README.md). An entry here does not imply product support: Volant Code runs no Antigravity session.

Common setup unless an entry says otherwise: `agy` 1.5.22 on Windows 11 Pro 10.0.26300, signed in with a Google AI Pro account; scratch scripts in the worktree's `.wip/`, not committed. "Held" means `agy` run in a pseudo-terminal through the holder's `node-pty` 1.2.0-beta.18 and `@xterm/headless` 6.0.0, 120 by 40, with keys and text written to it as the holder writes them. Antigravity's data lives in `~/.gemini/antigravity-cli` (the app data directory below).

AG15 onward use `agy` 1.5.30 and the same holder setup, with model Gemini 4 Hydrogen at low effort and throwaway git repositories under the worktree's `.wip/`. Their hooks sit in the global `~/.gemini/config/hooks.json`, one entry per event running a Node script that acts only when a marker variable set at spawn is present; it logs its input and environment and can print an answer or wait a set delay. The file was removed and every changed file under `~/.gemini` restored afterwards. A loopback HTTP server on `127.0.0.1` stood in for Volant Code's control port, and a script outside the scratch repository that reads a file beside it and posts to that port stood in for `server.js report`.

## Entries

- [AG1. Programmatic interfaces and terms, 2026-12-02](#ag1-programmatic-interfaces-and-terms-2026-12-02)
- [AG2. An ACP session, 2026-12-02](#ag2-an-acp-session-2026-12-02)
- [AG3. Loading an ACP session in a new process, 2026-12-02](#ag3-loading-an-acp-session-in-a-new-process-2026-12-02)
- [AG4. A terminal and ACP on one conversation, 2026-12-02](#ag4-a-terminal-and-acp-on-one-conversation-2026-12-02)
- [AG5. ACP attached to a held session, 2026-12-02](#ag5-acp-attached-to-a-held-session-2026-12-02)
- [AG6. Print mode, 2026-12-02](#ag6-print-mode-2026-12-02)
- [AG7. The remote-control daemon, 2026-12-02](#ag7-the-remote-control-daemon-2026-12-02)
- [AG8. A held interactive session's screens, 2026-12-02](#ag8-a-held-interactive-sessions-screens-2026-12-02)
- [AG9. Hooks in a held session, 2026-12-02](#ag9-hooks-in-a-held-session-2026-12-02)
- [AG10. Deciding a tool call in `PreToolUse`, 2026-12-02](#ag10-deciding-a-tool-call-in-pretooluse-2026-12-02)
- [AG11. Transcripts, 2026-12-02](#ag11-transcripts-2026-12-02)
- [AG12. Modes and the sandbox, 2026-12-02](#ag12-modes-and-the-sandbox-2026-12-02)
- [AG13. Watching a held session without taking control, 2026-12-02](#ag13-watching-a-held-session-without-taking-control-2026-12-02)
- [AG14. `ask`, and messages delivered through hooks, 2026-12-03](#ag14-ask-and-messages-delivered-through-hooks-2026-12-03)
- [AG15. Contract injection through hooks, 2026-12-14](#ag15-contract-injection-through-hooks-2026-12-14)
- [AG16. Global hooks and folder trust, 2026-12-14](#ag16-global-hooks-and-folder-trust-2026-12-14)
- [AG17. Hook output and timeouts, 2026-12-14](#ag17-hook-output-and-timeouts-2026-12-14)
- [AG18. Reports from the agent shell in each mode, 2026-12-14](#ag18-reports-from-the-agent-shell-in-each-mode-2026-12-14)
- [AG19. Typed input, permission and interrupt screens, 2026-12-14](#ag19-typed-input-permission-and-interrupt-screens-2026-12-14)
- [AG20. Transcript chunks, 2026-12-14](#ag20-transcript-chunks-2026-12-14)
- [AG21. Model IDs and efforts, 2026-12-14](#ag21-model-ids-and-efforts-2026-12-14)
- [AG22. Rendering mode, 2026-12-14](#ag22-rendering-mode-2026-12-14)
- [Proposal: one structured interface for every provider, 2026-12-02](#proposal-one-structured-interface-for-every-provider-2026-12-02)

## AG1. Programmatic interfaces and terms, 2026-12-02

- **Source:** `agy help` and each subcommand's `--help`; Google's documentation pages for the CLI reference, headless mode, ACP, hooks, rules, models, plans, remote control, the FAQ and the Terms, read on 2026-12-02. No experiment.
- **Interfaces:** the interactive terminal UI; print mode (`-p`, with `--output-format text|json|stream-json`, `--input-format stream-json`, `--json-schema`, `--print-timeout`); `agy acp`, an Agent Client Protocol server over stdin and stdout; `agy remote-control start|status|stop`, a background daemon. Shared flags include `--conversation` (`-r`, `--resume`), `--continue`, `--mode accept-edits|auto|plan`, `--model`, `--effort`, `--agent`, `--sandbox`, `--dangerously-skip-permissions`, `--add-dir` and `--settings` (session-only settings as JSON). No flag sets a conversation ID before start, and none supplies a system prompt.
- **Other commands:** `agy models` lists model IDs with names (Gemini 4 Neon, Carbon and Hydrogen at several effort levels, Orchestrator variants, Claude Opus and Sonnet 5.5). `agy usage` prints the five-hour and weekly remaining percentage and reset time per model family. `agy conversations list` prints each conversation's ID, size, time, `active` or `idle`, and title.
- **Terms:** the Terms (§ 6) and FAQ, as read, permit running the unmodified harness through its supported interfaces: a third-party UI through ACP, calling it as a tool or subagent from another harness, and headless mode. They forbid using its credentials outside the Antigravity runtime and "repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend". A Google staff reply on the developer forum dated 2026-11-23 said the opposite for consumer plans; the pages show no effective date.
- **Limits:** documentation only; the terms may change again.

## AG2. An ACP session, 2026-12-02

- **Experiment:** a Node script spawned `agy acp` in a git worktree, sent `initialize` and `session/new`, then `session/prompt` asking it to run `git rev-parse --abbrev-ref HEAD`; it answered every `session/request_permission` with the `allow_once` option. A second run held one session open and sent later prompts, including one that ran `ping -n 30 127.0.0.1`.
- **Result:** `initialize` reported `loadSession` and session capabilities `resume`, `close`, `load`, `list` and `additionalDirectories`, `_meta.antigravity.systemPrompt.append: true`, and auth methods `oauth-personal`, `oauth-business`, `gemini-api-key` and `agent-platform`. `session/new` returned the session ID, the available models with the current one, the modes `default`, `accept-edits`, `auto` and `plan` (default `default`), and config options for model, thinking level (`low` to `xhigh`) and mode.
- **Updates:** `available_commands_update` (built-in commands plus the skills found for the folder), `usage_update` (`used` and `size`, 1,048,576), `session_info_update` (an automatic title), `tool_call` and `tool_call_update` (tool name, arguments, `kind: execute`, status `in_progress`, `pending`, `completed`, and `rawOutput` with the output and `exit_code`), and `agent_message_chunk`. The prompt's result carried `stopReason: end_turn` and token usage.
- **Permissions:** a command in `default` mode sent `session/request_permission` with the tool call and the options `allow` (`allow_once`) and `deny` (`reject_once`); the turn waited until the reply.
- **Background commands:** the 30-second ping became a background task; the agent replied that it was running, and the same `session/prompt` stayed open until the task finished and the agent reported the result.
- **Store:** the ACP session ID is the conversation ID: it appears in `agy conversations list` and under `brain/<id>/`.
- **Not tested:** the request shape for `systemPrompt.append`, `session/set_mode`, `session/set_model`, `session/list`, `session/resume`, `session/cancel`, elicitation (questions), and hooks under ACP.

## AG3. Loading an ACP session in a new process, 2026-12-02

- **Experiment:** after AG2's process exited, a new `agy acp` sent `session/load` for the same ID, then a prompt asking what command it had run.
- **Result:** `session/load` replayed the history as `user_message_chunk`, `tool_call` (completed, with output) and `agent_message_chunk` updates before its response, and the agent answered correctly. On the first prompt after the load, Antigravity added a system message to the conversation: "All your subagents and background tasks have been stopped due to server restart."
- **Consequence:** an ACP session lives in the process that serves it; when that process ends, its running work stops.

## AG4. A terminal and ACP on one conversation, 2026-12-02

- **Experiment:** while AG2's host held a session open, the operator opened it with `agy --conversation <id>` in a terminal. A prompt was then sent through ACP; later the operator typed "Reply with the word banana" in the terminal and a further prompt was sent through ACP asking for the last user message.
- **Result:** the terminal showed the history up to its start and did not show the ACP turn until it was closed and reopened. `agy conversations list` showed the conversation `active` and nothing stopped either process from writing. The ACP agent never saw the terminal turn and quoted the earlier ping prompt. `transcript.jsonl` then held both branches under the same step numbers: the terminal's steps 10 to 12 and ACP's steps 10 and 11. A third process's `session/load` replayed the ACP turns with the terminal's reply "banana" appended after them and its user message missing.
- **Consequence:** one process must own a conversation at a time; `active` is reported, not enforced.

## AG5. ACP attached to a held session, 2026-12-02

- **Experiment:** a held `agy -i 'Reply with the word apple.'` finished its turn. A separate `agy acp` sent `session/load` for its conversation and then only listened for 60 seconds, during which "Reply with the word cherry." was typed into the held session.
- **Result:** the load replayed the apple turn, the title and the context usage; no update arrived for the cherry turn, which the held session ran and showed. The transcript afterwards held exactly the four steps of both turns: a load with no prompt added nothing.
- **Consequence:** ACP gives a snapshot of a held session, not a live view; the transcript file gives the same snapshot without a process.

## AG6. Print mode, 2026-12-02

- **Experiment:** `agy -p 'Reply with the single word: pong' --model gemini-4-hydrogen-low --output-format json`, then the same asking it to run `git status --short`, both in a git worktree whose `.git` directory is outside the folder.
- **Result:** each printed one JSON object: `conversation_id`, `status: SUCCESS`, `response`, `duration_seconds`, `num_turns` and `usage` (input, output, thinking, cache-read and total tokens); 3.9 s and 6.3 s wall time. The command ran without approval in the default `auto` mode, but in the sandbox `git` failed with "not a git repository" for the main repository's worktree path, and the run still reported `SUCCESS`. Each call saved a conversation.
- **Documented, not tested:** in print mode an action that needs approval is soft-denied: the run continues and exits 0. stream-json input accepts only user messages, so it has no channel for permission replies.

## AG7. The remote-control daemon, 2026-12-02

- **Source:** `agy remote-control status` ("Daemon status: not registered" with an instance name) and its `--help`; the remote-control documentation. No daemon was started.
- **Result:** the daemon registers as an OS service (a Scheduled Task on Windows) and opens a reverse tunnel to Google; sessions are started, watched and approved from the dashboard at antigravity.google.com. No local socket, port or API is documented.
- **Other:** the undocumented `agy agentapi` (`new-conversation`, `send-message`, `get-conversation-metadata`) answered `ANTIGRAVITY_LS_ADDRESS is not set` outside an agent's own environment. One app starts turns through the same language server's `SendUserCascadeMessage` ([external-apps.md](external-apps.md) X5).
- **Consequence:** the daemon gives Volant Code no way to drive a session.

## AG8. A held interactive session's screens, 2026-12-02

- **Experiment:** held `agy -i <prompt>` in a fresh scratch git repository, with the screen logged each time it settled for 1.5 s.
- **Trust:** the first start in the folder showed "Do you trust the contents of this project?" with "Yes, I trust this folder" selected; Enter accepted it and added the folder to `trustedWorkspaces` in `settings.json`. The `-i` prompt ran after it. *Superseded on 1.5.30: the `-i` turn runs while the trust screen shows ([AG16](#ag16-global-hooks-and-folder-trust-2026-12-14)).*
- **Status line:** the bottom line names the mode, model and effort, such as `accept-edits · Gemini 4 Neon · high`; the `default` mode shows no mode name. Shift+Tab moved to the next mode; from `auto` the first two presses gave `plan` and `accept-edits` in one session, while two presses gave `default` in another, so the order was not established. A new session started in `auto`. *1.5.30 order: [AG18](#ag18-reports-from-the-agent-shell-in-each-mode-2026-12-14).*
- **Permission prompt:** "Requesting permission for:" with the command, "Run this command?" and the options "1. Yes, run command", "2. Yes, and always allow in this conversation for commands that start with …", "3. Yes, and always allow … (Persist to settings.json)" and "4. No, cancel"; Enter on the selected first option ran it.
- **Question:** the `ask_question` tool showed "Question 1/1: <question>" with numbered options and "Write-in..."; Down and Enter chose the second option.
- **Interrupt:** Esc during a reply showed "Interrupted · What should Antigravity CLI do instead?".
- **Compaction:** `/compact` showed "Conversation compacted" with the steps summarized and the context before and after.
- **Typing:** text written to the terminal followed by `\r` was submitted as a message every time.

## AG9. Hooks in a held session, 2026-12-02

- **Experiment:** `.agents/hooks.json` in the scratch repository registered one command per event that appended its stdin, the time and its environment to a log. The held session ran text, command, question, interrupt, `/compact` and resume turns.
- **Loading:** a workspace's hooks loaded only once the folder was trusted. `/hooks` listed `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation` and `Stop`; `SessionStart` was not listed but fired at a fresh start, and did not fire on `agy --conversation <id>`. A change to `hooks.json` applied to the next hook call without a restart.
- **Payload:** every event carried `conversationId`, `cwd`, `transcriptPath`, `artifactDirectoryPath`, `modelName`, `lastUserInput` and `hookEventName`. `PreToolUse` and `PostToolUse` added `toolCall` (name and arguments) and `stepIdx`; the invocation events `invocationNum` and `initialNumSteps`; `Stop` `executionNum`, `terminationReason` (`NO_TOOL_CALL` in every turn here), `error`, `fullyIdle` and `continuationActive`.
- **Environment:** hook processes inherited the held process's environment, including a variable set at spawn, and Antigravity added `ANTIGRAVITY_CONVERSATION_ID`. Other apps learn the ID from a per-launch `--log-file` or a `presence/<id>.lock` file instead ([external-apps.md](external-apps.md) X5).
- **Order:** each model call ran between `PreInvocation` and `PostInvocation`, and tool calls between `PreToolUse` and `PostToolUse`. When a command moved to the background, `Stop` came with `fullyIdle: false`; when it finished, `PostToolUse` fired, a new `PreInvocation` started with `invocationNum` 0, and the turn ended with `Stop` and `fullyIdle: true`.
- **Waits:** a permission prompt or question fired `PreToolUse` and nothing more until it was answered.
- **Interrupt:** Esc fired no hook: no `PostInvocation` and no `Stop`.
- **Compaction:** `/compact` fired `PreInvocation` and `Stop`.
- **Output:** a `PreToolUse` command that printed `{}` blocked every tool ("tool call denied by pre-tool hook"); printing nothing left the normal flow. Other events accepted `{}`. *Superseded on 1.5.30: `{}` no longer denies ([AG17](#ag17-hook-output-and-timeouts-2026-12-14)).* Other apps answer `{"decision":"ask"}` for the same reason ([external-apps.md](external-apps.md) X5); AG14 shows it leaves the normal flow too.

## AG10. Deciding a tool call in `PreToolUse`, 2026-12-02

- **Experiment:** the `PreToolUse` command of AG9 waited a configured delay before printing a decision for `run_command`, in the `default` mode; for `ask_question` it printed `deny` with a reason.
- **Result:** `allow` after 20 s was followed by the normal permission prompt, although the hooks reference in the CLI's built-in `agy-customizations` skill says `allow` allows the call automatically. `auto_approve` after 5 s ran the command with no prompt. While the hook waited, the screen showed "Running command…". With the default 30-second timeout, a 45-second wait failed the tool ("JSON hook … failed: command failed: exit status 1") and the agent went on without it. *Superseded on 1.5.30: a timed-out hook fails open and the tool runs ([AG17](#ag17-hook-output-and-timeouts-2026-12-14)).* With `timeout: 600` on the hook, the same 45-second wait ran the command.
- **Questions:** `PreToolUse` received the question, its options and `is_multi_select`. A `deny` whose reason gave the operator's answer was shown to the agent as the tool error, and the agent used the answer; the transcript recorded the step with status `ERROR`.
- **Not tested:** `deny` for `run_command`, `force_ask`, `overwrite` and `permissionOverrides`; `ask` is in AG14.

## AG11. Transcripts, 2026-12-02

- **Experiment:** a watcher read `brain/<id>/.system_generated/logs/transcript.jsonl` and `transcript_full.jsonl` every 200 ms during AG9's turns, logging each change.
- **Format:** one JSON object per step: `step_index`, `source` (`USER_EXPLICIT`, `MODEL`, `SYSTEM`), `type`, `status`, `created_at`, and `content`, `tool_calls`, `error`, `model` and token counts where they apply. Types seen: `USER_INPUT` (the message inside `<USER_REQUEST>`, followed by `<ADDITIONAL_METADATA>` and sometimes `<USER_SETTINGS_CHANGE>`), `PLANNER_RESPONSE` (text or tool calls), `GENERIC` (a tool result), `SYSTEM_MESSAGE` (such as a background task's result) and `CHECKPOINT` (a compaction summary starting "# Resuming from a compaction"). Statuses seen: `DONE`, `RUNNING` (a backgrounded tool), `ERROR` and `CANCELED` (an interrupted reply, with empty content; *on 1.5.30 it holds the partial text, [AG19](#ag19-typed-input-permission-and-interrupt-screens-2026-12-14)*).
- **Timing:** each step was written whole within about 100 ms of the hook that ends it; a reply's text did not grow in the file while it was shown on screen.
- **Two files:** they held the same steps, except that `transcript.jsonl` stored tool-call arguments as JSON-encoded strings and `transcript_full.jsonl` as their values.
- **Growth:** across these turns, an interrupt, `/compact` and a resume in a new process, both files were only appended to, with step numbers continuing. AG4 shows the exception: two processes writing at once produce duplicate step numbers.
- **Other files:** `brain/<id>/.system_generated/messages/` holds system messages as JSON with a `read.json` index; `conversations/<id>.db` is a SQLite database per conversation, not inspected.

## AG12. Modes and the sandbox, 2026-12-02

- **Sandbox bypass:** in `auto` mode, `ping -n 15 127.0.0.1` failed in the sandbox ("Unable to contact IP driver"); the agent ran it again with the argument `BypassSandbox: true` and no prompt. `PreToolUse` received that argument.
- **Resume:** a session switched to `default` before it exited came back in `auto` when resumed with `agy --conversation <id>`; the mode is not kept.
- **Workspace boundary:** AG6's failed `git` in a worktree is consistent with the sandbox hiding the main repository's `.git` directory; `--add-dir` was not tried.

## AG13. Watching a held session without taking control, 2026-12-02

- **Experiment:** a held `agy --mode accept-edits -i <prompt>` in the scratch repository of AG8, with every hook only logging its input; a `PreToolUse` that prints nothing. The prompt ran a command; then `/model` switched the model; then a prompt asked it to launch a subagent.
- **Permission prompt:** with the logging `PreToolUse`, Antigravity showed its own prompt (AG8). Writing `1` alone, with no Enter, chose "Yes, run command": the command ran and `PostToolUse` followed.
- **Model and effort:** `/model` opened "Switch Model" with a search field, the models, and an effort slider moved with Left and Right. Choosing Gemini 4 Hydrogen at low showed "Model set to Gemini 4 Hydrogen (Low)" and the status line changed. No hook fired for the change. The next turn's hooks carried `modelName: gemini-4-hydrogen-low`, its `USER_INPUT` step a `<USER_SETTINGS_CHANGE>` block, and its reply step `model: gemini-4-hydrogen-low`; the model ID names the effort.
- **Subagent:** `invoke_subagent` ran between the parent's `PreToolUse` and `PostToolUse`. The subagent fired `SessionStart` and its own invocation, tool and `Stop` hooks, with its own `conversationId` and the parent's as `rootConversationId`; the parent's hooks carry their own ID in both. While the subagent worked, the parent's `Stop` came with `fullyIdle: false`; the subagent ended with `Stop` and `fullyIdle: true`, then the parent ran again and ended with `fullyIdle: true`. The subagent's tool calls (`read_file`, `send_message` to the parent) appeared only in its own hooks. The screen showed "Spawned 1 subagent".
- **Not tested:** a subagent's permission prompt, and whether its hook environment's `ANTIGRAVITY_CONVERSATION_ID` names the subagent or the parent.

## AG14. `ask`, and messages delivered through hooks, 2026-12-03

- **Source:** the hooks reference in the CLI's built-in skill (`~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md`), which documents `PreToolUse` decisions `allow`, `deny`, `ask` and `force_ask`; `injectSteps` from `SessionStart`, `PreInvocation` and `PostInvocation`, with the step types `userMessage`, `systemMessage` (optionally with `metadata.user_markdown`, shown to the user instead of the model) and `errorMessage`; and a `Stop` answer `{"decision": "continue", "reason"}`, whose reason is injected as a system message.
- **Experiment:** a held session in the scratch repository of AG8, whose hooks logged their input and printed an answer read from a file when one was present. [external-apps.md](external-apps.md) X3 and X5 report other apps using these answers.
- **`ask`:** `PreToolUse` answering `{"decision":"ask"}` gave the native permission prompt in `accept-edits` for `git log`, and in `auto` let `git status` run with no prompt: it defers to the mode, as printing nothing does (AG13).
- **Message after a wake line:** with `PreInvocation` answering `{"injectSteps":[{"userMessage":"<text>"}]}`, typing `.` and Enter started a turn whose first model call received the text. The screen showed the text as a user message after the `.`; the transcript recorded the `.` as a `USER_EXPLICIT` `USER_INPUT` step and the text as a `USER_INPUT` step with `source: SYSTEM_SDK`; the agent answered the text.
- **Message mid-turn:** the same answer written while a turn ran a command was taken by the next `PreInvocation`, after the command, with no typing; the agent's reply in that turn followed the message.
- **Message at a turn's end:** `Stop` answering `{"decision":"continue","reason":"<text>"}` started another model call in the same turn. The transcript recorded the reason as a `SYSTEM_MESSAGE` step beginning "Stop hook blocked termination:"; the screen showed only the agent's new reply, not the text. The second `Stop` had `executionNum: 1` and `continuationActive: false`, although the reference says `continuationActive` is true after a `Stop` hook kept the agent going.
- **Consequence:** while a turn runs, a message can be delivered with no typing at the next model call; an idle session fires no hook, so it needs at least a short typed line to start a turn.
- **Not tested:** `systemMessage` with `metadata.user_markdown`, `errorMessage`, `force_ask`, and `injectSteps` from `SessionStart` or `PostInvocation` (`SessionStart` is in [AG15](#ag15-contract-injection-through-hooks-2026-12-14)).

## AG15. Contract injection through hooks, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Experiment:** a held `agy -i 'What is the code word? …'` in a fresh scratch repository, whose `SessionStart` hook answered once with `{"injectSteps":[{"systemMessage":{"systemMessage":"Session rules: the code word is … "}}]}`. Later turns ran `/compact` and asked again; the process was then stopped and the conversation resumed with `agy --conversation <id>`, with `PreInvocation` answering once with a second system message.
- **Fresh start:** `SessionStart` fired once, before the first `PreInvocation`. The transcript recorded the message as a `SYSTEM_MESSAGE` step with `source: SYSTEM_SDK`, after the `USER_INPUT` step of the `-i` prompt and before the first reply; the agent's first reply followed it. The screen did not show it.
- **Compaction:** after `/compact` the agent still gave the code word. The `CHECKPOINT` summary restated the rule, so it survived only as the model's own summary, not as the injected step. `/compact` ended with `Stop` `terminationReason: TERMINAL_CUSTOM_HOOK` although no hook asked to stop.
- **Resume:** `SessionStart` did not fire (as AG9). The first `PreInvocation` of the resumed process injected the second message as a `SYSTEM_SDK` step; the agent gave both code words. The screen did not show it.
- **Consequence:** the contract can go in through `SessionStart` on a fresh start and through one `PreInvocation` answer after a resume or a `CHECKPOINT`; nothing appears on screen.
- **Limits:** one short rule; not tested with a contract of realistic length or after several compactions.

## AG16. Global hooks and folder trust, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Experiment:** with only the global `~/.gemini/config/hooks.json` (no workspace hooks), a held `agy -i <prompt>` started in an untrusted scratch repository; the trust screen was answered 26 s later. A second repository started with `--settings <file>` holding `{"trustedWorkspaces":["<repository path>"]}`.
- **Global hooks:** they loaded from `~/.gemini/config/hooks.json`, the global customization root of the built-in `agy-customizations` skill, and fired in the untrusted folder.
- **Trust:** the trust screen no longer holds the `-i` prompt back: `SessionStart`, the whole first turn and its `Stop` fired while "Do you trust the contents of this project?" was still on screen, and the reply was shown once it was answered. Enter wrote the folder to `trustedWorkspaces` in `settings.json`, as in AG8.
- **`--settings`:** `trustedWorkspaces` given through `--settings` skipped the trust screen and was not written to `settings.json`.
- **Environment:** every hook process had the marker variable set at spawn and `ANTIGRAVITY_CONVERSATION_ID` naming the conversation, on the fresh start and on the resume.
- **Consequence:** the hooks Volant Code needs can live in the global file, and a start can skip the trust screen without changing the operator's settings. Any `agy` launch reads the file, so each entry must do nothing without Volant Code's variable. The Antigravity App's `agy --hub` processes share `~/.gemini/config`; whether they run its hooks was not tested.
- **Not tested:** whether `trustedWorkspaces` in `--settings` replaces or adds to the saved list, and whether workspace `.agents/hooks.json` still waits for trust.

## AG17. Hook output and timeouts, 2026-12-14

- **Version:** `agy` 1.5.30, in `auto` mode.
- **`{}`:** a `PreToolUse` hook printing `{}` left the tool call to run normally; it no longer denies (AG9).
- **Timeout:** with the hook's `timeout` set to 5 and the script waiting 15 s, the command ran about 5 s after `PreToolUse`, with no error shown to the agent: a timed-out user hook now fails open (AG10). Changing the timeout in `hooks.json` applied without a restart.
- **Limits:** one tool call each; not tested with an enterprise-required hook, which the documentation says fails closed.

## AG18. Reports from the agent shell in each mode, 2026-12-14

- **Version:** `agy` 1.5.30. The operator's `/config` shows Sandbox Mode off.
- **Experiment:** in held sessions, a prompt asking the agent to run the stand-in report command once in each mode.
- **`accept-edits`:** a permission prompt, then the command ran outside the sandbox; the report reached the loopback port. The agent's shell had the marker variable and `ANTIGRAVITY_CONVERSATION_ID`.
- **`auto`:** the command ran in the sandbox although Sandbox Mode is off. Node could not read the script outside the workspace (`EPERM`), nor a parent folder's `package.json` for a `.js` script inside it. A script inside the workspace reached `fetch` but the loopback request failed with `ETIMEDOUT`. Spawn variables were present inside the sandbox. After the failure the agent retried with `BypassSandbox: true`; `auto` then showed a permission prompt headed "Reason: …" (its own risk review), and approving it delivered the report.
- **`default`:** `--mode default` was ignored with no message and the session ran in `auto`; `agy --help` lists only `accept-edits`, `auto` and `plan`. Reached with Shift+Tab, `default` prompted, then ran the command outside the sandbox and the report arrived.
- **`plan`:** the agent did not run the command; it wrote `implementation_plan.md` and asked for approval.
- **Mode order:** Shift+Tab from `auto` gave `plan`, `default` (no mode name on the status line), `accept-edits`, then `auto` (AG8 left the order open). A resumed session started in `auto` with "Auto is now the default agent mode".
- **Consequence:** a report reaches the server only from a command that runs outside the sandbox: `accept-edits` or `default` after a permission answer, or `auto` after a bypass the operator approves. A `default` start needs a key press after launch.
- **Limits:** `--sandbox` and `--dangerously-skip-permissions` not tried; the bypass retry is the model's choice, not guaranteed.

## AG19. Typed input, permission and interrupt screens, 2026-12-14

- **Version:** `agy` 1.5.30, held.
- **Bracketed paste:** `agy` turns on bracketed paste (`ESC[?2004h`). Text with two line feeds inside `ESC[200~` … `ESC[201~` showed as three lines in the input; `\r` then submitted it as one message, and the `USER_INPUT` step held the three lines.
- **Bare line feed:** text with a `\n` written without paste markers also inserted a line break without submitting; `\r` submitted.
- **Permission prompt:** as AG8, plus "↑/↓ Navigate · tab Amend · ctrl+g edit/expand command" and "esc to cancel". In `auto`, a risk-reviewed command adds "Reason: <text>" above "Requesting permission for:". `1` alone ran it (AG13); `4` alone cancelled it and the screen showed "User declined the tool call".
- **Interrupt:** Esc during a streamed reply showed "Interrupted · What should Antigravity CLI do instead?" and still fired no hook. The `PLANNER_RESPONSE` step was `CANCELED` and now held the partial text, not empty content as in AG11.
- **Limits:** short pastes only; not tested while a turn runs.

## AG20. Transcript chunks, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Method:** compared each conversation's `logs/transcript_full.jsonl` with `logs/chunks/transcript_full/00000000.jsonl`, and ran one print-mode turn whose command printed 6,000 lines (about 300 KB).
- **Result:** in every conversation compared (up to 46 KB, including one after `/compact` and a resume) the chunk file was byte-identical to the whole file, and no `00000001.jsonl` existed. The command's output step was 10.6 KB in `transcript_full.jsonl` and 4.4 KB in `transcript.jsonl` with `truncated_fields: ["content"]`, so one step stays small.
- **Not settled:** the size or step count at which a second chunk starts, and whether the whole file keeps growing after it. Reaching it would take a long conversation.

## AG21. Model IDs and efforts, 2026-12-14

- **Version:** `agy` 1.5.30.
- **`agy models`:** prints "Fetching available models..." then one `<id>\t<name>` line per model; it has no JSON flag. IDs name the effort: `gemini-4-neon-{low,medium,high,xhigh}`, `gemini-4-carbon-{low,medium,high}`, `gemini-4-hydrogen-{low,medium,high,xhigh}`, `gemini-pro-orchestrator`, `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator-argon`, `claude-opus-5-5-{low,medium,high}`, `claude-sonnet-5-5-{low,medium,high}`; names read like "Gemini 4 Hydrogen (Low)".
- **`--model` and `--effort`:** `--model gemini-4-hydrogen --effort low` ran Hydrogen at low, and hooks reported `modelName: gemini-4-hydrogen-low`. `--effort max` with Hydrogen showed "gemini-4-hydrogen has no "max" effort (available: low, medium, high, xhigh)" and ran the saved default model (Gemini 4 Neon, Medium) instead. `--model gemini-4-hydrogen-low --effort high` showed "conflicts with --effort=high" and also fell back to the default. Neither failed the launch.
- **Consequence:** start with the base ID and `--effort`, or the effort-named ID alone; an effort the model lacks silently changes the model, so the effort list comes from `agy models`, not from `--help`'s `none|low|medium|high|xhigh|max`.

## AG22. Rendering mode, 2026-12-14

- **Version:** `agy` 1.5.30, held at 120 by 40.
- **Inline (the operator's saved setting, "native terminal (inline)" in `/config`):** the trust screen used the alternate buffer; the session then ran in the normal buffer, with the history, input box and status line drawn in sequence and older lines scrolling off.
- **`altScreenMode`:** `--settings '{"altScreenMode":"always"}'` ran the whole session in the alternate buffer, with the input box and status line pinned to the last rows. The key accepts `always`, `never` and `default`; other values fail the launch with "unrecognized value".
- **Screen content:** the banner names the CLI version, the account and its plan, the model and the folder; recorded screens must be scrubbed of the account.
- **Consequence:** `--settings` can fix the rendering per launch without changing the operator's setting; `always` gives a fixed layout for screen readers.
- **Limits:** the probe of `altScreenMode` values started three one-word print turns.

## Proposal: one structured interface for every provider, 2026-12-02

Not adopted. The operator must be able to work in a session's console at any time, mid-turn included: answer permission prompts, change the model or effort, drill into subagents. So a held process owns each Claude and Antigravity session, and Volant Code only watches it (AG4, AG13); Codex alone serves a structured client and a terminal at once. Each provider then reads its own sources (hooks, transcript, screen, app-server events) and feeds one common interface. The provider contracts ([provider.ts](../../packages/domain/src/contract/harness.ts), [conversation.ts](../../packages/domain/src/contract/conversation.ts)) already have most of it: `ConversationSink` for conversation items, `HarnessSessionView` for pending interactions and `SessionOps.answer` for answers. The findings above suggest three additions:

- **One interaction shape.** A held session's prompt can be described from its `PreToolUse` hook (tool, arguments, question, options; AG9, AG10, AG13), so the terminal-prompt shape can become the same request with options as Codex's. Only delivering the answer stays with the provider: an app-server call for Codex, a keystroke for a held session (AG13).
- **Session settings as observations.** Model, effort and mode change in the console without a hook (AG13), so a provider reports them as observed facts from its hooks, transcript or status line, not only as launch options.
- **Subagent activity.** A subagent's hooks carry its own ID and its parent's (AG13). A provider reports its activity as items tagged with the subagent, and keeps its `Stop` out of the parent's turn state, which ends only at the parent's `Stop` with `fullyIdle: true`.
- **Messages through hooks.** A held Antigravity session can take a message's text from a hook's answer: at the next model call while a turn runs, or after a one-character typed line when idle (AG14). Guarded typing then carries at most that line, and the provider confirms delivery from the transcript's `SYSTEM_SDK` step.
