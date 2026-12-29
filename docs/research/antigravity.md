# Antigravity CLI

Dated experiments and source inspections of Google's Antigravity CLI (`agy`), gathered to decide how Volant Code could run Antigravity sessions. Each entry records the version tested, the method, the result and its limits. Entries use AG IDs, separate from the M IDs of the other [research files](README.md). Volant Code runs Antigravity sessions in `agy`'s terminal app since slice 1 ([acceptance-runs.md](acceptance-runs.md) AG28); an entry here is evidence, not a description of that support.

Common setup unless an entry says otherwise: `agy` 1.5.22 on Windows 11 Pro 10.0.26300, signed in with a Google AI Pro account; scratch scripts in the worktree's `.wip/`, not committed. "Held" means `agy` run in a pseudo-terminal through the holder's `node-pty` 1.2.0-beta.18 and `@xterm/headless` 6.0.0, 120 by 40, with keys and text written to it as the holder writes them. Antigravity's data lives in `~/.gemini/antigravity-cli` (the app data directory below).

AG15 onward use `agy` 1.5.30 and the same holder setup, with model Gemini 4 Hydrogen at low effort and throwaway git repositories under the worktree's `.wip/`. Their hooks sit in the global `~/.gemini/config/hooks.json`, one entry per event running a Node script that acts only when a marker variable set at spawn is present; it logs its input and environment and can print an answer or wait a set delay. The file was removed and every changed file under `~/.gemini` restored afterward. A loopback HTTP server on `127.0.0.1` stood in for Volant Code's control port, and a script outside the scratch repository that reads a file beside it and posts to that port stood in for `server.js report`.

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
- [AG23. A permission allow rule for reports, 2026-12-14](#ag23-a-permission-allow-rule-for-reports-2026-12-14)
- [AG24. Full instructions across resume and compactions, 2026-12-14](#ag24-full-instructions-across-resume-and-compactions-2026-12-14)
- [AG25. Resume with `--model`, 2026-12-14](#ag25-resume-with---model-2026-12-14)
- [AG26. Subagent environment and turn end, 2026-12-14](#ag26-subagent-environment-and-turn-end-2026-12-14)
- [AG27. Coexistence with plain `agy` and the App, 2026-12-14](#ag27-coexistence-with-plain-agy-and-the-app-2026-12-14)
- [AG29. Answering prompts with keys, 2026-12-15](#ag29-answering-prompts-with-keys-2026-12-15)
- [AG31. `/model`, `/compact`, `agy usage` and context sizes, 2026-12-15](#ag31-model-compact-agy-usage-and-context-sizes-2026-12-15)
- [AG33. ACP settings and resume, 2026-12-17](#ag33-acp-settings-and-resume-2026-12-17)
- [AG34. Bypass permissions and the IDE extension's Turbo, 2026-12-18](#ag34-bypass-permissions-and-the-ide-extensions-turbo-2026-12-18)
- [AG35. Typed `/model` and `/effort` in a held 1.6.1 session, 2026-12-18](#ag35-typed-model-and-effort-in-a-held-161-session-2026-12-18)
- [AG36. Auto without the terminal sandbox, 2026-12-19](#ag36-auto-without-the-terminal-sandbox-2026-12-19)
- [AG37. A subagent's transcript and its end, 2026-12-20](#ag37-a-subagents-transcript-and-its-end-2026-12-20)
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
- **Result:** the load replayed the apple turn, the title and the context usage; no update arrived for the cherry turn, which the held session ran and showed. The transcript afterward held exactly the four steps of both turns: a load with no prompt added nothing.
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
- **Subagent:** `invoke_subagent` ran between the parent's `PreToolUse` and `PostToolUse`. The subagent fired `SessionStart` and its own invocation, tool and `Stop` hooks, with its own `conversationId` and the parent's as `rootConversationId`; the parent's hooks carry their own ID in both. While the subagent worked, the parent's `Stop` came with `fullyIdle: false`; the subagent ended with `Stop` and `fullyIdle: true`, then the parent ran again and ended with `fullyIdle: true`. *Superseded on 1.5.30: the parent's last `Stop` had `fullyIdle: false` and only the subagent's carried `true` ([AG26](#ag26-subagent-environment-and-turn-end-2026-12-14)).* The subagent's tool calls (`read_file`, `send_message` to the parent) appeared only in its own hooks. The screen showed "Spawned 1 subagent".
- **Not tested:** a subagent's permission prompt, and whether its hook environment's `ANTIGRAVITY_CONVERSATION_ID` names the subagent or the parent. *Both in [AG26](#ag26-subagent-environment-and-turn-end-2026-12-14).*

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
- **Limits:** one short rule; not tested with a contract of realistic length or after several compactions. *Both in [AG24](#ag24-full-instructions-across-resume-and-compactions-2026-12-14).*

## AG16. Global hooks and folder trust, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Experiment:** with only the global `~/.gemini/config/hooks.json` (no workspace hooks), a held `agy -i <prompt>` started in an untrusted scratch repository; the trust screen was answered 26 s later. A second repository started with `--settings <file>` holding `{"trustedWorkspaces":["<repository path>"]}`.
- **Global hooks:** they loaded from `~/.gemini/config/hooks.json`, the global customization root of the built-in `agy-customizations` skill, and fired in the untrusted folder.
- **Trust:** the trust screen no longer holds the `-i` prompt back: `SessionStart`, the whole first turn and its `Stop` fired while "Do you trust the contents of this project?" was still on screen, and the reply was shown once it was answered. Enter wrote the folder to `trustedWorkspaces` in `settings.json`, as in AG8.
- **`--settings`:** `trustedWorkspaces` given through `--settings` skipped the trust screen and was not written to `settings.json`.
- **Environment:** every hook process had the marker variable set at spawn and `ANTIGRAVITY_CONVERSATION_ID` naming the conversation, on the fresh start and on the resume.
- **Consequence:** the hooks Volant Code needs can live in the global file, and a start can skip the trust screen without changing the operator's settings. Any `agy` launch reads the file, so each entry must do nothing without Volant Code's variable. The Antigravity App's `agy --hub` processes share `~/.gemini/config`; whether they run its hooks was not tested (still open after [AG27](#ag27-coexistence-with-plain-agy-and-the-app-2026-12-14)).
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
- **Consequence:** a report reaches the server only from a command that runs outside the sandbox: `accept-edits` or `default` after a permission answer, or `auto` after a bypass the operator approves. A `default` start needs a key press after launch. *An allow rule removes the `accept-edits` prompt: [AG23](#ag23-a-permission-allow-rule-for-reports-2026-12-14).*
- **Limits:** `--sandbox` and `--dangerously-skip-permissions` not tried; the bypass retry is the model's choice, not guaranteed.

## AG19. Typed input, permission and interrupt screens, 2026-12-14

- **Version:** `agy` 1.5.30, held.
- **Bracketed paste:** `agy` turns on bracketed paste (`ESC[?2004h`). Text with two line feeds inside `ESC[200~` … `ESC[201~` showed as three lines in the input; `\r` then submitted it as one message, and the `USER_INPUT` step held the three lines.
- **Bare line feed:** text with a `\n` written without paste markers also inserted a line break without submitting; `\r` submitted.
- **Permission prompt:** as AG8, plus "↑/↓ Navigate · tab Amend · ctrl+g edit/expand command" and "esc to cancel". In `auto`, a risk-reviewed command adds "Reason: <text>" above "Requesting permission for:". `1` alone ran it (AG13); `4` alone canceled it and the screen showed "User declined the tool call".
- **Interrupt:** Esc during a streamed reply showed "Interrupted · What should Antigravity CLI do instead?" and still fired no hook. The `PLANNER_RESPONSE` step was `CANCELED` and now held the partial text, not empty content as in AG11.
- **Limits:** short pastes only; not tested while a turn runs.

## AG20. Transcript chunks, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Method:** compared each conversation's `logs/transcript_full.jsonl` with `logs/chunks/transcript_full/00000000.jsonl`, and ran one print-mode turn whose command printed 6,000 lines (about 300 KB).
- **Result:** in every conversation compared (up to 46 KB, including one after `/compact` and a resume) the chunk file was byte-identical to the whole file, and no `00000001.jsonl` existed. The command's output step was 10.6 KB in `transcript_full.jsonl` and 4.4 KB in `transcript.jsonl` with `truncated_fields: ["content"]`, so one step stays small.
- **Long conversations, 2026-12-24 and 2026-12-28, `agy` 1.6.4:** a second chunk starts at 102,400 bytes, and the whole file keeps growing after it. One conversation of 138 steps had 672,308 bytes in `transcript_full.jsonl` and seven chunk files: six of 102,400 bytes and a last one of 57,908. In all ten conversations compared with more than one chunk (up to 1,500,385 bytes in 15 chunks), the chunks joined in order were byte-identical to `transcript_full.jsonl`; `transcript.jsonl` matched its four chunks in the 138-step conversation. Chunks are cut by size in the middle of a line, so one chunk is not valid JSON Lines by itself.
- **Consequence:** Volant Code reads only `transcript_full.jsonl`, which holds the whole conversation, and ignores the chunks.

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

AG23 to AG27 use the AG15 setup, with Gemini 4 Hydrogen at low unless stated, launched as `agy --model <id> --mode accept-edits --settings <file>` with the file holding `trustedWorkspaces` and `altScreenMode: "always"`. The global hook script acted only when a spawn variable named its own folder and a launch file it had recorded existed; otherwise it logged one line and printed nothing. The stand-in report script sat in a folder whose name holds a space.

## AG23. A permission allow rule for reports, 2026-12-14

- **Version:** `agy` 1.5.30, `accept-edits`.
- **Experiment:** the `--settings` file also held `permissions.allow` with one `command(regex:…)` rule naming the stand-in report command and a session ID. The agent was asked to run given commands verbatim; a prompt was canceled with `4`.
- **`--settings`:** `agy` accepted `permissions` there with no message, applied the rule to that launch only, and left `settings.json` unchanged (same hash).
- **Shell:** the agent's commands ran under Windows PowerShell 5.1 (`powershell.exe` was the report script's parent), not `pwsh`. The rule matched the `run_command` `CommandLine` argument, which `PreToolUse` showed unchanged.
- **Strict rule:** `` command(regex:^node "<folder>/server\.js" report (stage|worktree|done|approval|link|playbook) <session>( ("[^"`$]*"|[A-Za-z0-9_./:#@,+=-]+))*$) ``, with the folder's dots escaped. With no prompt and the report delivered: `… report stage <session> "2/5 fixing tests"`, and `… report link <session> --label "PR #12: fix it, now" --target https://github.com/example/app/pull/12`. The native prompt for the same `stage` command with `; echo x`, `| Out-Null` or `&& echo x` appended, and for a quoted payload holding `$(hostname)`.
- **Loose rule:** with `command(regex:^node "<folder>/server\.js" report .*$)`, the command with `; echo x` appended ran with no prompt and both parts ran. `agy` matches a regex rule against the whole line; it does not split a compound command.
- **Subagents:** a subagent's run of the exact report command also ran with no prompt ([AG26](#ag26-subagent-environment-and-turn-end-2026-12-14)).
- **Prompt text:** options 2 and 3 of the native prompt offer to allow "commands that start with 'node "<folder>/server.js" report...'": a prefix, which the loose rule shows would also cover appended commands.
- **Consequence:** a per-launch rule through `--settings` lets exactly the report command run without a prompt, provided the arguments exclude the shell's operators. A payload holding `"`, `$`, a backtick or an unquoted character outside the list falls back to the native prompt.
- **Limits:** PowerShell 5.1 only (`pwsh` and `cmd` were not the agent's shell); `@` in the unquoted list allows a PowerShell splat and can be dropped; an operator `ask` or `deny` rule matching the same command was not tested. Linux and macOS were not tested: if `agy` runs commands through sh or bash there, `\"` inside double quotes escapes the quote, so a line could match the rule while the shell parses two commands. The rule holds only for Windows.

## AG24. Full instructions across resume and compactions, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Instructions:** the session contract (`stage`, `worktree`, `done`, `link`) and conversation rules that `packages/domain` builds, 4.6 KB, plus one rule inserted among the conversation-view tags: end every reply with the line `~ kestrel ~`.
- **Hook:** per launch, a bookkeeping file holding whether the launch has injected and the step index of the last `CHECKPOINT` covered, replaced by rename. `SessionStart` injected; `PreInvocation` injected when the launch had not (a resume) or when the transcript at `transcriptPath` held a `CHECKPOINT` newer than the recorded one. Subagent events (`rootConversationId` not the event's `conversationId`) never injected.
- **Sequence:** a fresh start; a stop and resume as a new launch; `/compact`; `/compact`; the loopback listener stopped, then `/compact`. After each, the next turn asked for a report command or a rule's tag.
- **Result:** every answer named the exact command or tag and every reply ended with the sign-off line. Injections happened at `SessionStart`, at the resume's first `PreInvocation`, and at the first `PreInvocation` after each compaction (checkpoints at steps 10, 15 and 20); none at other invocations. With the listener stopped the injection still happened, and the agent ran the report (no prompt, AG23), which failed with "fetch failed"; the agent said so.
- **Transcript:** each injection is a `SYSTEM_SDK` `SYSTEM_MESSAGE` step of about 4.9 KB after the `USER_INPUT` step that started the turn. A resume keeps the earlier injected step in the history, so the resume's injection is a second copy. `/compact` showed "10 steps summarized · context 15.9k → ~17.2k (911 summary)"; it fired `PreInvocation` and `Stop` `TERMINAL_CUSTOM_HOOK` (as AG15), and its `CHECKPOINT` step (about 4 KB) was first visible to the next turn's `PreInvocation`. Each `CHECKPOINT` summary restated the sign-off rule and the report command itself.
- **Consequence:** file-only bookkeeping decided in the hook injects the full instructions at start, resume and each checkpoint without the server. Because the summaries restate the rules, the test cannot show whether the agent needed the injection after a checkpoint; injecting stays the safe choice.
- **Limits:** manual `/compact` only, not automatic compaction near the context limit; a short conversation.

## AG25. Resume with `--model`, 2026-12-14

- **Version:** `agy` 1.5.30.
- **Experiment:** a conversation started with `gemini-4-hydrogen-low` was resumed with `agy --conversation <id> --model gemini-4-neon-low --mode accept-edits --settings <file>`.
- **Result:** the status line showed "Gemini 4 Neon · low"; every hook of the resumed process had `modelName: gemini-4-neon-low`; its reply steps had `model: gemini-4-neon-low`. The resume added a `SYSTEM` `SYSTEM_MESSAGE` step with AG3's notice that subagents and background tasks were stopped.
- **Consequence:** a resume applies the effort-named ID it is given, so the launch passes the session's durable choice.

## AG26. Subagent environment and turn end, 2026-12-14

- **Version:** `agy` 1.5.30, in AG24's resumed session.
- **Experiment:** the agent was asked to launch one subagent that runs the exact report command, then `echo "L=$env:<launch variable> C=$env:ANTIGRAVITY_CONVERSATION_ID"`, and sends both outputs back.
- **Identity:** the subagent's hooks (`SessionStart`, invocations, `run_command` and `send_message` tool calls, `Stop`) carried its own `conversationId` and the parent's as `rootConversationId`; the parent's carried its own ID in both (as AG13). `ANTIGRAVITY_CONVERSATION_ID` named the subagent in its hook processes and its shell.
- **Variables:** the launch's spawn variables reached the subagent's hooks and shell; its report arrived with the parent launch's variables.
- **Permissions:** the subagent's report command ran with no prompt under the launch's rule. Its `echo` waited for approval as a panel inside the parent's screen, not the native prompt: "self needs approval for Bash", "● Bash(<command>)", "ctrl+k approve · alt+j manage", with a row "● Agent(self: Command Runner) · Gemini 4 Neon  Blocked · Bash · 14s" above the status line, which ended "· 1 subagent(s)". Ctrl+K approved it. Only the subagent's `PreToolUse` fired.
- **Turn end:** the parent's `Stop` after spawning had `fullyIdle: false`. At the end the parent's last `Stop` had `fullyIdle: false` and the subagent's `Stop`, logged in the same 10 ms, `fullyIdle: true`; no later parent `Stop` came within 20 s, and the screen showed the input box with no subagent count. This differs from AG13 on 1.5.22.
- **Consequence:** a parent's turn cannot be judged ended by waiting for a parent `Stop` with `fullyIdle: true`; the subagent's final `Stop` (or the screen) carries the idle signal. A subagent's permission wait has its own screen and key.
- **Limits:** one subagent, one run.

## AG27. Coexistence with plain `agy` and the App, 2026-12-14

- **Version:** `agy` 1.5.30; the Antigravity App's four `agy --hub` processes ran throughout.
- **Plain `agy`:** started with no launch variables in another scratch folder (only `--model` and a `--settings` file trusting the folder, so it ran in `auto`), one command turn. All eight hook calls ran the installed command; the hook found no launch, logged one line each and printed nothing. The transcript held no `SYSTEM_SDK` step and no bookkeeping file was written.
- **App:** while the hooks were installed (about 17 minutes) the hook recorded no call from the hub processes, but no App conversation ran a turn in that time, so nothing was exercised. Each CLI session's log has "loaded 1 named hooks from 1 hooks.json file(s)" (`hooks_manager.go`); the App's logs (45 files since 2026-12-11) have no `hooks_manager` line at all.
- **Consequence:** an entry that checks its folder and a recorded launch stays inert for a plain `agy`. Whether App turns run global hooks is still open; the same check keeps them inert either way.
- **Limits:** the App was observed only; starting an App turn needs the operator.

## AG29. Answering prompts with keys, 2026-12-15

- **Version:** `agy` 1.5.31, held at 120 by 40 with `--mode accept-edits` and AG22's `--settings`, no hooks acting; model Gemini 4 Hydrogen at low.
- **Question:** "Question 1/1: …" with "> 1. Tea", "2. Coffee", "3. Write-in..." and "↑/↓ Navigate · enter Select · esc Skip". Writing `2` alone, with no Enter, chose Coffee: the menu closed and the history showed "> Coffee".
- **Subagent panel:** drawn above the input box, each row behind a "┃" bar: "self needs approval for Bash", a rule, "● Bash(Get-Date -Format yyyy)", "ctrl+k approve · alt+j manage". The parent's status line read "? for shortcuts … · 1 subagent(s)", so the input box looked ready while the subagent waited; the agent row below the box ticked ("Blocked · Bash · 3s"). Alt+J opened the subagent's view with "⚠ Approval Required", "1. Yes, approve" and "2. No, deny"; Esc there kept the view open, and Ctrl+K approved it from that view; a second Esc returned to the conversation, where the subagent's result followed.
- **Long command:** a command longer than a row wraps under "Requesting permission for:", and options 2 and 3 wrap too, each quoting the command's first 70 or so characters cut with "...". Continuation rows start in column 0.
- **Deny:** `4` on the prompt showed "User declined the tool call" and then "Interrupted · What should Antigravity CLI do instead?": a denial ends the turn.
- **Reason:** in `auto` (Shift+Tab from `accept-edits`), three commands asked to run with `BypassSandbox: true` ran with no prompt, so AG18's "Reason: …" prompt was not seen again.
- **Limits:** one run; a multi-select question and a question with several pages were not tried.

## AG31. `/model`, `/compact`, `agy usage` and context sizes, 2026-12-15

- **Version:** `agy` 1.5.31, held at 120 by 40 with `--mode accept-edits` and AG22's `--settings`, no hooks acting; model Gemini 4 Hydrogen at low; one one-word turn.
- **`/model`:** typed alone, it opens "Switch Model" (a search field, the models with "(current)", an effort slider moved with ←/→, "enter Select · esc Go Back"); typed with an ID, `/model gemini-4-hydrogen-medium`, its completion row "Gemini 4 Hydrogen (Medium)  gemini-4-hydrogen-medium" and Enter print "Model set to Gemini 4 Hydrogen (Medium)" and change the status line. Either way it rewrites `"model"` in the operator's `~/.gemini/antigravity-cli/settings.json` (here from "Gemini 4 Neon (Medium)" to "Gemini 4 Hydrogen (Medium)"): the default of every later `agy`. A resume with `--conversation <id> --model gemini-4-neon-low` ran Neon low and left the file unchanged (AG25).
- **`/compact`:** pasted with bracketed paste then Enter, it runs as the command (its completion row shows first): "Conversation compacted · 3 steps summarized · context 14.2k → ~18.0k (549 summary)". The transcript gets a `USER_INPUT` step whose request is `/compact` and a `CHECKPOINT` step carrying the summarizing call's tokens (`input_tokens` 14,181, `output_tokens` 618).
- **Context:** each `PLANNER_RESPONSE` step carries `input_tokens`, `cache_read_tokens` and `output_tokens` of its model call; their sum before `/compact` (12.5k) is close to the screen's "context 14.2k", which also counts the `/compact` request.
- **`agy usage --json`:** one object whose `command.data.groups[]` each have a `name` ("Gemini Models", "Claude and GPT models"), a `description` naming its models ("Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (…)") and `buckets[]` of `id`, `name`, `window` (`5h`, `weekly`), `remaining_fraction` and, once used, `reset_time` (ISO). The text form (`response`) prints the same as tab-separated lines. It does not print the account.
- **Limits:** a used-up limit was not reached, to save the plan's usage, so how `agy` shows one on its screen, in its transcript or in `Stop` is still unknown; Volant Code reads a used-up bucket from `agy usage` at each turn end instead.

## AG33. ACP settings and resume, 2026-12-17

- **Setup.** Linux, `agy` 1.5.32, a scratch git repository under `.wip/`. Node started `agy acp` over stdio, sent `initialize` (protocol 1) and opened sessions with the repository as `cwd` and no MCP servers supplied. Each reopen used a fresh process after the previous one stopped. Checked the model on the reply steps in `transcript_full.jsonl`.
- **Direct switches.** After `session/new`, `session/set_mode` with `modeId: "accept-edits"` returned an empty result followed by `current_mode_update` and `config_option_update`. Setting `modelId: "gemini-4-hydrogen-low"` with `session/set_model` gave a Hydrogen Low reply. After `session/load`, a switch to Carbon Low gave a Carbon Low step. In another session, successive switches to Neon Medium, Hydrogen Low and Hydrogen Medium before sending gave a Hydrogen Medium reply.
- **Permissions.** The session offered `default`, `accept-edits` and `plan`. A request for `auto` after load failed with JSON-RPC error -32602 citing OS sandbox support or rollout. A prompt to run `git status --short` produced `session/request_permission` with the command, tool call ID and two options, `allow_once` and `reject_once`. Returning a canceled outcome produced a failed tool update and the prompt ended with `end_turn`.
- **Config options.** In a fresh session with form elicitation advertised, sent `session/set_config_option` with `sessionId`, `configId` and `value` for each change. The responses carried the updated options. Set `mode` to `accept-edits`, then `model` to `gemini-4-carbon`. The `thought_level` list lost `xhigh` and kept low, medium and high. Low succeeded, then xhigh failed with -32602. The next reply ran on Carbon Low.
- **Resume.** With that conversation ID, `session/resume` reported Neon High and `default`, the same settings as a fresh session. Another resume followed by a prompt without setting options produced a Neon High reply in the same transcript after Carbon Low. A client that wants to keep its choices needs to check them again on resume.
- **Limits.** One installation. No live switch during a running turn, permission grant, form answer, plan execution, report injection or recovery of a pending request tested. The resumed permission mode is the reported value. No tool was requested to test enforcement on resume.

## AG34. Bypass permissions and the IDE extension's Turbo, 2026-12-18

- **Question.** Can a running `agy acp` session enter or leave a mode that approves every request, as the Antigravity extension for VS Code switches a conversation to Turbo?
- **Extension.** `google.google-antigravity` 1.14.0 starts `agy --hub --hub-port=<port> --app_data_dir=antigravity` and shows the hub's web UI in a webview; its bundle holds no Turbo switch of its own. Its protobuf definitions name the setting: `AgentPermissionPreset` (`DEFAULT`, `REQUEST_REVIEW`, `VETTED`, `TURBO`, `AUTO`, `NONE`) and `CascadeCommandsAutoExecution` (`OFF`, `AUTO`, `EAGER`, `PROCEED_IN_SANDBOX`) in the language server's settings and cascade config. The extension calls the hub's Connect RPCs at `/exa.language_server_pb.LanguageServerService/<method>` with an `x-codeium-csrf-token` header; the `agy` 1.6.0 binary lists `SendUserCascadeMessage`, `UpdatePermissionSettings`, `SetUserSettings` and `GetPermissionSettings` among them. So Turbo is a language-server setting the hub's UI changes, not an ACP call.
- **ACP.** `agy acp` 1.6.0 on Linux, a scratch folder, `initialize` (protocol 1) then `session/new`, with and without `--dangerously-skip-permissions`: `modes.availableModes` and the `mode` config option both list only `default`, `accept-edits`, `auto` and `plan`; the other options are `model` and `thought_level`; `initialize` advertises no extension method. `session/set_config_option` with `configId: "mode"` set `auto`, `accept-edits`, `default` and `plan`, each confirmed by `current_mode_update` and `config_option_update`, and refused `turbo`, `yolo` and `bypassPermissions` with -32602 "Unknown mode". `agy acp --help` takes `--dangerously-skip-permissions` ("Auto-approve all tool permission requests") but no `--settings`. *On a 1.6.1 computer without the terminal sandbox, `auto` was not listed: [AG36](#ag36-auto-without-the-terminal-sandbox-2026-12-19).*
- **Consequence.** A structured session enters or leaves Bypass permissions only by a new `agy acp` process with or without the flag, resuming the conversation with `session/resume`. Reaching the hub's language server would need a process Volant Code does not run and an undocumented RPC.
- **Limits.** No prompt was sent; whether the flag still prompts for the system command denylist or `toolPermission: strict` was not tested. The hub's web UI was not driven, so which RPC its Turbo control sends is inferred from the RPC names.

## AG35. Typed `/model` and `/effort` in a held 1.6.1 session, 2026-12-18

- **Setup:** `agy` 1.6.1 on Linux with the operator's sign-in, `--no-server`, in a throwaway git folder outside any project, through node-pty and @xterm/headless at 120×40. `~/.gemini/antigravity-cli/settings.json` was copied before and restored byte for byte after (operator decision 2026-12-18). Each command was pasted, then Enter sent alone.
- **`/model <variant>`:** while typed, `agy` lists the completion ("> Gemini Hydrogen (Medium)  gemini-4-hydrogen-medium", "↑/↓ Navigate · enter Select · tab Complete") and its status line reads "esc to cancel". Enter runs it: "> /model" over "⎿  Model set to Gemini Hydrogen (Medium)", the header and the status line's right ("Gemini Hydrogen · medium") change. No confirmation was asked, also after a reply. An unknown ID prints "⎿  Invalid model "nope-9" (available: …)" and changes nothing. The settings file's `model` was rewritten, as AG31 found.
- **`/effort <level>`:** exists in 1.6.1 (and `--effort`): "⎿  Effort set to low"; an unknown level prints "Invalid effort "bogus" (valid: none, low, medium, high, xhigh, max)". It also rewrote the settings file's `model` ("Gemini Carbon (Low)"). Typed during a turn, it ran at once.
- **Where it is recorded:** neither command is written to the conversation's `transcript_full.jsonl` or to `cli.log`; `history.jsonl` records the typed text ("type": "slash_command") but not the reply. The echo shows only "> /model", without the ID. The status line is the one place that shows what runs now.
- **Clearing:** Ctrl+U empties the input box and its completion list; Esc closes the list and leaves the command in the box. A rerun with the settings file restored again checked this.
- **Recordings:** [screen-switchTyped.txt](../../packages/antigravity/src/test/fixtures/screen-switchTyped.txt) and [screen-switched.txt](../../packages/antigravity/src/test/fixtures/screen-switched.txt), blank rows collapsed, the account and the folder replaced.
- **Current use:** a terminal session's model and effort switch types `/model <variant>` (`switchVariant` in [switch.ts](../../packages/antigravity/src/terminal/switch.ts)) presses Enter only over its completion row under the input box, never on a turn's "esc to cancel", counts it once an idle input box shows and the status line names the variant, which an earlier reply on the screen cannot fake, and clears a command left in the box with Ctrl+U where nothing else was typed. Until a hook event after the switch names a model, the hooks' earlier model is not reported, nor after a server restart while the status line shows the recorded variant. Bypass permissions still restarts the session (AG34).

## AG36. Auto without the terminal sandbox, 2026-12-19

- **Question.** Why did two structured starts in Auto fail with "Antigravity does not offer permission mode auto here" during an acceptance run, while Accept edits started?
- **Setup.** `agy` 1.6.1 on Linux (Ubuntu kernel 7.3.0) with the operator's sign-in. A Node script started `agy acp`, sent `initialize` (protocol 1), opened a session, waited 4 s for updates, then sent `session/set_config_option` with `configId: "mode"`, `value: "auto"`. Three opens: `session/new` in a fresh folder under `/tmp`, `session/resume` of that conversation, and `session/new` in a folder listed in `trustedWorkspaces`.
- **ACP.** Each open returned `modes.availableModes` and the `mode` config option with only `default`, `accept-edits` and `plan`, current `default`. No update in the next 4 s added a mode. Setting `auto` failed with -32602 "Auto mode is not available: it needs the OS terminal sandbox and may not be rolled out to you yet". The binary holds a second form: "admin controls may disallow Auto mode without sandbox, could not be verified, or Auto mode may not be rolled out to you yet".
- **Cause.** Every `agy` process since 2026-12-16, terminal and ACP, logged "Terminal sandbox unavailable: AppArmor restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1; fix: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 or add an AppArmor profile granting userns)" in `~/.gemini/antigravity-cli/log`. The sysctl read 1. On this computer, Auto was missing whatever the folder, its trust or resume.
- **Terminal.** In the trusted folder, `agy --mode auto` started with no message and a status line naming no mode, which is `default` (AG8); `--mode accept-edits` showed "accept-edits · Gemini Carbon · medium".
- **Consequence.** On such a computer an Antigravity session cannot run Auto: a structured start must refuse it, and a terminal start runs `default`, which asks before edits and commands. Antigravity's log suggests the sysctl or an AppArmor profile to restore its sandbox; neither was tried.
- **Limits.** One computer. AG34's `auto` listing on 1.6.0 was not reproduced, and why it differed is unknown. Whether Auto appears once the sandbox works, and whether the account's rollout also gates it, were not tested.

## AG37. A subagent's transcript and its end, 2026-12-20

- **Source.** The recorded conversations under `~/.gemini/antigravity-cli/brain/` on the operator's computer, 2026-12-02 to 2026-12-21 (`agy` 1.5.22 to 1.6.1): the eight parents whose transcripts hold an `invoke_subagent` call, and their eight subagents. Records only; no `agy` was run.
- **Where.** The step after each `invoke_subagent` call is a `GENERIC` step "Created the following subagent:" with a JSON object holding the subagent's `conversationId`, a `logAbsoluteUri` naming its `transcript.jsonl`, and its `workspaceUris`. Every subagent had its own `brain/<conversationId>/.system_generated/logs/` with both `transcript.jsonl` and `transcript_full.jsonl`, the same steps in each, as AG11 found for a parent; `transcript_full.jsonl` is the one to read.
- **Start.** Each subagent's step 0 is a `SYSTEM_MESSAGE` from the parent, `[Message] timestamp=… sender=<parent conversation> priority=MESSAGE_PRIORITY_HIGH content=<the call's Prompt>`, so the assignment shows twice: in the parent's call and as the subagent's first step.
- **End.** Each subagent ended with a `send_message` call whose `Recipient` is the parent and `Message` its answer, a `GENERIC` "Message sent to …" step, and a last `PLANNER_RESPONSE` with text and no call. `carried` shows the `send_message` call as a tool line only, losing the answer.
- **The parent.** The answer reaches the parent as a `SYSTEM_MESSAGE` with `sender=<subagent conversation>` and the answer as `content`. A parent also gets `sender=system` notices, such as "All your subagents and background tasks have been stopped due to server restart", and, in three parents, messages whose sender was the parent's own ID.
- **Nesting.** None of the eight subagents called `invoke_subagent`; a nested subagent's records were not seen.
- **Timing.** A subagent's transcript is written by the time its parent's next step is; each file's modification time was its last step's. Whether its steps are written as they happen, as AG11 measured for a parent, cannot be told from records; live acceptance checks it.
- **Consequence.** A subagent is listed from the call and the created step, its conversation read from its own `transcript_full.jsonl` with the parent's prompt shown once and each `send_message` shown as its text. It is finished once the parent holds its message and its own last step is a reply with no call; while it runs, only the launch's hooks show it (AG26).
- **Limits.** Eight short subagents, each sending one message; a subagent that messages its parent more than once, or is stopped, was not recorded.

## Proposal: one structured interface for every provider, 2026-12-02

Not adopted. The operator must be able to work in a session's console at any time, mid-turn included: answer permission prompts, change the model or effort, drill into subagents. So a held process owns each Claude and Antigravity session, and Volant Code only watches it (AG4, AG13); Codex alone serves a structured client and a terminal at once. Each provider then reads its own sources (hooks, transcript, screen, app-server events) and feeds one common interface. The provider contracts ([provider.ts](../../packages/domain/src/contract/harness.ts), [conversation.ts](../../packages/domain/src/contract/conversation.ts)) already have most of it: `ConversationSink` for conversation items, `HarnessSessionView` for pending interactions and `SessionOps.answer` for answers. The findings above suggest three additions:

- **One interaction shape.** A held session's prompt can be described from its `PreToolUse` hook (tool, arguments, question, options; AG9, AG10, AG13), so the terminal-prompt shape can become the same request with options as Codex's. Only delivering the answer stays with the provider: an app-server call for Codex, a keystroke for a held session (AG13).
- **Session settings as observations.** Model, effort and mode change in the console without a hook (AG13), so a provider reports them as observed facts from its hooks, transcript or status line, not only as launch options.
- **Subagent activity.** A subagent's hooks carry its own ID and its parent's (AG13). A provider reports its activity as items tagged with the subagent, and keeps its `Stop` out of the parent's turn state, which ends only at the parent's `Stop` with `fullyIdle: true`.
- **Messages through hooks.** A held Antigravity session can take a message's text from a hook's answer: at the next model call while a turn runs, or after a one-character typed line when idle (AG14). Guarded typing then carries at most that line, and the provider confirms delivery from the transcript's `SYSTEM_SDK` step.
