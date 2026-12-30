<p align="center">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/assets/brand/pwa/icons/icon-192.png" width="96" alt="">
</p>

<h1 align="center">Volant Code</h1>

<p align="center">
  <b>The control plane for your agents.</b><br>
  All your work in one place, from ticket to merge.
</p>

<p align="center">
  <a href="https://github.com/jehhynes/volant-code/actions/workflows/tests.yml"><img src="https://github.com/jehhynes/volant-code/actions/workflows/tests.yml/badge.svg" alt="Tests"></a>
  <a href="https://www.npmjs.com/package/volant-code"><img src="https://img.shields.io/npm/v/volant-code" alt="npm version"></a>
  <a href="https://github.com/jehhynes/volant-code/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

```bash
npx volant-code@latest
```

Installs Volant, sets it to start with your computer (`--no-autostart` to skip) and opens it. You need [Node.js](https://nodejs.org/) 24 or newer, Git, and Claude Code, Codex or Antigravity, signed in. [Set up your first project](#get-started) · [Windows](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-windows.md) · [Linux](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-linux.md) · [macOS](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-macos.md)

Free and open source. Full docs: [volantcode.dev/docs](https://volantcode.dev/docs/).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/work-item-dark.png">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/work-item-light.png" alt="One work item open in Volant Code: the Claude Code session that planned it, the one that built it and the Antigravity session that reviewed it, with the plan, mockup, screenshot and changes open as tabs">
</picture>

With coding agents, you can have many pieces of work going at once. Keeping it all straight is the hard part: sessions in one place, issues in another, plans and pull requests lost among dozens of browser tabs.

**Keeping it all straight is Volant's part.** Claude Code, Codex and Antigravity work each job together, on your computers and by your rules, and everything about it stays together.

## Pick up any work right where you left it

Come back to a bug after a week and you don't have to hunt for anything. Everything about it is still together, in what Volant calls a work item:

- **Every session:** the plan, the build, the review, next week's follow-up. Claude Code, Codex and Antigravity can all work on the same item.
- **Everything they made:** plans, mockups, reports and screenshots, each in its own tab.
- **Every change:** the diffs and files, even across several worktrees.
- **Every link:** the issue, the pull request and the rest. Open Volant through the optional [browser extension](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-browser-extension.md#embedded-browser-tabs), with **Embedded browser tabs** turned on, and those pages open as tabs inside the work item.

## You decide how the work is done

- **Your process:** Volant comes with no process of its own. Your [playbooks](https://github.com/jehhynes/volant-code/blob/main/docs/guide/playbooks.md) and skills set the steps, and how much agents do alone: check in at every step, or go all the way to merged.
- **Your issues are added for you:** Volant adds the issues assigned to you automatically, and matches each issue to one of your playbooks.
- **Agents come to you:** they ask their questions and request your review in one consistent way, and the work that needs your answer or review is listed first.
- **You can step in at any time:** watch a session work, or send the session a message.

## Decide in seconds

Questions come as cards, with the mockup or plan you're deciding on open right beside them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/question-dark.png">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/question-light.png" alt="A question card with a recommended option, next to the dashboard mockup the agent made">
</picture>

When the work is done, read the changes next to the conversation, quote a line to ask for a fix, and approve the next step with one click. A big change can be sorted by purpose, with the riskier parts marked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/review-dark.png">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/review-light.png" alt="A finished bug fix with its changes beside the conversation and a Ship button, in a list of work run by Claude Code, Codex and Antigravity">
</picture>

## The whole app, on every device

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/phone-dark.png">
  <img align="right" width="260" hspace="16" src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/phone-light.png" alt="A question card on a phone">
</picture>

Your phone, tablet and computer all get the same Volant. There is no lite mobile version.

**No Volant app to install.** Connect your phone to your own private [Tailscale](https://tailscale.com/) network and scan a code to open Volant. [Set up private access once](https://github.com/jehhynes/volant-code/blob/main/docs/guide/devices.md).

**All your computers at once.** Run agents on your laptop, desktop and server, and [work across them as one](https://github.com/jehhynes/volant-code/blob/main/docs/guide/several-computers.md).

**By voice.** Dictate your replies instead of typing them.

<br clear="right">

## Make it work the way you work

Bring your VS Code theme. Then write a plugin, or have one of your agents write it for you:

- **Your own sources:** bring in work from your issue tracker, help desk or inbox. If Volant cannot read yours yet, [an agent builds the plugin](https://github.com/jehhynes/volant-code/blob/main/docs/guide/installing-plugins.md#have-an-agent-build-a-plugin).
- **Your own views:** build a dashboard, a report or a whole tool inside Volant.
- **Your own dictation:** plug in the speech recognition you prefer.

[Write a plugin](https://github.com/jehhynes/volant-code/blob/main/docs/guide/plugins.md), or share it through the [plugin index](https://github.com/jehhynes/volant-plugin-index). Plugins run with full access to your computer, so install only ones you trust.

## Your agents, your computers, one control plane

- **Your agents:** the same Claude Code, Codex and Antigravity you already run, with your sign-ins, skills and rules.
- **Your computers:** the laptop, desktop or server you already work on, with your repositories and tools.
- **Your data:** stored on your own machines, free of accounts and telemetry.

## Get started

1. **Install:** run `npx volant-code@latest`. The command installs Volant and opens the app in your browser.
2. **Connect your process:** press **Continue**, and one of your agents connects the tickets, repositories and skills you already work with. Nothing is applied until you approve the setup.
3. **Start:** press **Start** on a ticket, or press **+** above the list and describe a task.

Prefer to set it up yourself? See [Getting started](https://github.com/jehhynes/volant-code/blob/main/docs/guide/getting-started.md) and [Connect GitHub](https://github.com/jehhynes/volant-code/blob/main/docs/guide/connect-github.md), which has a complete example to copy. For Zoho Desk, see [Sources](https://github.com/jehhynes/volant-code/blob/main/docs/guide/sources.md#add-a-zoho-desk-source).

To remove Volant, see [Update and uninstall](https://github.com/jehhynes/volant-code/blob/main/docs/guide/update-and-uninstall.md).

## What Volant Code is not

- **Not another agent or harness.** You already have good ones. Volant is where you run them from.
- **Not a software factory.** You are the engineer, and the process is yours. Volant keeps you in control, however much you automate.
- **Not another issue tracker.** Keep the one you have. Volant reads your tickets and leaves them where they are.
- **Not a team platform.** Volant is built around one developer: you. There are no seats, roles or admin screens to set up.

## Learn more

- [The docs](https://volantcode.dev/docs/): how to use everything
- [Build from source](https://github.com/jehhynes/volant-code/blob/main/docs/guide/build-from-source.md): to change Volant itself
- For contributors: [product goals and principles](https://github.com/jehhynes/volant-code/blob/main/docs/product.md), [architecture](https://github.com/jehhynes/volant-code/blob/main/docs/architecture.md) and [testing](https://github.com/jehhynes/volant-code/blob/main/docs/testing.md)

[MIT](https://github.com/jehhynes/volant-code/blob/main/LICENSE)
