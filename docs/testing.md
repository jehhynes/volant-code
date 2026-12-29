# Testing

Use automated checks for behavior and integration, and visual inspection for layout and styling.

## Required checks

| Change | Check |
|---|---|
| Executable code, while working | Pre-commit hook (`npm run verify:staged`) |
| Executable code, before handover and again if integration changes verified inputs | `npm run verify`, integration tests included |
| Every push (CI) | `npm run verify:full` on Linux, Windows and macOS, plus the packaged extension and plugin page module checks on Linux, unit tests on Node.js 24, and the npm package installed, updated and uninstalled on each system with Node.js 24 and 26 ([tests.yml](../.github/workflows/tests.yml), [macos.yml](../.github/workflows/macos.yml), [package.yml](../.github/workflows/package.yml)). The macOS run ends canceled, not failed, when GitHub had no runner for some of its jobs and the rest passed |
| Visible behavior, layout, styling or browser-specific functionality | [Browser preview](#browser-preview) and any applicable live checks |
| Browser extension messaging, embedded tabs, GitHub boards/layout, or manifests | Build, then `npm run check:extension --workspace @volant/web` |
| Plugin page modules, their serving, `exports.ts` or `plugin-call` | Build, then `npm run check:plugins --workspace @volant/web` (the built server runs the Week log fixture plugin in an isolated home; headless Chromium opens its app) |
| The npm package, `server.js setup`, `uninstall` or updates | Pack two versions, `npm run package -- 0.0.1` then `npm pack ./dist/npm`, and again with 0.0.2, then `node tools/check-package.mjs <0.0.1 .tgz> <0.0.2 .tgz>`; without `CI` set it leaves autostart alone |
| Transcript batching (`packages/core/src/transcript/jsonlFile.ts`) | `npm run check:transcript-load --workspace @volant/server` (fails if any read blocks the event loop >= 500 ms) |
| Runner, source fetch, or report path | [Live acceptance](#live-acceptance) |
| Markdown only | Check accuracy and links |

Follow the [CI results rule](../.agents/skills/volant-ship/SKILL.md#ci-results) for failures on `main`.

## Test layout and execution

- **Unit vs. integration:** Integration tests (`*.int.test.ts`) spawn real processes, pseudo-terminals, built bundles, or git repos. Every other test is a unit test: fast, in-process, with no fixed sleeps.
- **Source-direct unit tests:** `npm run test:unit` runs all workspace unit tests and `tools/test/` in one Vitest run without needing a build — a Vite plugin ([tools/vitest-source.ts](../tools/vitest-source.ts)) resolves workspace exports to their `source` entries. Build first before running integration tests or `npm test --workspace <name>`.
- **Time limits:** A unit test has Vitest's 5 s. Web's integration tests have 30 s however they are started, and CI and `npm run verify`'s integration run give every test 30 s. A run from the repository root ends with the tests that took over half their limit ([tools/vitest-near-limit.ts](../tools/vitest-near-limit.ts)): speed one up before load makes it fail at random.
- **Where tests live:** Place tests in a `test/` folder beside the source files they test (with fixtures in `test/fixtures/`), named after the source file they cover. Builds exclude `src/**/test/**`. Tests of built assets stay in a workspace's top-level `test/`; repo tool tests live in `tools/test/`.
- **Incremental verification:** `npm run verify` caches clean verified trees and only checks workspaces affected since the last passing ancestor (`npm run verify -- --force` runs everything). Once their build, typechecks and unit tests pass, it runs their integration tests alone, with CI set for GitHub Actions' timeouts and its check for processes left running. `npm run verify:staged` checks only staged workspaces and their dependents, without integration tests.
- **Test-only workspace deps:** Declare test-only `@volant/*` imports in `package.json` under `volant.testDependencies` to avoid build cycles; [tools/test-dependencies.mjs](../tools/test-dependencies.mjs) enforces this.

## Automated guards

`npm run verify` and the pre-commit hook also run:

- **Skill copies ([tools/skills.mjs](../tools/skills.mjs)):** The hook compares staged Volant skill files, including Markdown-only changes. Local verification and CI compare the checked-out files. [Regenerate copies](../AGENTS.md#editing-skills) after changing a source.
- **Website pages ([tools/site-content.mjs](../tools/site-content.mjs)):** Fails when a page in `docs/guide` is not listed once in its contents page, or a relative link or picture in `docs/guide` or `docs/site` names no file. Both read the checked-out files, so the hook can pass on a fix that is not staged; verification of the clean branch and CI vouch for the commit.
- **UI text ([tools/texts.mjs](../tools/texts.mjs)):** Fails on a text whose key ends in no kind or that no code uses, a contraction, a label that ends with a period, is not in sentence case or is over 40 characters, a `messages.ts` that is out of date, and a text written in code as a harness's or GitHub's field label, help, hint or option, or as a History entry's `text`.
- **Boundaries ([tools/boundaries.mjs](../tools/boundaries.mjs)):** Enforces workspace layer edges, composition roots, and no implementation names in shared production code ([architecture.md § Boundaries](architecture.md#boundaries)).
- **Blocked names ([tools/blocked-names.mjs](../tools/blocked-names.mjs)):** Fails if tracked/staged files contain any name in [tools/blocked-names.txt](../tools/blocked-names.txt).
- **Git config guard ([tools/git-guard.mjs](../tools/git-guard.mjs)):** Runs checks without caller `GIT_*` variables and fails if a test mutates shared git config (or HEAD/index during pre-commit).
- **Slice ownership (`packages/web`):** Web typecheck verifies slice ownership rules ([check-slice-ownership.mjs](../packages/web/scripts/check-slice-ownership.mjs)).
- **Tooltips (`packages/web`):** Web typecheck fails on a `title` attribute on an element, which the page's tooltip replaces with `data-tip`; an iframe's and an option's title stay ([check-tips.mjs](../packages/web/scripts/check-tips.mjs)).
- **UI text in code (`packages/web`):** Web typecheck fails on UI text written in the page's code, except in the folders that [check-texts.mjs](../packages/web/scripts/check-texts.mjs) lists as not converted yet. It finds JSX text, text attributes and properties, strings that start with a capitalized word, and strings with two words in a row. It passes class names, selectors, styles, markup and strings that code compares, and a line that ends with `// not UI text: <why>`. The pseudo-language tests find other text that shows.

## Writing tests

Test behavior that types cannot prove: parsing and malformed inputs, state transitions, concurrency/approval/claim guards, protocol refusals and idempotency, delivery scoping, path containment, and resource cleanup. Skip testing type declarations or trivial pass-throughs.

### How a test checks behavior

- Derive expected results from requirements, observed data, or the test's own input — never by repeating implementation logic, copying chosen values, or reading back a test double's result.
- Assert outcomes (both success and failures/refusals); assert calls between internal components only when their count or order is the requirement.
- Assert a fixed production value only when its exact value is a requirement; test configurable values with values the test supplies.
- Test code that interprets external data against observed real inputs, through production code paths with no test-only bypass or skippable assertions.
- Replace dependencies with mocks/stubs where they express the case, and with fakes only where they cannot (such as a stateful protocol peer); never put the behavior under test into a test double.

### Isolation and fixtures

- **No external dependencies:** Never call real GitHub, Zoho Desk, plugin services, or live Claude/Codex sessions in automated tests. Use recorded, scrubbed fixtures and inject the Volant Code folder, clock, and process spawner.
- **Stores:** Open test SQLite stores via each workspace's `test/migrated.ts` ([tools/migrated-stores.ts](../tools/migrated-stores.ts)) rather than hand-building schemas.
- **Route/event contracts:** Validate server test responses against declared schemas ([declared.ts](../packages/server/src/routes/test/declared.ts)) and generate web/extension fake answers from those declarations. Web and extension test setups fail on undeclared payload warnings.
- **Temp folders and processes:** Every Vitest config uses `testTemp()` ([tools/vitest-temp.ts](../tools/vitest-temp.ts)) for isolated `TEMP`/`TMP`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and fixed `TZ`. Teardown must kill spawned children via their handle or protocol (`endTestProcesses` in [tools/test-processes.mjs](../tools/test-processes.mjs)); CI fails if a test leaves processes behind.
- **Git in tests:** Run git only against a scratch repo under the temp folder, using `cleanGitEnv()` from [tools/git-guard.mjs](../tools/git-guard.mjs), `-C <repo>`, and `GIT_CEILING_DIRECTORIES`.
- **Condition waits:** Wait for observable conditions, never fixed `sleep` durations. Every Vitest config loads [tools/vitest-wait.ts](../tools/vitest-wait.ts), so a `vi.waitFor` given no timeout waits within the test's own timeout, not Vitest's 1 s; use its `withinTest` for `expect.poll` and other waits where real timers run.
- **Redraws in browser tests:** The page draws in its next animation frame, so after an event or a click wait for what the redraw shows (`expect.poll`), or for two animation frames where nothing should change. Linux CI runs web's integration tests again with every frame 250 ms late, which fails a check that does not wait. To run it: set `VOLANT_LATE_FRAMES=250`, then `npx vitest run --testTimeout 120000 --project "@volant/web (int)"`. Tests on Playwright's fake clock, as in `holdKey.int.test.ts`, are not delayed.
- **Test doubles:** Prefer stubs/mocks; use fakes only for stateful peers (protocols, terminals, streams) and make fakes fail on unexpected calls.
- **Packaged extension check:** `npm run check:extension --workspace @volant/web` drives headless Chromium (>= 145) and Firefox against loopback fixtures using disposable profiles (`VOLANT_CHROME` / `VOLANT_FIREFOX` override browser paths).
- **Browser-only presentation:** Vitest/jsdom does not verify real layout, scrolling, fonts, xterm.js viewport geometry, or service-worker timing — inspect those in a real browser when touching layout or PWA boot code.

## Browser preview

Run `npm run preview` from the worktree after `npm ci`. It builds the current checkout and prints a temporary sign-in link. Open it in a new browser profile. On desktop, turn on **Sample tickets** in the list header to see two assigned tickets and one pool ticket. For phone checks, narrow the same browser after enabling the source. The tickets show missing triage because the preview has no triage playbook or active harness. The Week log fixture is available from the icon strip.

Press Ctrl+C to stop the preview and remove its temporary home and configuration. Run the same command to rebuild and restart with fresh data. Each run uses a separate page port and has no extension listener. Use the packaged extension check for extension behavior and [live acceptance](#live-acceptance) for real harnesses.

## Live acceptance

Run live acceptance on demand after changing a runner, source fetch, or report path:

1. Start an [isolated server](#isolated-servers) with `--home=<repo>/.wip/acceptance-home`, a separate `--config` folder, `CLAUDE_CONFIG_DIR=<repo>/.wip/acceptance-home/.claude` and `CODEX_HOME=<repo>/.wip/acceptance-home/.codex` (with temporary copies of the Claude and Codex sign-ins removed afterward). Since step 4 needs the real Antigravity, this server adds its entry to the operator's `~/.gemini/config/hooks.json` until it stops for good. Never touch the operator's running server or daemon.
2. Open its web UI via `server.js web --home=...` in a separate browser profile.
3. Verify read-only source polling (every playbook set to `autoStart: false`; **never** pick, approve, or run a skill that writes to a real source).
4. Run an ad-hoc Claude session, a Codex thread and an Antigravity (`agy`) session in a scratch git repo under `.wip/`: verify reporting (`stage`, `worktree`, `done`), question cards, resume/stop, console replay, idle timeout, and server restart recovery.
5. For a change to the report check, verify each case:
   - Two concurrent sessions per harness, including two threads of one Codex daemon, record their own reports and reject each other's credentials. An ended session's credential is refused.
   - Stop and resume or a Claude mode switch issues a new credential. Replaying the old credential is refused.
   - A Codex rejoin (`resumeThread` then `follow`) under the same launch keeps its credential. A running Codex turn and a Codex Console open across a server-only restart can still report and run session commands.
   - A Codex subagent thread's report is recorded as its parent or refused. It never records under another session's credential.
6. Stop the acceptance server with `server.js --stop --home=...` and record the date, CLI/browser versions, and results in [docs/research/acceptance-runs.md](research/acceptance-runs.md).

### Permission prompts

Run after changing permission cards, held messages, the permission log or a harness's permission requests, on the isolated server above, with Claude's permission mode Accept edits (`acceptEdits`) so commands ask, a scratch repository under `.wip/`, and the page at desktop and phone width. Record each item as pass, fail or not run, with the date and the Claude Code and Codex versions, in [acceptance-runs.md](research/acceptance-runs.md), and anything newly measured in [claude-code.md](research/claude-code.md) M188 or [codex.md](research/codex.md) M189.

1. **Terminal, a background subagent's Bash prompt:** the card names the subagent and the command; the row shows the permission mark in Blocked on you; the needs-you alert sounds on a page where that conversation is not on screen, and a page showing it stays silent. A message sent meanwhile shows "Waits for your answer to the permission prompt". Allow once from the page runs the command, the message goes after it, and one note says "You allowed Bash: … (from <device>)".
2. **Terminal, answered in the Console:** the same prompt answered with a key in the Console ends the card with "Answered in the Console", and a held message goes.
3. **Terminal, two subagents asking at once:** one card answerable, the other "Claude shows one prompt at a time…"; after the first answer the second gains its buttons.
4. **Terminal, Deny with words:** on a main-thread and on a subagent prompt, the words appear in the transcript's tool result ("… the user said: …") and the turn goes on; an empty Deny sends "The operator denied this in Volant Code."
5. **Terminal, WebFetch and ExitPlanMode:** words on WebFetch's option 3 reach Claude; Keep planning with words on ExitPlanMode keeps planning (ExitPlanMode still answers through its question handling in terminal sessions).
6. **Terminal, allow-always:** "Allow `node *` in this project" takes two presses, writes `Bash(node *)` to the scratch repository's `.claude/settings.local.json`, and the same command does not ask again.
7. **Terminal, a menu that is not a permission dialog:** a message sent while a menu is open shows "Waits: a menu is open in the terminal" and goes once the menu closes.
8. **Structured, two background subagents asking at once:** each card names its subagent (check the label is the subagent's type, which assumes a `task_started` task ID equals the request's `agent_id`; "subagent" means it does not); answer them out of order.
9. **Structured, allow-always:** the single "Allow …" button names each rule and folder with its place; after two presses the rule is in `.claude/settings.local.json` and the same command does not ask again; another card of the same set opened before the answer says "The rule you just saved may cover this", one asked after does not.
10. **Structured, Deny with words and Stop:** the words reach the subagent verbatim; the composer's Stop while only a background subagent's request is open withdraws it ("Withdrawn: … Claude withdrew it, as an interrupt does.") and the session leaves Blocked on you.
11. **Codex, if a Console change can raise an approval** (set the thread's approvals to ask with reviewer `user` from `codex resume --remote`): the card offers Allow once, "Allow commands that start with …" (saved in `~/.codex/rules/default.rules` of the isolated `CODEX_HOME`) and Deny and stop; a message sent meanwhile waits and goes as the next turn after Deny and stop's turn ended; the same answered in the terminal client ends the card "Answered in another client". If the Console cannot set reviewer `user`, record that and skip.
12. **Restart with a prompt open:** `server.js restart` while a terminal and a structured card are open; after reload each card is there and answerable once, a held message is still held and goes once the last request of its session ends, and no end is noted twice.
13. **A page of the old build across the handover:** it shows no permission card and no hold line, keeps working otherwise, and its old Allow on a prompt that is now a card is refused with "Reload the page to answer."
14. **A child session's prompt:** a session starts a child with `session start --name`, and the child's command asks. With the parent's conversation on screen, its card shows there, titled "<name> asks to use Bash", and the name opens the child; on another view the alert sounds, and the row's dot goes to the card. Allow once from the parent runs the command in the child and clears the card on a second page that shows the child; the child's result then reaches the parent.

Measure and record while there: whether the amend field takes the bracketed paste (Volant Code pastes the words), where "Yes, and always allow access to <folder> from this project" keeps its folder, whether "Yes, manually approve edits" on ExitPlanMode leaves plan mode for the default mode, whether Claude still shows a queued dialog that a rule just saved covers, a dialog left open past two minutes (for the countdown's fixture), and whether a Codex thread shows `waitingOnApproval` while its auto-reviewer reviews (the card for an approval Volant Code cannot see would then show briefly).

## Releasing

Push a tag `v<x.y.z>` on a `main` commit whose Tests run passed and whose macOS run did not fail. [release.yml](../.github/workflows/release.yml) packs that version, runs the package check on each system, publishes the checked file to npm and creates the GitHub release. When GitHub has no macOS runner for a macOS check, it publishes without that check and warns, and the run may still end failed; any other check that does not pass stops it. Never publish a package packed on Windows: npm there drops the execute bit of macOS's `spawn-helper`.

npm must first know the package and its publisher:

1. Publish 0.0.1 by hand, from the `npm-packages` artifact of a passing Tests run: `npm login`, then `npm publish volant-code-0.0.1.tgz --access public`.
2. On npmjs.com, in the package's settings, add a trusted publisher: GitHub Actions, `jehhynes/volant-code`, workflow `release.yml`, with `npm publish` allowed. Release through it within 2 days, or npm drops it.

## Isolated servers

A server started with its own `--home` for screenshots, live acceptance, or a test adds hook entries for that home to Claude's `settings.json` (in `CLAUDE_CONFIG_DIR`, else `~/.claude`) Codex's `hooks.json` (in `CODEX_HOME`, else `~/.codex`) and Antigravity's global `~/.gemini/config/hooks.json`, which no variable moves, once it detects each program:

- Set `CLAUDE_CONFIG_DIR` and `CODEX_HOME` to scratch folders unless the run needs the operator's real Claude or Codex sign-in, and give it its own `--config` folder and ports.
- Hide the operator's Antigravity unless the run needs it, so the server never writes to `~/.gemini`: detection finds `agy` on PATH, then in `%LOCALAPPDATA%\agy\bin` on Windows or `~/.local/bin` elsewhere. For a manual run, set `harnesses.antigravity.path` in its settings to a full path where nothing is. The server tests keep PATH free of `agy` and take `LOCALAPPDATA` (Windows) or `HOME` (elsewhere, with `GIT_CONFIG_GLOBAL` naming the real `~/.gitconfig`), Claude's and Codex's variables too, from `isolatedHarnesses` ([tools/isolated-harnesses.mjs](../tools/isolated-harnesses.mjs)); the plugin check, which keeps the inherited PATH, sets that path.
- A server whose home is not `~/.volant` removes the entries it installed when it stops for good (`--stop`, a signal, a client's shutdown, or its idle exit); a restart onto a new build keeps them for its successor. The `~/.volant` server never removes its own entries.
- When it installs its hooks, a server removes the entries of other homes whose hook script (Claude's `hook.mjs` and `contract.mjs`, Codex's `contract.mjs`, `agy.mjs`) no longer exists and whose server does not run, as after a home was deleted, even in part, and logs each removal. Entries of a home that still has its script, such as a crashed server's or a killed test run's, stay until its server stops for good or the folder is deleted.
- Only command entries that run Node.js on an absolute path to a home's `hook.mjs`, `contract.mjs` or `agy.mjs` are touched. A malformed settings file, or one that cannot be read, is left alone, with a warning in the server log. A home that cannot be checked counts as existing. Servers hold `<settings file>.volant-lock` while they rewrite a file, so concurrent starts and stops keep each other's changes.
