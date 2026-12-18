---
name: volant-browser-check
description: Verify Volant Code UI changes in a real browser against the current worktree’s isolated preview.
---

# Verify browser behavior

1. Choose cases from the task plan. For real session, source and permission checks, use [live acceptance](../../../docs/testing.md#live-acceptance) with its separate sign-ins and cleanup.
2. For fixture checks, start [the preview](../../../docs/testing.md#browser-preview) and open its sign-in link in a new session as [Drive the browser](#drive-the-browser) directs. Use the sample source for ticket rows. When the fixtures cannot exercise a criterion, record the gap and use an appropriate isolated case before claiming a pass.
3. Check the changed behavior at the affected viewport sizes. Inspect layout at desktop and phone widths for responsive changes. Record steps, outcomes and useful screenshots in the task folder without sign-in links or credentials.
4. Close the session and stop the preview after the check, including on failure. Rebuild and restart after code changes. Include the preview command and reproduction steps at handover.

## Drive the browser

Drive the browser with the Playwright CLI (`playwright-cli`), never with a browser MCP server, so that each agent has its own browser.

- Install the CLI with `npm install -g @playwright/cli@latest` when the `playwright-cli` command is not found, and run `playwright-cli --help <command>` for a command's options.
- Pass `-s=<session>` on every command, because a command without it drives the `default` session that other agents can also use.
- Name the session after the task key and the check, such as `picker-rework-a4`, give each parallel subagent its own suffix, and use the name the assigning agent gives when it gives one.
- Run `playwright-cli list` before `open`, and choose another name when the name is listed, because `open` on a listed session closes that browser.
- Pass `--config=tools/playwright-cli.config.json` on every `open`, run from the worktree root; it writes the CLI's snapshot, console and screenshot files to `/tmp/playwright-cli` instead of to the working directory, and keeps scrollbars visible in the headless browser.
- Open the browser headless, which is the default; open it with `--headed` only when the operator asks to watch.
- For phone checks, open a separate session with `--device="iPhone 15"`, because the page sizes its 44 px touch targets from a coarse pointer, which `resize` does not set.
- Close the session with `playwright-cli -s=<session> close` when the check finishes, and never run `close-all` or `kill-all`, because they close the browsers of other agents.
- Run `open` again and sign in again when a command reports that the browser is not open, because a headless session closes after one hour without a command.

### Read and record the page

- Read the snapshot file that each command's output links, or run `snapshot` or `find "<text>"`, to get element refs.
- Target an element by its ref, by a CSS selector or by a locator such as `"getByRole('button', { name: 'Send' })"`.
- Measure layout with `--raw eval`, such as `--raw eval "document.querySelector('.place-chip').getBoundingClientRect().width"`, and pass a long function from a file as `--raw eval "$(cat <file>.js)"`.
- Run `resize <width> <height>` to change the viewport; a 1280×720 viewport gives one image pixel per CSS pixel.
- Run a sequence of steps, such as a resize sweep with a measure at each width, as one `run-code --filename=<file>.js` call, a function that takes `page`, because each separate command starts a new process and a long series exceeds the shell command timeout.
- Save each screenshot with `screenshot --filename=<path>` under the task folder `.wip/<key>/`, and pass a snapshot ref to capture one element.
- Run `dialog-accept` or `dialog-dismiss` when the output shows a `Modal state` section, because every other command fails until the dialog is handled.
