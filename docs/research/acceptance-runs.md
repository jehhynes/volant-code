# Live acceptance runs

Recorded live acceptance runs with dates, CLI/browser versions, and results.

## Entries

- [M84. Live acceptance of Code Mode sessions, 2026-11-19](#m84-live-acceptance-of-code-mode-sessions-2026-11-19)
- [M112. Linux shared features and Codex acceptance, 2026-11-20](#m112-linux-shared-features-and-codex-acceptance-2026-11-20)
- [M114. Linux terminal and desktop acceptance, 2026-11-20](#m114-linux-terminal-and-desktop-acceptance-2026-11-20)
- [M187. Live acceptance of structured Claude replies as they are written, 2026-12-11](#m187-live-acceptance-of-structured-claude-replies-as-they-are-written-2026-12-11)
- [AG28. Live acceptance of Antigravity sessions, 2026-12-14](#ag28-live-acceptance-of-antigravity-sessions-2026-12-14)
- [AG30. Live acceptance of Antigravity permission and question cards, 2026-12-15](#ag30-live-acceptance-of-antigravity-permission-and-question-cards-2026-12-15)
- [AG32. Live acceptance of Antigravity model switches, usage, compaction and handoffs, 2026-12-15](#ag32-live-acceptance-of-antigravity-model-switches-usage-compaction-and-handoffs-2026-12-15)
- [M200. Live acceptance of the report credential, 2026-12-15](#m200-live-acceptance-of-the-report-credential-2026-12-15)
- [Codex launch credentials, 2026-12-17](#codex-launch-credentials-2026-12-17)
- [AG34. Structured Antigravity sessions, 2026-12-17](#ag34-structured-antigravity-sessions-2026-12-17)
- [Session permission modes, 2026-12-17](#session-permission-modes-2026-12-17)

## M84. Live acceptance of Code Mode sessions, 2026-11-19

- **Versions:** Claude Code CLI 2.1.328, on Windows 11 Pro 10.0.26300; VS Code 1.146.0 with the Claude Code extension 2.1.328, which Code Mode sessions do not use; Windows Terminal 1.24.12741.0; Node.js 24.14.0.
- **Setup:** the operator ran it by hand on their own installed extension and dock, not an isolated acceptance home: the VSIX with Code Mode sessions installed (server restarted at 10:27 local), the dock published at 10:47, and `sessions.codeMode` on in their Volant Code `settings.json`, with `sessions.installHooks` on and the server's default 4-hour idle limit, since replaced by a fixed 1-hour limit (M82). Each result below is what the operator saw.
- **Start: pass.** An ad-hoc Claude session started in Code Mode in the terminal holder; Open in terminal showed Code Mode's `is on` line (M63).
- **Gateway: pass.** The session's `/status` showed the direct Anthropic API and the subscription sign-in, not the operator's local gateway (M64).
- **Attach in Windows Terminal: pass.** Closing the terminal tab and opening it again replayed the screen as Claude drew it; typing, Shift+Tab and Esc reached Claude.
- **Attach in VS Code's terminal: pass.** Open in terminal from VS Code replayed the screen, and keys reached Claude.
- **Question: pass.** A session's `AskUserQuestion` was answered in its attached terminal; the dock row showed it waiting, then working.
- **Stop: pass.** Stop on an idle session ended it; its terminal offered to resume, and Enter resumed the same conversation.
- **Held sessions: pass.** The dock's Held Sessions window and `server.js holder list` listed the session and could stop it.
- **Server restart: pass.** A VS Code window reload, which restarted the server, during a turn running `sleep 60` left the session running, and it reported done.
- **Holder loss: pass.** Killing the holder process with `Stop-Process -Force` during a turn made the work item blocked with "The terminal holder stopped."; Open in terminal resumed the session in a new holder.
- **Delete: pass.** Deleting the work item while its terminal was attached ended the session.
- **File links:** how the attached terminals show a session's Markdown file links is recorded in M83.
- **Pass criteria (plan E10, eye check):** the replay shows the screen as Claude drew it, and keys reach Claude, in Windows Terminal and in VS Code's terminal. **Passed** for the replay, typing, Shift+Tab and Esc; paste and Ctrl+O rest on M72's raw-mode client.
- **Not covered:** the idle limit, tested only in Vitest, which needs a server started by hand with `--code-mode-idle-ms`; an orphan in the Held Sessions window and `server.js holder list`; answering a question once in the item window and once in the terminal app; paste and Ctrl+O in either terminal; Claude runs nested in a session Volant Code started (M77); Linux. Steps 1–4 were not run step by step: ordinary background Claude and Codex sessions kept running unchanged during the run. M63, M65, M70 and M71 were not re-run as experiments on 2.1.328.

## M112. Linux shared features and Codex acceptance, 2026-11-20

- **Versions:** Linux x86_64 on Wayland, Node.js 24.22.1, .NET SDK 10.0.115, Codex CLI and isolated managed daemon 0.171.0; VS Code integration host 1.147.0. No live Claude session was run.
- **Setup:** isolated server apps, settings, scratch folders and Codex homes; temporary sign-in copies removed afterwards. No source polling or writes. Drivers and logs are under `.wip/linux-verification/` in the Linux verification checkouts.
- **Passed:** live Codex replies, paginated history, resume and reconnect; interrupting one thread leaves another working, an interrupted thread accepts a follow-up, and a turn survives client disconnect. Shared server routes keep `Repo` and `repo` separate, consolidate symlink retries, refuse a send from another folder, stream the reply and an owner/file artifact, and retain the reply across a server app restart. Seven Linux file-link checks passed. The real VS Code integration suite passed 108 tests. After platform-specific test corrections and excluding CUDA/TensorRT providers from the CPU voice bundle, `npm run verify` passed, including 636 dock tests. The packaged CPU ONNX runtime loaded Silero VAD.
- **Audio and desktop:** default microphone capture delivered data. With the distribution's `pactl` installed in `~/.local/bin`, the real other-recorder watcher detected capture starting and ending. The installed GNOME service answered `Terminals` but lacked `TerminalUnfocused` (M114 later saw the newer extension emit `TerminalUnfocused` in an isolated GNOME Shell; the installed service was not reloaded, so this result stands for it). The default voice models directory was absent (superseded by M113, which installed the models).
- **Limits:** a model-driven artifact probe timed out once; a retry passed. Closing a server app exposed a deferred-read race against its closed database. A shutdown guard passed both resolved/rejected-read regression cases, and the live artifact/restart probe then completed without those errors. No audible playback, speech recognition, voiceprint enrolment, room hold, spoken commands, barge-in, duplex or GPU recognition acceptance; no lock/sleep transition or graphical terminal, browser board or dock presentation acceptance. Passing injected tests does not prove these live paths.
- **Current use:** Linux verification of Codex and shared conversations. Superseded 2026-11-30: the voice process was removed and the web page dictates with the browser's own speech recognition (PRD R108, R110, R119), so the voice capture and microphone-use findings are historical.

## M114. Linux terminal and desktop acceptance, 2026-11-20

- **Versions:** Claude Code 2.1.329, GNOME Shell/Mutter 50.1, Node.js 24.22.1, VS Code integration build 1.147.0. Isolated homes, config folders, Claude runtime sockets and credentials; no source writes or operator-daemon changes.
- **Code Mode:** the Linux pseudo-terminal writes absolute-column moves (`CSI G`) between banner words. Removing them joined the words and made every start fail even with the positive banner on screen. Reading them as spacing, as with forward moves (`CSI C`), passes the captured-banner and encoded-refusal regressions. Direct subscription model turns were rate-limited; these parser checks do not prove acting turns.
- **Held-session mechanics:** the real built server and holder passed attach replay, typing/paste/control keys, stage/worktree reports from Bash mode, `/clear` identity and old-ID refusal, idle termination/resume, server restart with a command and subsequent report, holder death/recovery, Stop/Enter resume, attached-terminal end deferral, deletion, orphan listing/stopping and trust refusals. The ordinary background start reached the model limit and became blocked with `rate_limit`. Detailed evidence is `.wip/linux-acceptance/claude/report.md`.
- **Desktop:** a separate headless GNOME compositor loaded the current extension. A real Ptyxis window accepted virtual-keyboard text. Focusing and leaving it emitted `TerminalFocused` and `TerminalUnfocused`. The real dock, showing the recorded view over a loopback fixture server, occupied `(0,32,320,1048)`, moved to the right edge on a title drag, and widened from 320 to 421 pixels while keeping that edge. This proves native placement/input and fixture presentation, not real ticket actions. The operator's desktop was not reloaded.
- **Audio:** real default-device playback/drain and concurrent echo-cancelled capture passed with the recorded 24 kHz speech clip (112800 playback bytes, 70400 capture bytes). Captured audio was discarded. This is device transport, not an acoustic-quality or speech-API verdict.
- **Integration:** after isolating the compositor, giving the test window actual keyboard focus and cleaning up private test processes, the real host suite passed all 108 tests. The Linux profile uses `--password-store=basic` to avoid a new-keyring prompt. Successful close checks wait for their observable result under the test timeout. Earlier focus, keyring and per-user inotify failures are not acceptance evidence; the final recovery-follow-up run passed 108 (`/tmp/vc-recovery2-integration.log`).
- **Other limits:** the available preview profile had no GitHub sign-in or observed Volant Code marks; no authenticated live board interaction was verified. Spoken enrolment, acoustic barge-in/duplex, lock/sleep transitions and speech-API output remain incomplete. Normal Claude gateway acceptance is separate from direct Code Mode quota and is reported in its own evidence.

## M175. Live acceptance of structured Claude sessions, 2026-12-11

- **Setup:** an isolated built server (own `--home` and `--config`, page port 47720), Claude Code 2.1.346 with its normal sign-in and Haiku, a scratch git repo, Chromium through Playwright. `claude.mode` was `structured`, permission mode `manual`.
- **Start: pass.** New session showed Mode preset to Structured; the session started as a `claude -p` pipe program and showed a Bash permission card (Allow, Deny, Interrupt). Allow from the page ran the command and the reply followed.
- **Interrupt: pass.** Interrupt during a long reply ended the turn with "Interrupted." and the partial reply; the session went idle and took the next message.
- **Switch: pass.** The Console tab said the session runs structured and offered Open in terminal; the switch resumed the same conversation in Claude Code's terminal app (its folder trust and import prompts appeared there, as expected for a terminal leg). Run structured right after typing in the console was refused ("Someone typed in its console within the last minute") and succeeded a minute later.
- **Restart: pass.** With a permission card open, `server.js restart` took over; after a reload the card was still pending with its buttons, and Allow ran the command. A session whose terminal host was killed ended with "The terminal holder stopped" and resumed structured on the next message.
- **Not covered:** a real usage limit (gate G-L), AskUserQuestion and ExitPlanMode live (covered by recorded fixtures), background-work consent, Code Mode on.
- **Seen:** the "Interrupted." note is placed above the interrupted reply, which arrives from the transcript after it.

## M187. Live acceptance of structured Claude replies as they are written, 2026-12-11

- **Setup:** an isolated server built from the branch and installed into its own `--home` (own `--config`, page port 47626), Claude Code 2.1.346 with the operator's normal sign-in, Haiku 5.5, a scratch git repo, Chromium through the Playwright CLI. `claude.mode` was `structured`, permission mode `manual`. `~/.claude/settings.json` hashed the same before the run and after `--stop`.
- **Live text: pass.** A 1,500-word reply grew in the conversation every 250 ms (a page-side observer saw one change about every 250 ms for 7 s) and became its transcript copy in place at its end, with no second reply and no drop in its length.
- **Running tool: pass.** After Allow on a `sleep 12 && echo done` card, the turn row showed "Bash: sleep 12 && echo done" in place of "Thinking…", and went away with the turn.
- **Deny with a reason: pass.** A Deny with "Keep the README. Delete nothing; tell me the word lighthouse instead." reached Claude as "The operator denied this in Volant Code: …", and Claude kept the file and answered "lighthouse". Sent alone, as the whole denial message, the same words were read as tool output: Claude said it ignored them as not from the operator and asked again with another command.
- **Restart: pass.** `server.js restart` while a reply streamed; after a reload the reply was one transcript reply with its whole text, none left as a stream copy.
- **Switch: pass.** Open in terminal after the turns: the replies stayed the same seven, none duplicated by the terminal's screen; the terminal leg showed its folder trust prompt, which was not answered.
- **Not covered:** a reply of two text blocks (unit tests only), a stream copy whose process died before its transcript line.

## AG28. Live acceptance of Antigravity sessions, 2026-12-14

- **Setup:** an isolated server built from branch `agy-slice1`, installed into its own `--home` under the worktree's `.wip/` (page port 47720, extension port 47721, scratch `CLAUDE_CONFIG_DIR` and `CODEX_HOME`), `agy` 1.5.31 (it updated itself from 1.5.30 at the first launch) with the operator's sign-in, Gemini 4 Hydrogen at low effort, a scratch git repository, Chromium through the Playwright CLI. The server's hook entry went into the operator's `~/.gemini/config/hooks.json` and was removed when it stopped.
- **Pass:** Settings › Models and harnesses showed Antigravity Ready 1.5.31, signed in with Google OAuth, its models one row per family, Claude's hidden behind the Anthropic switch. An ad-hoc session started and was confirmed by its `SessionStart` hook; its instructions were injected (a `SYSTEM_SDK` step); its `stage` report ran with no prompt under the per-launch rule and was recorded; its `git status --short` waited on `agy`'s prompt, shown as Blocked on you, and `1` in the Console ran it; the reply showed. A message sent while a prompt was open and then while a command ran waited ("Waits: Antigravity is in its turn") and went once the turn ended. The composer's Stop sent one Esc and the turn ended ("Interrupted"), the session staying open. After `--stop` and a new server the session was still followed. Stop session ended the process; a message resumed it on its recorded variant, with the instructions injected again at the first model call, and the agent quoted its exact report command. A plain `agy` started in another folder while the entry was installed wrote no event, got no injection and left no launch file.
- **Defect found and fixed:** the Console's width, which the holder's terminal takes when it attaches, cut the interrupt note short, so the observer missed it; it now matches the note's start.
- **Not run:** a `/compact` from the page (the test's shell rewrote `/compact` into a path before it reached the page), a handoff to Claude (the isolated Claude home was signed out), and an App turn beside the session (needs the operator).

## AG30. Live acceptance of Antigravity permission and question cards, 2026-12-15

- **Setup:** as AG28, built from branch `agy-slice2` (page port 47731, no extension port), `agy` 1.5.31, Gemini 4 Hydrogen at medium effort, a scratch git repository, Chromium through the Playwright CLI at desktop width.
- **Pass:** a command's prompt showed as a permission card naming `run_command` and the command, with Allow once, Allow in this conversation, Always allow (saved in `agy`'s settings.json) and Deny; a message sent meanwhile showed "Waits for your answer to the permission prompt". Allow once ran the command, noted "You allowed run_command: … (from Windows · Chrome)", and the held message went after it. Deny ended the turn and noted "You denied …". The same prompt answered with `1` in the Console ended the card with "Answered in the Console: …". A native `ask_question` menu showed as a prompt card with Tea and Coffee (no Write-in); Coffee pressed `2` and the agent replied "You selected Coffee". A subagent's approval panel showed as a card "Antigravity's self asks to use Bash" with Approve, which pressed Ctrl+K; the subagent ran and its result came back. After `server.js restart` with a card open and a page reload, the card was there, Allow once answered it, and one note was written. Settings › Triage offered Claude and Codex only.
- **Not run:** the `auto` mode's "Reason:" prompt (not raised, AG29), a phone-width page, and "Always allow" (it would write the operator's `agy` settings.json).

## AG32. Live acceptance of Antigravity model switches, usage, compaction and handoffs, 2026-12-15

- **Setup:** as AG28, built from branch `agy-slice3` (page port 47741, no extension port, the operator's Claude sign-in, a scratch `CODEX_HOME`), `agy` 1.5.31, Claude Code 2.1.348, Gemini 4 Hydrogen at low effort, scratch git repositories, Chromium through the Playwright CLI at desktop width.
- **Pass:** the context dialog showed "1% of context used · 14k of 1M tokens", the last reply's tokens, and Plan usage with Gemini's 5-hour and Weekly windows and the Claude and GPT group's, each with its reset. Compact… sent `/compact`, which ran as the command and showed as a message; the ring then read unknown until the next reply. An effort pick (Low → Medium) asked "This stops this session and resumes it in the terminal with Gemini 4 Hydrogen at Medium effort", restarted the session under a new launch, and the next turn's hooks named `gemini-4-hydrogen-medium`; a model pick (Neon) did the same with `gemini-4-neon-medium`. `agy`'s `settings.json` kept its hash through both. A handoff to Claude wrote a handoff file with every message and reply of the Antigravity session and started Claude on it (Claude then waited on its folder-trust prompt, declined, since trusting would write the operator's `~/.claude.json`); a handoff from a Claude session (in a folder Claude already trusts) to Antigravity started `agy` on the handoff file, and it answered from the carried history.
- **Fail, fixed after the run:** a second switch soon after a message was refused with "Someone typed in its console within the last minute.", because the restart read the terminal's last input, which the server's own typing sets; it now reads the last key a terminal typed (`keyAt`), as the usage-limit continue does too. Retry after the minute switched. The fix was not re-run live.
- **Not run:** a used-up usage limit (it would spend the plan), and a turn from the Antigravity App.

## M200. Live acceptance of the report credential, 2026-12-15

- **Setup:** Claude Code 2.1.348 (Haiku 5.5, Sonnet), Antigravity 1.5.31 (Gemini 4 Neon), the managed Codex 0.178.0 (GPT 6.0 Luna), Windows 11 Pro 10.0.26300. An isolated server with its own `--home` under `.wip/`, its own page and extension ports, the operator's own sign-ins in place (none copied), and the Claude, Codex and Antigravity hook files backed up and restored byte for byte. Codex ran through a wrapper on `harnesses.codex.path` that replaced Volant Code's `daemon start` and `proxy` with a private `app-server --listen unix://…` on its own socket, so the operator's daemon was never reached. Sessions were driven through the page routes; terminal Claude commands were typed in bash mode (`!`), and a process that outlived its session was a detached script started from the session's shell.
- **Two sessions per harness, each reporting as itself, and a forged report:** pass for terminal Claude, structured Claude, Antigravity and two threads of one Codex app-server; a report each session ran with the other's session ID was refused with the `foreign` line.
- **Ended session:** pass for terminal Claude and Codex: a process that outlived Stop was refused `ended`.
- **Rotation:** pass. After a held resume, a terminal model switch (stop and resume on Sonnet, then Haiku) and a Codex resume (`resumeThread` then `follow`), the new process reported and a replay with the old credential was refused `invalid`.
- **Server-only restart:** pass. Both terminal Claude sessions and a Codex thread reported again; a Codex thread whose Console was open across the restart was refused `invalid` and reported again after Stop and resume.
- **Codex app-server restart:** pass. A thread reported again after its app-server was ended and Volant Code joined it on a new one.
- **Delegated callers:** a Claude Task subagent's report was recorded as its session. P5: a Codex subagent thread (`spawn_agent`) inherits its parent's override; its report was recorded as the parent's.
- **Not run:** `/clear`, `/branch` and `/resume` (a report after `/clear` was recorded, but the stored native ID did not change, so the roster adoption path was not exercised), a nested `claude -p --resume`, and an outside `codex resume --remote` at the rejoin (the Console case shows the same subscription rule).

## Codex launch credentials, 2026-12-17

- Windows, Codex CLI 0.177.4, Node.js 26.14.0. Isolated app-server over stdio, scratch database and Volant Code folder, no browser or model call.
- A thread ran a shell command at start and after a fresh Volant Code runner rejoined it on the same subscription, where Codex keeps the previous environment. Both times the report and session command checks accepted the shell's credential.
- This exercises the retained environment from M200. A full server handover with an open Console and an active model turn was not run.

## AG34. Structured Antigravity sessions, 2026-12-17

Linux, agy 1.5.32 and Chrome 158.0.8127.107. The isolated server used a scratch Git repository and a temporary polling fallback for file watches because even a standalone Node watch returned EMFILE. The fallback stayed outside the build.

- A new session opened in structured mode on Hydrogen Low. At phone width (390 × 844), a follow-up waited behind a permission card for `git status --short`. Deny released the follow-up once.
- The desktop model control changed the running conversation to Carbon Low. The transcript confirmed the next turn used it. After stop and resume, the agent recalled the previous reply and retained Carbon Low.
- Restarting the server with a report command awaiting permission restored the card. Allow once on the phone let the session report its stage. No browser console errors appeared.
- Direct ACP checks covered a question form and effort changes. This run did not exercise those in the browser, idle release, other harnesses or source ingestion.

## Session permission modes, 2026-12-17

- **Setup.** Linux, Chrome 158 at desktop and iPhone 13 sizes, Claude Code 2.1.346, Codex 0.178.0 and Antigravity 1.5.32. Used a scratch repository, a separate Volant Code install and temporary Claude and Codex sign-ins. Linux returned `EMFILE` from `fs.watch` during the first run, so that server polled its own settings file and ran without activity watching. Repeated the structured checks with native watchers on build `9a25d09c18abe844` in a fresh isolated install. The rebased build `c664367257e139a7` passed the same checks with built-in settings polling while the activity watcher reported `EMFILE`.
- **Structured sessions.** Started each harness in Plan, changed Claude to Accept edits, Antigravity to Default and Codex to Do not ask, and saw the selected mode after Stop and Resume. Each refused an unsupported mode with its last mode intact. Checked both desktop and phone controls. Antigravity's live model switch kept the permission mode. Verified the other sessions kept their stored modes. The automated checks cover pending permission requests.
- **Terminal sessions.** Cancelled Antigravity's restart confirmation and saw Plan stay selected. Confirmed on the next attempt and saw the resumed session adopt Accept edits. Claude blocked a switch during a startup prompt and again after recent Console input. Retested in a separate scratch repository with an empty terminal session because Claude had reached its weekly limit. Cancelling kept Plan selected. Confirming restarted the session and both the page and Claude’s own terminal showed Accept edits. This run used the settings polling fallback because native watches returned EMFILE.
- **Claude terminal follow-up.** With Claude Code 2.1.352 and the operator’s configured local proxy, a Plan turn returned 5412. Cancelling the restart kept Plan selected. Confirming resumed the conversation in Accept edits. Asked to triple the previous answer, Claude returned 16236. The page retained Accept edits. Direct sign-in still reported a weekly limit. The isolated server used the same settings polling fallback.
