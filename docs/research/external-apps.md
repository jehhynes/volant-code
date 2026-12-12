# External apps

Dated source inspections of other open-source apps that manage Claude Code, Codex and Antigravity sessions, recording how they solve problems Volant Code also solves. Each entry records the date, the repositories and commits read, the method, the result and its limits. An entry describes another app's code, not Claude Code's, Codex's or Antigravity's verified behavior: a mechanism found here needs an experiment recorded in the [research hub](README.md) before Volant Code relies on it.

## Entries

- [X1. Structured view and the agent's own terminal on one session, 2026-12-02](#x1-structured-view-and-the-agents-own-terminal-on-one-session-2026-12-02)
- [X2. Reading the reply's text from the screen, 2026-12-02](#x2-reading-the-replys-text-from-the-screen-2026-12-02)
- [X3. Typing into the agent's terminal app safely, 2026-12-02](#x3-typing-into-the-agents-terminal-app-safely-2026-12-02)
- [X4. Codex: a second client on the app-server, 2026-12-02](#x4-codex-a-second-client-on-the-app-server-2026-12-02)
- [X5. Antigravity (`agy`), 2026-12-02](#x5-antigravity-agy-2026-12-02)
- [X6. Other ways to get structured data, 2026-12-02](#x6-other-ways-to-get-structured-data-2026-12-02)
- [Implications for Volant Code](#implications-for-volant-code)

## X1. Structured view and the agent's own terminal on one session, 2026-12-02

- **Question.** Which apps show, for one live session and at the same time, a structured view (messages, approvals, status) and the agent's own interactive terminal app that the operator can type into, as Volant Code does, and how?
- **Sources.** Candidates from five catalogs, read on 2026-12-02: [andyrewlee/awesome-agent-orchestrators](https://github.com/andyrewlee/awesome-agent-orchestrators), [Agent-Analytics/awesome-multi-agent-orchestrators](https://github.com/Agent-Analytics/awesome-multi-agent-orchestrators), [bradAGI/awesome-cli-coding-agents](https://github.com/bradAGI/awesome-cli-coding-agents), [hesreallyhim/awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code) and [ohong/awesome-coding-ai](https://github.com/ohong/awesome-coding-ai). The catalogs list about 250 apps; 60 were chosen whose descriptions name a GUI or web view together with a terminal, ticket intake or Antigravity, plus the most-starred.
- **Method.** A shallow clone of each repository at the commit named below, read and searched (pseudo-terminal, tmux, transcript paths, hooks, `stream-json`, app-server, ACP, bracketed paste, screen parsing) until the code path was clear. Nothing was built or run, so every result is what the code does, not observed behavior.
- **Classes.** Structured source: the transcript or session file of the interactive session, hooks, headless JSON (`claude -p --output-format stream-json`, `codex exec --json`, `agy -p`), an SDK, Codex's app-server, ACP, or the screen. Terminal: the agent's own terminal app in a pseudo-terminal or tmux, a plain shell, or none. Same session at once: yes, switch (one mode at a time on one session ID), or no.

| App | Commit | Structured source | Terminal | Same session at once |
|---|---|---|---|---|
| munvard/dockterm | 2ec3f5d | Claude transcript, screen, `~/.claude/sessions/<pid>.json` | Claude in node-pty | Yes |
| cyl-castillo/agent-console | 33040bf | Hooks, transcript or rollout | Agent in portable-pty | Yes |
| 0-AI-UG/cate | 61fd4f0 | Hooks, each CLI's session store | Agents in node-pty | Yes |
| k-k1/agent-fleet | babd605 | Transcript, hooks, screen; Codex app-server in its managed mode | Agents in tmux | Yes for Claude and agy; switch for Codex |
| SirAllap/agentglass | 7fd98de | Transcript, hooks, screen; Codex and agy headless | Claude in tmux | Yes for Claude |
| receptron/mulmoterminal | 19fdc78 | Transcript and hooks per agent | Agents in node-pty over tmux | Yes |
| Ark0N/Codeman | 6db166f | Claude hooks and transcript; screen for other agents | Agents in tmux | Yes |
| glmn-ai/neurosquad-cli | a91269f | Hooks, transcript for status | Agents in node-pty | Yes, status and approvals only |
| rookedsysc/kanvibe | 2266b91 | Session files, screen, hooks, Codex app-server socket | Agents in tmux, zellij or herdr | Yes |
| jatoran/swe-mux | fd9a2e5 | Session files, hooks | Agents in a pseudo-terminal | Yes |
| simion/termic | 81fd59b | Session files, hooks, OSC | Agents in portable-pty | Yes, on its phone client |
| stablyai/orca | bab85798 | Transcript, hooks, OSC 7501; separate chat mode over stream-json, app-server or ACP | Agents in a pseudo-terminal | Yes; chat mode is a switch |
| manaflow-ai/cmux | 1d4e8127 | Transcript, hook store, screen preview; separate chat mode | Agents in Ghostty panes | Yes |
| nimbalyst/nimbalyst | cbe36c6 | Claude: local API proxy, `~/.claude/sessions/<pid>.json`, PreToolUse hook; Codex app-server | Claude in node-pty | Yes, Claude only |
| happier-dev/happier | 690e7b60 | Claude: hooks, transcript, screen; Codex app-server; ACP | Agents in tmux, zellij, herdr or a Windows console | Yes for Claude (feature-gated) and Codex |
| rustykuntz/clideck | f00ec91 | Hooks, Codex rollout, screen | Agents in node-pty | Yes, thin view |
| novadeck-org/novadeck | 83bbc25 | Hooks, transcript, status line, screen | Agents in node-pty | Yes |
| cvelasquez/agent-workbench | 094db7e | Transcript, status line, screen | Agents in node-pty | Yes |
| vilmire/adhdev | 0a72d1d | Transcript, agy's conversation database, screen | Agents in its session host | Yes |
| construct-worlds/construct | 5a0f387 | Transcript; headless alternative | Agents in portable-pty | Yes |
| prometeucorp/prometeu | 45ba5a2 | Hooks, agy's database; stream-json in chat mode | Agents in portable-pty | Yes in terminal mode |
| amirfish1/claude-command-center | 3f37424 | ACP or stream-json; transcript; agy's language server | The operator's own terminal app | Yes, once the terminal session registers |
| codealong/codealong | 63ffb68 | Transcript, agy's database and log | The operator's own terminal app | Yes |
| aannoo/hcom | 47e6d9f | Hooks | Agents in its own pseudo-terminal | Yes, no message view |
| scgopi/GraphCode | fe543bd | Hooks, transcript summary | Agents in zmx | Partly, a summary only |
| elirantutia/vibeyard | 7857659 | Hooks, Codex history | Agents in node-pty | Yes, events and status only |
| markes76/claude-code-gui | 8b32d19 | stream-json; every transcript in `~/.claude/projects` | Claude in node-pty | Loosely: the view is not bound to the terminal's session |
| slopus/happy | d57625f | Terminal mode: transcript, SessionStart hook; app mode: Agent SDK | Claude on the operator's terminal | Switch |
| SergKam/FlyCrys | f156ecc | stream-json | `claude --resume` in a VTE tab | Switch, optionally a fork |
| siteboon/claudecodeui | 64d2c97 | Agent SDK, Codex SDK | `claude --resume` or `codex resume` in a node-pty tab | Switch, no lock found |
| coollabsio/jean | e4fd082 | stream-json, app-server, `agy -p` | Agent in a pseudo-terminal | Switch |
| njbrake/agent-of-empires | d26f08f | ACP adapters | Agents in tmux | Switch, carrying the conversation |
| tlbx-ai/tlbx | fb4a1e7 | Codex app-server, Agent SDK, ACP | Agents in a pseudo-terminal | Switch for Codex |
| sesori-ai/sesori_apps_monorepo | 67c5f2f | stream-json, app-server, ACP | None | Switch, by importing sessions |
| Ivy-Interactive/Ivy-Tendril | ae5064b | stream-json jobs; screen in terminal mode | agy in a pseudo-terminal | Switch |
| kdlbs/kandev | 5351f73e | ACP, app-server; passthrough mode has a screen emulator and an idle timer | Agents in a pseudo-terminal in passthrough mode | No, one mode per profile |
| generalaction/emdash | 0a0a961 | ACP; hooks for terminal conversations | Agents in a pseudo-terminal | No, one mode per conversation |
| ParadevAI/Paradev (formerly superset-sh/superset) | 7ab06947 | Agent SDK, app-server, ACP; hooks for terminal agents | Agents in a pseudo-terminal | No |
| gaochaoqwe/poracode (a copy of Porabuild/Poracode, which returned 404) | f893b29 | ACP, app-server; status only for terminal threads | Agents in node-pty | No |
| mrmans0n/alas | 8526518 | ACP; hooks for terminal status | Agents in libghostty | No |
| yicheng47/runner | 91d2ce0 | Hooks, its own message bus | Agents in portable-pty | Terminal only |
| yuuichieguchi/Calyx | 81dc69a | Hooks, approval inbox | Agents in libghostty | Terminal only |
| CodefiLabs/tmuxlet | a12a831 | None; the agent writes its answer to a file | Agents in tmux | Terminal only |
| minchenlee/c9watch | c52d253 | Transcripts, hooks | Focuses the operator's terminal app | Monitor only |
| paseo, t3code, garcon, sillage, Podiom, zzunkie/yardlet, utensils/claudette, shengyanlin/claude-overlay, 777genius/agent-teams-ai, olympus-coder, Orkas, multica, AionUi, vibe-kanban, stravu/crystal, coder/mux | see note | SDK, stream-json, app-server or ACP | Plain shell or none | No |

Commits of the last row: getpaseo/paseo bb0a541, pingdotgg/t3code 8fc71a2e, cfal/garcon e4e474b, MarlBurroW/sillage 3033611, Podiom/Podiom d16a37e, zzunkie/yardlet 9b31633, utensils/claudette c654f6b, shengyanlin/claude-overlay de26d4c, 777genius/agent-teams-ai 6ba1704, martianacademy/olympus-coder 6c7d97a, Orkas-AI/Orkas a63d315, multica-ai/multica edac96c, iOfficeAI/AionUi e108b6b with iOfficeAI/AionCore 503a871, BloopAI/vibe-kanban 85f224c, stravu/crystal 1e18e0b (archived, succeeded by Nimbalyst), coder/mux 9679e9d (runs its own agent).

- **Result.** About 25 of the 60 show both on one session at once. They share Volant Code's design: the agent's terminal app in a pseudo-terminal or tmux; hooks to learn the session ID and state; a tail of the session's transcript for messages; the screen to decide when typing is safe. Most apps that show messages from the SDK, headless JSON, the app-server or ACP give the operator only a plain shell, or switch the session between the two modes.
- **Limits.** The 60 are a sample chosen from descriptions; the other catalog entries were not read. Shallow clones of the four largest repositories were limited to source files. Claims about Claude Code, Codex and agy that these apps' comments make are their authors' observations, not Volant Code's.

## X2. Reading the reply's text from the screen, 2026-12-02

- **Question.** Does any app read the agent's reply text from the terminal's screen, as Volant Code's early screen copy does (architecture.md § Conversation, Screen, an early copy), and how does it treat that text?
- **Method.** The X1 clones searched for screen parsers that extract reply text, by Claude Code's reply bullet `⏺` and by names such as `latestAgentText` and `streamingProse`, then the matches read.
- **Result.** Three of the 60 read reply text from the screen. None publishes it as a reply that must later be matched to its transcript copy or withdrawn:
  - **cmux** (manaflow-ai/cmux@1d4e8127, `Packages/Shared/CmuxAgentChat/Sources/CmuxAgentChat/Parsing/AgentChatProseScreenExtractor.swift`, `Streaming/AgentChatProseStreamer.swift`) shows a streaming preview of the answer in progress, taken from the screen above Claude Code's working line, because "the agent CLIs never write token-level prose to their JSONL transcript". The preview is a separate event, not a message: it is "cleared the instant the authoritative JSONL line lands" or the turn ends, "so it never duplicates a committed message", and the extractor returns nothing when it is unsure.
  - **clideck** (rustykuntz/clideck@f00ec91, `src/src/session.js#L346-L360`, `src/src/claude-provider.js#L13-L23`) sends the latest reply text on the screen as an `agent.update` preview while a Claude turn runs, and takes the final reply from the Stop hook's `last_assistant_message`: "the screen remains preview/menu input, never final-message truth" (`screenFinalFallback: false`). Every other agent it supports sets `streamsAgentTextFromScreen: false`.
  - **adhdev** (vilmire/adhdev@0a72d1d, `packages/daemon-core/src/providers/spec/antigravity-screen-messages.ts`) parses Claude's and Antigravity's replies from the screen as one of its sources, after a defect in which its last reply stayed blank while the reply sat on the screen.
- **What the others read from the screen.** Typing guards and prompts (X3), session matching (dockterm matches at least two screen lines against the project's transcripts), and state for agents with no other source (Codeman, Ivy-Tendril, kandev's passthrough mode).
- **Limits.** A parser that extracts reply text without the `⏺` glyph or those names could have been missed.
- **Current use:** the proposal in [Implications for Volant Code](#implications-for-volant-code).

## X3. Typing into the agent's terminal app safely, 2026-12-02

- **Question.** How do the X1 apps type a message from their GUI into a terminal session without typing over the operator or sending twice?
- **Result.** The guards recur across apps:
  - **Gate on state.** Type only when hooks report the agent idle, no permission prompt or menu shows and the input box is empty (cate, hcom, prometeu, KanVibe, agent-of-empires). Happier (`unifiedTerminal/ownComposerDraftGuard.ts`) compares the input box with a log of text it typed itself: it clears its own leftover with Escape, at most twice, and never touches the operator's draft, retrying after 2 s and then every 30 s and telling the app. agentglass waits for two identical reads 60 ms apart; Happier for 800 ms of an unchanged box. agent-fleet refuses with HTTP 409 `composer_not_empty`. clideck refuses automated sends for 4 s after any key from the browser, and cancels a pending Enter when a key arrives between the paste and the Enter.
  - **Clearing a draft.** mulmoterminal (`server/backends/remoteHost/terminalInput.ts#L63-L71`) clears with Ctrl-C, only for a Claude session that hooks saw finish a turn, because "Ctrl-U and Ctrl-A/Ctrl-K only clear the current VISUAL row and leave a wrapped draft behind", which its author measured against a live Claude Code. Volant Code clears with Ctrl+U (M90 in [claude-code-terminal.md](claude-code-terminal.md)), which M90 tested on pasted lines and a pasted long line, not on a typed line that wraps.
  - **Paste, then Enter.** The apps paste the text, most as one bracketed paste, and send Enter in a separate write: after the paste shows in the input box, including Claude Code's `[Pasted text #N]` and `[Image #N]` placeholders (Orca, KanVibe, Happier), after the terminal echoes output (cate, construct, Termic), or after a delay (agent-console 80 ms, dockterm 70 ms, Termic 450 ms, Nimbalyst about 1 ms per 100 bytes). A bare slash command gets a trailing space so an open completion list cannot swallow the Enter (mulmoterminal, Nimbalyst). swe-mux waits 8 s before a first prompt and Codeman resends Enter while the prompt still sits in the box, because Claude Code ignored Enter until its input box was drawn.
  - **Confirmation.** A turn-start hook (cate, within 10 s), a UserPromptSubmit hook whose `prompt` matches (clideck, Happier), or the transcript (agent-fleet, Happier). A send that cannot be confirmed is reported as uncertain and never typed again (KanVibe, clideck, cmux). Volant Code confirms from the transcript and settles an unclear send from the screen (architecture.md § Typing a message), as these do.
  - **Answers.** Permission prompts and questions are answered with the agent's own keys, chosen by the option's label rather than its position (agent-fleet), one key per write (neurosquad), or through a blocking PermissionRequest hook that falls back to the terminal's own prompt when the app does not answer (agent-console after 90 s, Calyx, Happier).
  - **Bypassing the terminal for the text.** novadeck, hcom, multica and yardlet deliver an Antigravity message's text through a hook's answer (`injectSteps` from PreInvocation, or a Stop hook that continues) and type at most a short wake line into the terminal. [antigravity.md](antigravity.md) AG14 tested both on agy 1.5.22.
- **Limits.** The delays and gates are these apps' choices, measured, where measured, on their authors' versions.

## X4. Codex: a second client on the app-server, 2026-12-02

- **Result.** Two apps attach Codex's terminal app to a thread that a structured client also drives, as Volant Code does (M108 in [codex.md](codex.md)): Happier starts `codex app-server --listen unix://<private dir>/app-server.sock`, records the endpoint per session under a file lock and attaches `codex --remote <endpoint> --cd <dir> resume <id>` (happier-dev/happier@690e7b60, `apps/cli/src/backends/codex/localControl/`); KanVibe joins the terminal's own app-server, from its `--remote unix://` argument or the default `~/.codex/app-server-control/app-server-control.sock`, and calls `turn/start` after checking the thread is idle or active.
- **Counter-finding.** agent-fleet never attaches the terminal app with `--remote`: its comment (k-k1/agent-fleet@babd605, `workspace/agent/internal/agents/codex/program.go#L51-L56`) records that on Codex 0.157.1 and 0.158.0 the attached terminal "forwards none of the -c overrides" and starts its thread with `"cwd":null`, so the thread runs in the app-server's home and hooks never fire. Volant Code's server starts the thread itself and the terminal only joins it, which M108 verified on 0.171.0; a thread the terminal starts was not tested there.
- **Other techniques.** agent-fleet watches a running thread through a second, read-only app-server connection's `thread/resume`; t3code tells the operator to quit the other client on error −32600 (an active writer); tlbx refuses a handoff while a turn or an approval is open.

## X5. Antigravity (`agy`), 2026-12-02

- **Product.** Google's Antigravity CLI, `agy`, replaced Gemini CLI for Pro, Ultra and free users on 2026-06-18 ([Google Developers Blog](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)). Its documented interfaces ([headless](https://antigravity.google/docs/cli/headless), [ACP](https://antigravity.google/docs/ide/extensions/acp/), [hooks](https://antigravity.google/docs/hooks.md), [conversations](https://antigravity.google/docs/cli/conversations.md)): `agy -p` with `--output-format json|stream-json` and `--input-format stream-json`; `agy acp`, a stdio ACP server that loads and resumes conversations and steers a running turn; hooks SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation and Stop, whose input carries `conversationId` and `transcriptPath`; resume with `--conversation <id>`. Its only documented second client of a live terminal session is Remote Control, through Google's web dashboard; no local attach like Codex's `resume --remote` is documented.
- **What the apps rely on.** Read from the X1 apps' code (adhdev, novadeck, agent-workbench, construct, prometeu, mulmoterminal, Termic, codealong, claude-command-center, emdash, multica):
  - The live transcript `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`, one line per step, written during a turn (agent-fleet); the per-conversation SQLite database `conversations/<id>.db` with protobuf payloads (`.pb` before 1.2.2); the process log `log/cli-*.log`.
  - No `--session-id`: the conversation ID is read from a per-launch `--log-file`, whose `Created|Streaming conversation <uuid>` lines also follow `/clear` and `/resume` (agent-workbench, construct, runner); from the `presence/<id>.lock` file a process holds open (codealong); or from a new `brain` folder, refusing when two appear (mulmoterminal).
  - Hooks in `.agents/hooks.json`, `~/.gemini/config/hooks.json` or a plugin's `hooks.json`; one malformed entry makes agy drop the whole file (mulmoterminal). agy treats an empty PreToolUse answer as a denial, so apps answer `{"decision":"ask"}` (novadeck, agent-fleet on 1.4.4). On 1.5.22, `{}` denied and both `ask` and printing nothing left the normal flow ([antigravity.md](antigravity.md) AG9, AG14). Stop's `fullyIdle: true` marks a turn's end (emdash).
  - claude-command-center runs a turn in a live terminal session by calling `SendUserCascadeMessage` on the language server each agy process runs, whose address and token it learns only when the agent runs one of its commands.
- **Limits.** agy was not installed or run; Windows paths and whether a headless or ACP client may open a conversation a terminal holds were not established. Full notes: the official documents linked above. [antigravity.md](antigravity.md) later ran agy 1.5.22 on Windows: a second writer on a held conversation splits its history (AG4), and an ACP client that only loads it gets a snapshot (AG5).

## X6. Other ways to get structured data, 2026-12-02

- **Mode switch (Happy).** slopus/happy@d57625f runs Claude Code's terminal app on the operator's own terminal and follows its transcript and a SessionStart hook. Any message from its phone app kills the terminal app with SIGTERM, even mid-turn, and continues the session through the Agent SDK with `resume`; a key in the terminal reverses it with `claude --resume <id>`. Both never run at once. Its fork Happier keeps this loop and adds the simultaneous mode of X1.
- **API proxy (Nimbalyst).** nimbalyst/nimbalyst@cbe36c6 points the terminal session's `ANTHROPIC_BASE_URL` at a local proxy that copies the response stream, so messages, tool calls and token use come from the API traffic rather than the transcript, and polls `~/.claude/sessions/<pid>.json` for `busy`, `shell`, `idle` or `waiting`. Code Mode does not start with a base URL other than the direct API (M64 in [claude-code.md](claude-code.md)), so Volant Code's Code Mode sessions cannot use this.
- **Program status (OSC 7501).** Orca reads a program's own state from OSC 7501 sequences in the terminal output once the terminal answers the protocol's query; its support table (stablyai/orca@bab85798, `src/main/agent-hooks/README.md`) lists Claude Code, live on 2.1.302 and supported since 2.1.295, as the richest reporter: state, the kind of block, one line of text, and subagents.
- **Forked terminal.** FlyCrys opens the terminal with `--fork-session`, so the terminal never writes to the session its headless chat drives.

## Implications for Volant Code

Proposal, not a decision; product.md (R96) and architecture.md still describe the screen copy.

- **Stop publishing screen copies of replies.** X2 found no app that publishes reply text read from the screen as a reply; the three that read it treat it as a preview that the authoritative copy clears (cmux, clideck) or as a fallback source (adhdev). Volant Code publishes a screen copy as a reply, matches it to its transcript copy by letters and digits through Markdown, links, nested list numbering and tables (M120, M130, M171 and M175 in [claude-code-terminal.md](claude-code-terminal.md)), withdraws it when no transcript copy comes, and takes over waiting copies after a server restart. M85 measured the gain at 0.6 s for one reply before a 6-second tool call. Dropping the screen copy would leave the transcript as the conversation's only source of replies; if early text is wanted, a preview like cmux's, shown apart from the conversation and cleared when the transcript line lands, needs none of the matching, withdrawal or restart handling.
- **Keep reading the screen for typing and prompts.** Every app that types into a terminal session reads its screen for the same guards Volant Code has (X3); that use is the norm.
- **Re-test the Ctrl+U clear on a typed draft that wraps** (X3, mulmoterminal's finding), and Codex's terminal app on a thread it starts itself (X4, agent-fleet's finding).
- **Consider OSC 7501** (X6) as a state source beside hooks, after an experiment recorded in the [research hub](README.md).
