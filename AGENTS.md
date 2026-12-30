# Volant Code

Volant Code is a control plane for one developer's coding agents. Its server runs on the operator's machine, and its web UI is accessible locally or remotely from paired devices. It ingests tickets assigned to the operator from GitHub, Zoho Desk, source plugins and ad-hoc prompts, triages each into a playbook, launches and observes background sessions in the harnesses (the Claude Code and Codex CLIs), and shows the work on the web UI, its only interface for work; a tray icon shows and controls this computer's services (server and terminal host) and opens the page, for setup and troubleshooting. See [product.md](docs/product.md).

## Workflow

Use the repository's [Volant skills](.agents/skills/) for this workflow. If the harness does not discover a named skill, read its `.agents/skills/<name>/SKILL.md` here. Work without a GitHub issue unless the operator supplies or requests one.

1. Invoke `volant-init-worktree` before any change, including documentation and small fixes. Read-only investigation can run anywhere.
2. Invoke `volant-plan` for new work. It continues into `volant-build` for implementation requests. Invoke `volant-build` directly to resume planned work.
3. Invoke `volant-ship` only on an explicit instruction to ship, merge or integrate the branch. For a request to discard unmerged work, invoke `volant-discard-worktree`.

- Keep code simple: handle the cases that occur in normal use and let a rare case fail clearly, so the operator can retry, resume or fix configuration. Add no code, option or state for a case that practically never happens or whose consequence is negligible.
- For a simplification or cleanup, remove the old code, option or text and report the net reduction in production lines. Only new features add code.
- Before choosing a defect fix, search for the same defect and cause elsewhere, correct the cause once for all occurrences and report where else it occurred.

Settle product questions with the Goals, Non-goals and Design rules in [product.md](docs/product.md#goals). Continue until the task is complete or blocked; ask for clarification when required intent is unresolved, credentials are missing, the work would go against a goal, non-goal or design rule there, or verification is inadequate.

## Editing skills

Edit `.agents/skills/volant-*/SKILL.md`, run `npm run skills:sync` and commit the sources and generated `.claude/skills/` copies together.

## Independent review

- Require independent plan review before implementation and independent branch review after local commits. Exempt a phase only when the whole change is documentation-only, CSS-only or trivial.
- Start each review with a separate read-only subagent or CLI session in the worktree, with fresh context and no implementation conversation. Self-review cannot substitute.
- Choose a reviewer whose model comes from a different [model provider](docs/product.md#terms) than the model that produced the work. Use an independent reviewer from the same model provider only when no other model provider is available.
- Record the reviewer's model provider and the reason for any fallback in the task evidence. If no independent reviewer is available, report the blocker and request one.
- Count rounds separately for the plan, committed branch and any shipping conflict that changes accepted behavior. Resume each review from its recorded rounds in the task evidence.
- Hold findings to a cost bar. A finding counts only when its trigger is likely in normal use, or when its consequence is lost or corrupted data, a security hole, cut-off work or a wrong result shown as correct. Decline a finding whose trigger is rare and whose consequence is a visible, recoverable failure or a cosmetic flaw, and decline a fix that adds more code, state or complexity than the harm it prevents; record the reason. Prefer the smallest fix, such as a clear error, to new handling.
- Record each round, findings and dispositions. Resolve disagreements with evidence and explain declined findings. After first-round corrections, have the reviewer check the revised work once more. Stop when clean or after two rounds. Correct supported second-round findings and disclose changes made after review.

## Wording

Use clear, direct wording everywhere in this repository (code, comments, prompts, docs, tests, logs, and UI). A reader must understand each sentence on the first reading.

### All text

- Prefer Simplified Technical English words and sentence structures.
- Use precise, literal terms, without metaphors, personification or exaggeration: "The terminal no longer shows the prompt", not "The prompt left the terminal".
- Name who or what acts. Only a person, an agent, a session or software, such as Volant Code, the server or a harness, acts. Work, a work item, a ticket, a question, a message, a setting or an action, such as a start, does not wait, decide or start by itself: "Volant Code starts the work automatically", not "The work starts automatically". Text can say what state such a thing is in, what it contains or what became of it: "The work item is queued", "The list contains three rows", "Triage failed".
- Use the verb people normally use with the noun: "You cannot reply in this session", not "This session takes no reply".
- Use the same term for the same concept.
- Use the terms in [product.md](docs/product.md#terms), such as ticket, work item, playbook, triage and session. Call an install of Volant Code an environment, and write "server" only for the process that runs there.
- State one fact or one instruction in each sentence, together with its conditions.
- Write a complete sentence where a shorter text would be ambiguous.
- Repeat the noun instead of writing "it", "one", "this", "those", "another", "here" or "there" wherever the sentence does not make clear which noun the word refers to.
- When the outcome of an action is not confirmed, say what is not known, and how to check when a check exists: "Volant Code could not confirm that the session started."
- Repeat a noun only where a pronoun would be unclear. "Volant Code installs the update and restarts" needs no second "Volant Code".
- Leave out explanations the reader does not need.
- Write comments only for behavior or constraints that the code does not make obvious.
- Leave change history out of comments.

### UI text and user docs

- Name the noun in the same UI text before any "it", "its", "they" or "this" that stands for the noun: "The plugin's server code runs with your account's access", not "Its server code runs with your account's access". A text cannot rely on another text to name the noun, because each text is translated, moved and reused alone. A text that is inserted into another text also names its own noun: "the plugin's settings are not valid", not "its settings are not valid". Read a composed text with each value and branch that its caller can produce.
- In the guide, name the noun in the same paragraph, list item or table cell as its pronoun. A heading, a list's introduction or another cell does not name the noun for the text below or beside it.
- Name the place instead of writing "here" or "there": "on this environment", not "here". "Here" can stand only for the place on the screen where the text shows.
- Add no other words to repeat what the control beside a UI text shows. A setting's help does not name the setting: `When off, press "Start" to start the work`, not `With "Auto-start" off, press "Start" to start the work`. A status, a tooltip or a History entry can leave out its subject: "Not installed", "Reported done".
- Use the future tense for a result that has not happened yet.
- Start the text of a failure that gives no reason with "Could not": "Could not rename the device."
- Write "ticket" for what is assigned, pooled, snoozed, claimed or blocked, and "work item" for what is started, queued, reviewed or done.
- Use straight quotes and apostrophes.
- Give the reason when Volant Code cannot do what the operator asked.
- Write the name of a button, field, list, page or other UI element exactly as the UI shows the name.
- Write "press" for a button or a key, "select" for a menu entry, an option, a tab or a row, "click" for a link, and "turn on" or "turn off" for a switch. A link drawn as a button counts as a button. Write "tap", "hold" and "release" where the result depends on the gesture, such as for the mic.
- Put the name of a UI element in double quotes in UI text, errors and logs: `press "Set up Tailscale"`.
- Put the name of a UI element in bold in the guide and website: `press **Set up Tailscale**`.
- In the guide, the website, the README and the plugins' READMEs, write "Volant Code" in headings, titles and picture descriptions, and "Volant" in prose. Write "Volant Code" in UI text and everywhere else (operator decision 2026-12-29).
- Leave the names Settings, History and Console and a settings path unmarked, such as Settings › Plugins.
- The README, [home.md](docs/site/home.md) and [what-volant-is.md](docs/guide/what-volant-is.md) present the product, so they can use a promotional style and short phrases. Their references must still be clear, and work in them must not act.

### UI text keys

[architecture.md](docs/architecture.md#ui-text) says where UI text is kept and lists the kinds a key ends in.

- Put Volant Code's UI text in `packages/shared/src/language/en/`, not in code. [architecture.md](docs/architecture.md#ui-text) lists the texts that stay in code, such as command output and logs; the wording rules apply to them too. [check-texts.mjs](packages/web/scripts/check-texts.mjs) refuses UI text in the page's code. No check covers the server's and other packages' code.
- End a line with `// not UI text: <why>` only when the check refuses a string that the operator never sees.
- Put a text that one feature uses in that feature's file, whether the page or the server writes the text, and a text that several features use in `common.json`.
- Name in the key the condition, state or action the text describes, in the fewest words that tell the key apart from the other keys in its file and, together with the text, give its full meaning: `log.skipped.note` is enough for "Some lines were skipped. The newest lines are shown."
- When only a long key would give the full meaning, improve the text instead.
- Use a general error text only as the shared fallback for a failure that gives no reason, and keep that text once, in `common.json`. Where the code knows what failed or why, say so in the text.
- Rename the key when its condition, state or action changes, and also when a message the server sends takes other values, because an open page of another build shows a key it knows with the values it is sent.
- Name the condition, state or action in the key, not the English sentence. Keep the key when only the wording changes.

## Example data

- Never reference the operator's employer, its projects, people, customers or forum in code, tests, fixtures, docs or screenshots; `npm run verify` fails on names listed in [tools/blocked-names.txt](tools/blocked-names.txt).
- Scrub the employer's data from recorded fixtures before committing them.

## Documentation

| Document | Read when |
|---|---|
| [product.md](docs/product.md) | Scoping features, settling product or UX questions, or naming concepts: the purpose, limits, principles and terms |
| [architecture.md](docs/architecture.md) | Designing cross-package changes, adding extension points, or changing state ownership or contracts |
| [testing.md](docs/testing.md) | Writing or debugging tests, adding fixtures, or running live acceptance or special checks |
| [plugins.md](docs/guide/plugins.md) | Writing a plugin, or changing the plugin manifest, module or frame contract |
| [docs/guide](docs/guide/README.md) | Changing anything the user sees or sets: these are the user docs |
| [docs/site](docs/site/README.md) | Changing what the product offers: this is the website's home page |

- **User docs: keep them current.** When a change makes a page of `docs/guide` or `docs/site`, or the README, wrong or leaves out something the user needs, update it in the same branch. The website publishes both folders at each release.
- **Internal docs: do not describe features in them.** The code and its tests show what a feature does, so most changes edit no internal document.
- **Reasons go beside the code.** Where a choice has a reason the code cannot show and a later session might undo it, give the reason in a comment there, with `operator decision` and its date when it is the operator's. Read such comments before you change the behavior they explain, and ask the operator before you undo a decision.
- **Leave product.md alone.** It is not a specification: a feature, fix or UI change that it does not mention is no reason to edit it, and neither is a new term that only one feature uses. Edit it only when the operator asks to change the product's purpose, limits, principles or shared terms.

## Verification

[testing.md](docs/testing.md) is the full contract.

- Commit without `--no-verify`. The hook runs `npm run verify:staged` without integration tests.
- For executable changes, run `npm run verify` on the clean branch before handover. For corrections after review, including operator feedback, invoke `volant-review` if a required review round remains, then repeat verification. Disclose corrections made after the two-round limit. Record the verified tree (`git rev-parse HEAD^{tree}`), checks and results in the task evidence.
- After each push, watch the pushed commit's Tests and macOS runs until they end (`gh run list --commit <sha>`, then `gh run watch <id> --exit-status` for each in the background). For a failure, read the failed log (`gh run view <id> --log-failed`), fix the cause, push the fix, and watch its runs too; on `main`, follow [CI results](.agents/skills/volant-ship/SKILL.md#ci-results).

## Commit messages

For corrections to the operator's unpushed commits, including review findings, failed checks and operator feedback, use `git commit --fixup=<commit>`. When a result recorded in the original message changes, use `git commit --fixup=amend:<commit>` and correct that message. Keep Git's generated subject until autosquash. Correct published commits and another author's commits in new standalone commits.

For standalone commits use `type(scope): summary` (imperative, lowercase, under ~70 characters, no final period; end with `#<issue>` for a GitHub issue).

- Name the changed identifier and behavior with exact settings, flags, message types, or measurements.
- A trivial change needs only the summary; otherwise use two to five single-line bullets for non-obvious constraints, measurements, or defects (omit diff narration, review history, and routine check results).
