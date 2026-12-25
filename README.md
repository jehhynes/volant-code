<p align="center">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/assets/brand/pwa/icons/icon-192.png" width="96" alt="">
</p>

<h1 align="center">Volant Code</h1>

<p align="center">
  <b>The control plane for your coding agents.</b><br>
  All your work in one place, and nothing gets lost.
</p>

<p align="center">
  <a href="https://github.com/jehhynes/volant-code/actions/workflows/tests.yml"><img src="https://github.com/jehhynes/volant-code/actions/workflows/tests.yml/badge.svg" alt="Tests"></a>
  <a href="https://www.npmjs.com/package/volant-code"><img src="https://img.shields.io/npm/v/volant-code" alt="npm version"></a>
  <a href="https://github.com/jehhynes/volant-code/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

```bash
npx volant-code@latest
```

Installs Volant Code, sets it to start with your computer (`--no-autostart` to skip) and opens it. You need [Node.js](https://nodejs.org/) 24 or newer, Git, and Claude Code, Codex or Antigravity, signed in. [Set up your first project](#get-started) · [Windows](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-windows.md) · [Linux](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-linux.md) · [macOS](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-macos.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/work-item-dark.png">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/work-item-light.png" alt="One work item open in Volant Code: the Claude Code session that planned it, the one that built it and the Antigravity session that reviewed it, with the plan, mockup, screenshot and changes open as tabs">
</picture>

With coding agents, you can have many tasks or work items in progress at the same time. Keeping them straight is the hard part. Sessions are scattered across terminals, and issues, pull requests, plans and diffs get lost among endless browser tabs. You spend more time working out what belongs to what than getting work done.

**Volant fixes that by keeping each piece of work together.** Open a work item and everything about it is right there. Switch to another, and all of it switches with you.

## Pick up any work right where you left it

Come back to a bug after a week and you don't have to hunt for anything. Everything about it is still together, in what Volant calls a work item:

- **Every session:** the plan, the build, the review, next week's follow-up. Claude Code, Codex and Antigravity can all work on the same item.
- **Everything they made:** plans, mockups, reports, and evidence such as screenshots and videos, each in its own tab.
- **Every change:** the diffs and files, even across several worktrees.
- **Every link:** the issue, the pull request and the rest. With the optional [browser extension](https://github.com/jehhynes/volant-code/blob/main/docs/guide/install-browser-extension.md#embedded-browser-tabs), those pages open as tabs inside the work item instead of among all your others.
- **The whole story:** what happened, when, and in which session.

Start as many sessions as the work needs. Each one joins the work it belongs to, so you never have one more thing to keep track of.

## Every kind of work takes its own route. You choose the stops.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/overview-dark.svg">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/overview-light.svg" alt="Work from GitHub issues, Zoho Desk, your own ideas and schedules is matched to your playbook, then follows that playbook's route to done. In this example a feature stops for your approval twice, a bug and a support ticket once, and a dependency update not at all">
</picture>

- **The routes are yours.** These are examples. Your own playbooks and skills set the steps, and how much agents do alone: check in at every step, or go all the way to merged.
- **Work arrives by itself.** Issues assigned to you come in on their own, and each is matched to the right playbook.
- **Agents come to you.** They report their progress, ask their questions and request your review in one consistent way, so you never dig through a long conversation to find out where things stand.
- **Nothing is hidden.** Every session is live. Watch it work, open its console, or jump in with a message at any time. Whatever is waiting on you is listed first.

## Decide in seconds

Questions come as cards, with the mockup or plan you're deciding on open right beside them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/question-dark.png">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/question-light.png" alt="A question card with a recommended option, next to the dashboard mockup the agent made">
</picture>

When the work is done, read the changes next to the conversation, quote a line to ask for a fix, and approve the next step with one click. For a big change, group the edits by what they are for, each with a risk rating, so you know where to look hardest.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/review-dark.png">
  <img src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/review-light.png" alt="A finished bug fix with its changes beside the conversation and a Ship button, in a list of work run by Claude Code, Codex and Antigravity">
</picture>

## The whole app, on every device

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/phone-dark.png">
  <img align="right" width="260" hspace="16" src="https://raw.githubusercontent.com/jehhynes/volant-code/main/docs/images/phone-light.png" alt="A question card on a phone">
</picture>

**Nothing cut down.** Your phone, tablet and computer all get the same Volant: every conversation, change, file and plan, even the live console. There is no lite mobile version, and no separate iOS app lagging behind.

**Nothing to install.** It is all web, so it works the same on iOS, Android, Windows, macOS and Linux. Scan a code to open it on your phone, over your own private [Tailscale](https://tailscale.com/) network. [Set it up once](https://github.com/jehhynes/volant-code/blob/main/docs/guide/getting-started.md#open-it-on-your-phone).

**All your computers at once.** Run agents on your laptop, desktop and server, and work across them as one.

**By voice.** Dictate your replies instead of typing them.

<br clear="right">

## Make it work the way you work

Your workflow isn't like anyone else's, so Volant is built to be extended. Write a plugin, or have one of your agents write it for you:

- **Bring in work from anywhere.** Connect your own issue tracker, help desk or inbox as a source. Its tickets are matched to your playbooks like any others.
- **Add your own views.** Build a dashboard, a report or a whole tool inside Volant, with the same components it uses itself.
- **Change how it listens.** Plug in the speech recognition you prefer.

This is how Volant's own Zoho Desk source, dictation and load meter are built.

[Write a plugin](https://github.com/jehhynes/volant-code/blob/main/docs/guide/plugins.md), or share it through the [plugin index](https://github.com/jehhynes/volant-plugin-index). Plugins run with full access to your computer, so install only ones you trust.

Make it look like yours too: bring your VS Code theme.

## Your agents, your computers, one control plane

Volant brings the setup you already have together, and puts you in control of all of it from one place.

- ***Your* agents.** The same Claude Code, Codex and Antigravity you already run, with your sign-ins, skills and rules.
- ***Your* computers.** The laptop, desktop or server you already work on, with your repositories and tools.
- ***Your* data.** Your work, history and settings are stored on your own machines, free of accounts and telemetry.

## Get started

1. **Install:** `npx volant-code@latest`
2. **Try it:** in Settings, create a project, add a repository and save. Then press **+** above the list and describe a task.
3. **Connect GitHub:** follow [Getting started](https://github.com/jehhynes/volant-code/blob/main/docs/guide/getting-started.md#work-on-github-issues) to add your first playbooks, with a complete example to copy. You need the [GitHub CLI](https://cli.github.com/), a GitHub Projects board, and Claude Code or Codex to sort incoming issues.

Zoho Desk is an included plugin you turn on in Settings. macOS is tested only in CI so far, so please [report what you find](https://github.com/jehhynes/volant-code/issues).

To remove it, run `npx volant-code@latest uninstall`. Your work items and settings stay in `~/.volant`.

## What Volant is not

- **Not another agent or harness.** You already have good ones. Volant is where you run them from.
- **Not a software factory.** You are the engineer, and the process is yours. Volant keeps you on top of it, however much you automate.
- **Not another issue tracker.** Keep the one you have. Volant reads your tickets and leaves them where they are.
- **Not a team platform.** It is built around one developer: you. There are no seats, roles or admin screens to set up.

## Learn more

- [Getting started](https://github.com/jehhynes/volant-code/blob/main/docs/guide/getting-started.md): GitHub issues, an example setup and your phone
- [Product guide](https://github.com/jehhynes/volant-code/blob/main/docs/product.md): what it does and why
- [Architecture](https://github.com/jehhynes/volant-code/blob/main/docs/architecture.md): how it is built
- [Several computers](https://github.com/jehhynes/volant-code/blob/main/docs/multi-environment.md): how they work together
- [Testing](https://github.com/jehhynes/volant-code/blob/main/docs/testing.md): the checks to run before you send a change

To build from source, use Node.js 26 or newer and run `npm ci`, then `npm run install-local`.

[MIT](https://github.com/jehhynes/volant-code/blob/main/LICENSE)
